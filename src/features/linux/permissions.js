import {readdirSync} from 'node:fs'
import {account,data} from '../../auth/local-accounts.js'
import {db} from '../../database/connection.js'
import {audit} from '../../services/audit.service.js'
import {wrap,requireGlobalAdmin} from '../../middleware/auth.js'
import {linux,route} from './routes.js'

const permissions=['monitor','containers','inference','cloud']
export async function platformAccess(access,username){
  if(access.globalAdmin)return {...access,platform:permissions}
  const grants=await db.rows('SELECT PermissionName FROM PlatformGrants WHERE Username=@username',{username})
  const scoped=await db.rows('SELECT p.HostId,p.PermissionName FROM TeamPermissions p JOIN HostTeams m ON m.Team=p.Team WHERE m.Username=@username',{username})
  const direct=grants.map(g=>g.PermissionName)
  return {...access,direct,scoped,platform:[...new Set([...direct,...scoped.map(s=>s.PermissionName)])]}
}
export const authorizeLinux=wrap(async(req,res,next)=>{
  if(req.user.access.globalAdmin)return next()
  const {platform:grants,direct,scoped}=await platformAccess(req.user.access,req.user.userid)
  if(!/^\/[a-z]+(?:\/[a-zA-Z0-9_-]+)*$/.test(req.path))return res.status(403).json({error:'Invalid route'})
  const segment=req.path.split('/')[1]
  const allowed=segment==='hosts' && req.method==='GET' ?
    (req.path==='/hosts'?grants.length:grants.includes('monitor')):
    grants.includes(({containers:'containers',models:'inference',keys:'inference',inventory:'cloud',import:'cloud'})[segment])
  if(!allowed)return res.status(403).json({error:'Infrastructure permission required'})
  const permission=({containers:'containers',models:'inference',keys:'inference',hosts:'monitor'})[segment]
  if(permission&&!direct.includes(permission)){
    const list=req.path==='/hosts'
    if(!list||!direct.length){
      const hosts=new Set(scoped.filter(s=>list||s.PermissionName===permission).map(s=>s.HostId))
      req.hostScope=hosts
      if(!['/hosts','/models','/containers','/containers/queue'].includes(req.path)||req.method!=='GET'){
        const id=req.path.split('/')[2]
        const lookup={
          containers:'SELECT HostId FROM ContainerApps WHERE Id=@id',
          models:'SELECT HostId FROM HostedModels WHERE Id=@id',
          keys:'SELECT m.HostId FROM ModelKeys k JOIN HostedModels m ON k.ModelId=m.Id WHERE k.Id=@id'
        }
        let host
        if(segment==='hosts')host=id
        else if(id)host=(await db.one(lookup[segment],{id}))?.HostId
        else if(segment==='keys')host=(await db.one(lookup.models,{id:req.body?.model}))?.HostId
        else host=req.body?.host
        if(!hosts.has(host))return res.status(403).json({error:'Server outside team scope'})
      }
    }
  }
  next()
})
linux.get('/users',requireGlobalAdmin,route(async()=>{
  const users=[]
  for(const name of readdirSync(data)){
    const username=name.match(/^user-([a-z0-9_-]+)\.json$/)?.[1]
    if(!username)continue
    const {id,role}=account(username)
    const grants=await platformAccess({},username)
    users.push({username,id,role:db.sqlite?role:'SQL grants',grants:grants.direct||grants.platform})
  }
  return {permissions,users}
}))
linux.post('/users',requireGlobalAdmin,route(async req=>{
  const {username,permission,grant}=req.body
  if(!account(username)||!permissions.includes(permission)||typeof grant!=='boolean')throw Error('Invalid permission')
  await db.query(grant?'INSERT INTO PlatformGrants (Username,PermissionName) VALUES (@username,@permission)':
    'DELETE FROM PlatformGrants WHERE Username=@username AND PermissionName=@permission',{username,permission})
  await audit(req,'PLATFORM_GRANT',{details:{username,permission,grant}})
  return {ok:true}
}))

linux.get('/teams',requireGlobalAdmin,route(async()=>({
  members:await db.rows('SELECT * FROM HostTeams ORDER BY Team'),
  rules:await db.rows('SELECT * FROM TeamPermissions ORDER BY Team')
})))
linux.post('/teams',requireGlobalAdmin,route(async req=>{
  const {team,username,host,permission,grant}=req.body
  if(typeof team!=='string'||!/^[a-z0-9_-]{1,48}$/.test(team)||typeof grant!=='boolean')throw Error('Check team name')
  if(username){
    if(typeof username!=='string'||(grant&&!account(username)))throw Error('Unknown member')
    await db.query(grant?'INSERT INTO HostTeams (Team,Username) VALUES (@team,@username)':
      'DELETE FROM HostTeams WHERE Team=@team AND Username=@username',{team,username})
  }else{
    if(!['monitor','containers','inference'].includes(permission)||!host)throw Error('Choose a host and permission')
    await db.query(grant?'INSERT INTO TeamPermissions (Team,HostId,PermissionName) VALUES (@team,@host,@permission)':
      'DELETE FROM TeamPermissions WHERE Team=@team AND HostId=@host AND PermissionName=@permission',{team,host,permission})
  }
  await audit(req,'TEAM_ACCESS',{details:{team,username,host,permission,grant}})
  return {ok:true}
}))
