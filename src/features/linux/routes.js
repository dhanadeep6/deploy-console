import {Router} from 'express'
import {randomUUID} from 'node:crypto'
import {db} from '../../database/connection.js'
import {encrypt,decrypt} from '../../services/crypto.service.js'
import {audit} from '../../services/audit.service.js'
import {address,connect,execute,provision} from './ssh.js'

export const linux=Router()
const challenges=new Map()
export const route=fn=>async(req,res)=>{
  res.set('Cache-Control','no-store')
  try {
    let result=await fn(req)
    if(req.hostScope&&req.method==='GET'){
      if(Array.isArray(result))result=result.filter(r=>req.hostScope.has(r.HostId??r.Id))
      if(result.models){
        result.models=result.models.filter(m=>req.hostScope.has(m.HostId))
        result.keys=result.keys.filter(k=>result.models.some(m=>m.Id===k.ModelId))
      }
    }
    res.json(result)
  }
  catch(e) {
    await audit(req,'INFRA_FAILURE',{outcome:'Error',details:{operation:req.route.path}})
    if(req.route.path==='/enroll' && !['Inspect and confirm the SSH fingerprint again','Host already enrolled','Already provisioning','Provisioning supports Ubuntu and Debian','Host key changed. Verify the fingerprint independently.'].includes(e.message))
      return res.status(400).json({error:'Provisioning failed. Check SSH credentials, OS and sudo access. Inspect the fingerprint before retrying.'})
    res.status(400).json({error:e.code?'Operation failed. Check configuration and existing records.':e.message})
  }
}
linux.use((req,res,next)=>{
  if(!req.secure && !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))
    return res.status(403).json({error:'Use HTTPS'})
  next()
})
linux.post('/inspect',route(async req=>{
  const target=address(req.body)
  const fingerprint=await connect(target,{username:'probe'})
  const id=randomUUID()
  for(const [key,row] of challenges) if(row.until<Date.now()) challenges.delete(key)
  challenges.set(id,{...target,fingerprint,owner:req.user.userid,until:Date.now()+300000})
  return {id,fingerprint}
}))
const pending=new Set()
linux.post('/enroll',route(async req=>{
  const {id,confirmed,username,password,privateKey,install}=req.body
  const target=challenges.get(id)
  challenges.delete(id)
  if(!target || target.owner!==req.user.userid || target.until<Date.now() || confirmed!==target.fingerprint)
    throw Error('Inspect and confirm the SSH fingerprint again')
  const {host,port,fingerprint}=target
  const name=host+':'+port
  if(pending.has(name)) throw Error('Already provisioning')
  pending.add(name)
  try {
    if(await db.one('SELECT Id FROM LinuxHosts WHERE Host=@host AND Port=@port',{host,port})) throw Error('Host already enrolled')
    const key=randomUUID()
    const result=await provision({...target,username,password,privateKey,install:install===true},async(os,secret)=>{
      await db.query('INSERT INTO LinuxHosts (Id,Host,Port,Fingerprint,Platform,KeyCipher) VALUES (@key,@host,@port,@fingerprint,@os,@cipher)',
        {key,host,port,fingerprint,os,cipher:encrypt(secret)})
    })
    await audit(req,'LINUX_ENROLL',{entityId:key,details:{host,port,install:install===true}})
    return result
  } finally {pending.delete(name)}
}))
linux.get('/hosts',route(()=>db.rows('SELECT Id,Host,Port,Fingerprint,Platform FROM LinuxHosts ORDER BY Host')))
export async function remote(id,fn) {
  const h=await db.one('SELECT * FROM LinuxHosts WHERE Id=@id',{id})
  if(!h) throw Error('Unknown Linux host')
  const client=await connect({host:h.Host,port:h.Port},{username:'deploy',privateKey:decrypt(h.KeyCipher)},h.Fingerprint)
  try {return await fn(client)} finally {client.end()}
}
linux.get('/hosts/:id/status',route(req=>remote(req.params.id,async c=>({
  summary:await execute(c,`uptime
LC_ALL=C top -bn2 -d 0.3 | grep -i 'cpu(s)' | tail -1
free -h | head -2
df -h /
docker version --format '{{.Server.Version}}' 2>/dev/null || echo 'Docker unavailable'
docker ps --format '{{.Names}} {{.Status}}' 2>/dev/null || true`)
}))))
