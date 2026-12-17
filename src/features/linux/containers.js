import {randomUUID,randomBytes,createHmac,timingSafeEqual} from 'node:crypto'
import {db} from '../../database/connection.js'
import {audit} from '../../services/audit.service.js'
import {encrypt,decrypt} from '../../services/crypto.service.js'
import {linux,remote,route} from './routes.js'
import {quote,execute} from './ssh.js'
const busy=new Set()
export function validateApp(input) {
  const {name,source,branch,domain,port,health,env='',rust=false}=input
  if(typeof name!=='string'||typeof health!=='string'||typeof source!=='string'||typeof branch!=='string'||!/^[a-z][a-z0-9-]{0,58}$/.test(name)||!name||typeof domain!=='string'||
    !/^(?:[a-z0-9][a-z0-9-]{0,61}[a-z0-9]?\.)+[a-z]{2,63}$/.test(domain)||domain.length>253||
    !Number.isInteger(port)||port<1||port>65535||!/^\/[a-zA-Z0-9_./-]*$/.test(health))throw Error('Check app name, DNS domain, port and health path')
  const git=source?.startsWith('https://')
  if(git?(!/^https:\/\/[a-z0-9.-]+\/[\w./-]+$/i.test(source)||!/^\w[\w./-]*$/.test(branch)):
    !/^[a-z0-9][a-z0-9_./:@-]+$/.test(source||''))throw Error('Provide a public HTTPS Git URL or Docker image')
  if(typeof env!=='string'||env.length>1600||env.split('\n').some(l=>l&&!/^[A-Za-z_][A-Za-z0-9_]*=[^\r\0]*$/.test(l)))throw Error('Use one NAME=value per line, maximum 1600 characters')
  const gitToken=input.gitToken||''
  if(gitToken&&(!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(source)||typeof gitToken!=='string'||!/^[-a-zA-Z0-9_]{10,255}$/.test(gitToken)))
    throw Error('Use a read-only GitHub token with a github.com repository')
  const config={gitToken,source,branch,git,port,health,env,rust,hook:git?randomBytes(32).toString('hex'):null}
  if(Buffer.byteLength(JSON.stringify(config))>2700)throw Error('Configuration too long')
  return config
}
export const rustfile=`# syntax=docker/dockerfile:1
FROM rust:bookworm AS builder
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/target cargo build --locked --release && cp target/release/"$BIN" /app
FROM debian:bookworm-slim
COPY --from=builder /app /app
USER 65532
ENTRYPOINT ["/app"]`
export function cloneStep(cfg){
  const auth=cfg.gitToken?
    'IFS= read -r DC_PAT; export DC_PAT; git -c http.followRedirects=false -c credential.helper= -c '+quote('credential.helper=!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$DC_PAT"; fi; }; f'):'git'
  return 'export GIT_TERMINAL_PROMPT=0; '+auth+' clone --depth=1 --branch '+quote(cfg.branch)+' -- '+quote(cfg.source)+' "$dir"; unset DC_PAT; cd "$dir"; rm -rf .git; '
}
async function deploy(row,rollback=false) {
  const cfg=JSON.parse(decrypt(row.ConfigCipher))
  const slot=row.CurrentSlot==='blue'?'green':'blue'
  const id=row.Id, prefix='dc-'+id, container=prefix+'-'+slot
  if(busy.has(row.HostId))throw Error('A deployment is in progress on this host')
  busy.add(row.HostId)
  const status=state=>db.query('UPDATE ContainerApps SET LastStatus=@state WHERE Id=@id',{id,state})
  try {
    await status('Building')
    await remote(row.HostId,async c=>{
      const run=(cmd,input)=>execute(c,'set -eu; '+cmd,input,1800000)
      await run('docker network inspect dc-web >/dev/null 2>&1 || docker network create dc-web')
      if(!rollback){
        let image=cfg.source
        if(cfg.git){
          image=container+':latest'
          const rust=cfg.rust?'printf %s '+quote(rustfile.replace('COPY . .','COPY . .\nENV BIN='+row.AppName))+' > Dockerfile; ':''
          await run('dir=$(mktemp -d); trap \'rm -rf "$dir"\' EXIT; '+cloneStep(cfg)+(rust?'rm -f Dockerfile; ':'')+rust+'DOCKER_BUILDKIT=1 docker build -t '+image+' .',cfg.gitToken?cfg.gitToken+'\n':'')
        } else await run('docker pull '+quote(image))
        await run('docker rm -f '+container+' >/dev/null 2>&1 || true; docker run -d --restart unless-stopped --network dc-web --name '+container+' --env-file /dev/stdin '+quote(image),cfg.env+'\n')
      }else await run('docker start '+container)
      await status('Checking health')
      try {
        await run('docker run --rm --network dc-web curlimages/curl:latest -fsS --max-time 5 --retry 12 --retry-all-errors --retry-delay 2 '+quote('http://'+container+':'+cfg.port+cfg.health)+' >/dev/null')
      } catch(e){await run('docker stop '+container);throw e}
      const apps=await db.rows('SELECT * FROM ContainerApps WHERE HostId=@host',{host:row.HostId})
      const file=apps.filter(a=>a.CurrentSlot||a.Id===id).map(a=>a.Domain+' {\n reverse_proxy dc-'+a.Id+'-'+(a.Id===id?slot:a.CurrentSlot)+':'+JSON.parse(decrypt(a.ConfigCipher)).port+'\n}').join('\n')
      await run(`mkdir -p "$HOME/.deploy-console/caddy"; cd "$HOME/.deploy-console/caddy"
cat > Caddyfile.next
docker run --rm -v "$PWD:/etc/caddy:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile.next --adapter caddyfile
mv Caddyfile.next Caddyfile
if docker inspect dc-caddy >/dev/null 2>&1; then
 docker exec dc-caddy caddy reload --config /etc/caddy/Caddyfile
else
 docker run -d --name dc-caddy --restart unless-stopped --network dc-web -p 80:80 -p 443:443 -v "$PWD:/etc/caddy:ro" -v dc-caddy-data:/data caddy:2
fi`,file+'\n')
      await db.query("UPDATE ContainerApps SET CurrentSlot=@slot,LastStatus='Active' WHERE Id=@id",{slot,id})
      if(row.CurrentSlot)await run('docker stop '+prefix+'-'+row.CurrentSlot).catch(()=>{})
    })
  }catch(e){await status('Failed');throw e}
  finally {busy.delete(row.HostId)}
}
const find=id=>db.one('SELECT * FROM ContainerApps WHERE Id=@id',{id})
linux.get('/containers/queue',route(async()=> (await db.rows("SELECT q.*,a.AppName,a.HostId FROM ContainerQueue q JOIN ContainerApps a ON q.AppId=a.Id ORDER BY q.Submitted DESC")).slice(0,100)))
linux.get('/containers',route(()=>db.rows('SELECT Id,HostId,AppName,Domain,CurrentSlot,LastStatus FROM ContainerApps')))
linux.post('/containers',route(async req=>{
  const cfg=validateApp(req.body)
  const id=randomUUID(),{host,name,domain}=req.body
  await db.query("INSERT INTO ContainerApps (Id,HostId,AppName,Domain,ConfigCipher,LastStatus) VALUES (@id,@host,@name,@domain,@cipher,'New')",{id,host,name,domain,cipher:encrypt(JSON.stringify(cfg))})
  await audit(req,'CONTAINER_CREATE',{entityId:id})
  return {id,hook:cfg.hook}
}))
linux.post('/containers/:id/:command',route(async req=>{
  const {id,command}=req.params
  const app=await find(id)
  if(!app||!['deploy','rollback'].includes(command))throw Error('Unknown deployment')
  await audit(req,'CONTAINER_'+command.toUpperCase(),{entityId:id})
  return enqueue(id,command)
}))
linux.get('/containers/:id/logs',route(async req=>{
  const app=await find(req.params.id)
  if(!app?.CurrentSlot)throw Error('No active deployment')
  const cfg=JSON.parse(decrypt(app.ConfigCipher))
  let logs=await remote(app.HostId,c=>execute(c,'docker logs --tail 100 dc-'+app.Id+'-'+app.CurrentSlot+' 2>&1'))
  for(const line of cfg.env.split('\n')){
    const value=line.slice(line.indexOf('=')+1)
    if(value)logs=logs.replaceAll(value,'[redacted]')
  }
  return {logs}
}))
export async function pushHook(req,res){
  if(!req.secure||!req.rawBody||req.get('x-github-event')!=='push')return res.sendStatus(403)
  const row=await find(req.params.id)
  if(!row)return res.sendStatus(404)
  const cfg=JSON.parse(decrypt(row.ConfigCipher))
  if(!cfg.hook)return res.sendStatus(403)
  const expected=Buffer.from('sha256='+createHmac('sha256',cfg.hook).update(req.rawBody).digest('hex'))
  const signature=Buffer.from(req.get('x-hub-signature-256')||'')
  if(signature.length!==expected.length||!timingSafeEqual(signature,expected))return res.sendStatus(403)
  if(req.body.ref!=='refs/heads/'+cfg.branch||req.body.deleted)return res.sendStatus(204)

  await audit(req,'GIT_PUSH_DEPLOY',{entityId:row.Id})
  await enqueue(row.Id,'deploy')
  res.sendStatus(202)
}

export async function enqueue(app,operation){
  const id=randomUUID()
  await db.query("INSERT INTO ContainerQueue (Id,AppId,Operation,JobState,Submitted) VALUES (@id,@app,@operation,'Queued',@submitted)",
    {id,app,operation,submitted:new Date().toISOString()})
  return {id}
}
export async function runNext(worker=deploy){
  const job=await db.one("SELECT * FROM ContainerQueue WHERE JobState='Queued' ORDER BY Submitted,Id")
  if(!job)return false
  const id=job.Id
  const claim=await db.query("UPDATE ContainerQueue SET JobState='Running' WHERE Id=@id AND JobState='Queued'",{id})
  if(!claim.rowsAffected[0])return false
  let state='Succeeded'
  try{await worker(await find(job.AppId),job.Operation==='rollback')}
  catch{state='Failed'}
  await db.query("UPDATE ContainerQueue SET JobState=@state WHERE Id=@id",{state,id})
  return true
}
export async function startContainerQueue(){
  await db.query("UPDATE ContainerQueue SET JobState='Interrupted' WHERE JobState='Running'")
  await db.query("UPDATE ContainerApps SET LastStatus='Interrupted' WHERE LastStatus IN ('Building','Checking health')")
  async function tick(){
    try{await runNext()}catch{console.error('Deployment queue unavailable')}
    finally{setTimeout(tick,2000).unref()}
  }
  setTimeout(tick,2000).unref()
}
