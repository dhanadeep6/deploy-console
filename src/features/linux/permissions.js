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
  return {...access,platform:grants.map(g=>g.PermissionName)}
}
export const authorizeLinux=wrap(async(req,res,next)=>{
  if(req.user.access.globalAdmin)return next()
  const grants=(await platformAccess(req.user.access,req.user.userid)).platform
  const segment=req.path.split('/')[1]
  const allowed=segment==='hosts' && req.method==='GET' ?
    (req.path==='/hosts'?grants.length:grants.includes('monitor')):
    grants.includes(({containers:'containers',models:'inference',keys:'inference',inventory:'cloud',import:'cloud'})[segment])
  if(!allowed)return res.status(403).json({error:'Infrastructure permission required'})
  next()
})
linux.get('/users',requireGlobalAdmin,route(async()=>{
  const users=[]
  for(const name of readdirSync(data)){
    const username=name.match(/^user-([a-z0-9_-]+)\.json$/)?.[1]
    if(!username)continue
    const {id,role}=account(username)
    const grants=await platformAccess({},username)
    users.push({username,id,role:db.sqlite?role:'SQL grants',grants:grants.platform})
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
