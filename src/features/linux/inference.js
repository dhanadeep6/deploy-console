import {randomBytes,randomUUID,createHash} from 'node:crypto'
import http from 'node:http'
import {db} from '../../database/connection.js'
import {audit} from '../../services/audit.service.js'
import {linux,remote,route} from './routes.js'
import {execute,quote} from './ssh.js'

const digest=s=>createHash('sha256').update(s).digest('hex')
const integer=(n,max)=>Number.isInteger(n)&&n>0&&n<=max
const day=()=>new Date().toISOString().slice(0,10)

export function launchCommand({engine,model,port,id}) {
  if(typeof model!=='string'||!['ollama','vllm'].includes(engine)||!integer(port,65535)||port<1024||
    !/^[a-zA-Z0-9][a-zA-Z0-9_:./-]{0,127}$/.test(model)||model.includes('..')||!/^[0-9a-f-]{36}$/.test(id))
    throw Error('Check model name, engine and port')
  const name='dc-ai-'+id
  const base='docker run -d --restart unless-stopped --name '+name+' -p 127.0.0.1:'+port
  return engine==='ollama'
    ? base+':11434 -v '+name+':/root/.ollama ollama/ollama && sleep 4 && docker exec '+name+' ollama pull '+quote(model)
    : base+':8000 --gpus all vllm/vllm-openai --model '+quote(model)
}

linux.post('/models',route(async req=>{
  const {host,engine,model,port}=req.body
  const id=randomUUID()
  const command=launchCommand({engine,model,port,id})
  await remote(host,c=>execute(c,command,'',1800000))
  await db.query('INSERT INTO HostedModels (Id,HostId,Engine,ModelName,Port) VALUES (@id,@host,@engine,@model,@port)',{id,host,engine,model,port})
  await audit(req,'MODEL_LAUNCH',{entityId:id,details:{engine,model}})
  return {id}
}))
linux.get('/models',route(async()=>({
  models:await db.rows('SELECT * FROM HostedModels'),
  keys:await db.rows('SELECT Id,ModelId,Label,DailyLimit,MaxOutput,UsageDay,Calls,Tokens,Revoked,Expires FROM ModelKeys')
})))
linux.post('/keys',route(async req=>{
  const {model,label,limit,output,days}=req.body
  if(!integer(limit,1000000)||!integer(output,32768)||!integer(days,365)||!label?.trim()||label.length>80||
    !await db.one('SELECT Id FROM HostedModels WHERE Id=@model',{model}))throw Error('Invalid model or key limits')
  const token='dc_'+randomBytes(32).toString('hex')
  const id=randomUUID()
  await db.query('INSERT INTO ModelKeys (Id,ModelId,Label,TokenHash,DailyLimit,MaxOutput,UsageDay,Expires) VALUES (@id,@model,@label,@hash,@limit,@output,@day,@expires)',
    {id,model,label,hash:digest(token),limit,output,day:day(),expires:new Date(Date.now()+days*86400000).toISOString()})
  await audit(req,'MODEL_KEY_CREATE',{entityId:id,details:{model,limit,output,days}})
  return {id,token}
}))
linux.post('/keys/:id/revoke',route(async req=>{
  await db.query('UPDATE ModelKeys SET Revoked=1 WHERE Id=@id',{id:req.params.id})
  await audit(req,'MODEL_KEY_REVOKE',{entityId:req.params.id})
  return {ok:true}
}))

function infer(model,payload) {
  return remote(model.HostId,client=>sendThroughTunnel(client,model.Port,payload))
}
export function sendThroughTunnel(client,port,payload){
  return new Promise((resolve,reject)=>{
    const body=JSON.stringify(payload)
    const request=http.request({
      host:'127.0.0.1',port,path:'/v1/chat/completions',method:'POST',
      headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)},
      createConnection:(_opts,done)=>{client.forwardOut('127.0.0.1',0,'127.0.0.1',port,done)},
      signal:AbortSignal.timeout(180000)
    },res=>{
      let raw=''
      res.setEncoding('utf8')
      res.on('error',reject).on('data',chunk=>{raw+=chunk;if(raw.length>4000000)request.destroy(Error('Response too large'))})
      res.on('end',()=>{
        try {
          if(res.statusCode!==200)throw Error()
          resolve(JSON.parse(raw))
        } catch {reject(Error('Inference failed'))}
      })
    })
    request.on('error',reject)
    request.end(body)
  })
}
export function chatHandler(send=infer) {
  return async(req,res)=>{
    res.set('Cache-Control','no-store')
    const fail=(status,message)=>res.status(status).json({error:{message}})
    if(!req.secure)return fail(403,'HTTPS required')
    const token=req.headers.authorization?.match(/^Bearer (dc_[0-9a-f]{64})$/)?.[1]
    if(!token)return fail(401,'API token required')
    try {
      const key=await db.one('SELECT * FROM ModelKeys WHERE TokenHash=@hash AND Revoked=0 AND Expires>@now',{hash:digest(token),now:new Date().toISOString()})
      if(!key)return fail(401,'Invalid or expired token')
      const model=await db.one('SELECT * FROM HostedModels WHERE Id=@id',{id:key.ModelId})
      const {messages,model:name,max_tokens=key.MaxOutput,stream}=req.body
      if(name!==model.ModelName)return fail(403,'Model outside token scope')
      if(stream||!integer(max_tokens,key.MaxOutput)||!Array.isArray(messages)||!messages.length||messages.length>100||
        !messages.every(m=>['user','assistant','system'].includes(m?.role)&&typeof m.content==='string')||
        JSON.stringify(messages).length>64000)return fail(400,'Use text messages and check max_tokens')
      const id=key.Id,today=day()
      const result=await db.query(`UPDATE ModelKeys SET Calls=CASE WHEN UsageDay=@today THEN Calls+1 ELSE 1 END, UsageDay=@today
        WHERE Id=@id AND Revoked=0 AND Expires>@now AND (UsageDay<>@today OR Calls<DailyLimit)`,
        {today,id,now:new Date().toISOString()})
      if(!result.rowsAffected[0])return fail(429,'Daily request allowance exhausted')
      const reply=await send(model,{model:name,messages:messages.map(({role,content})=>({role,content})),max_tokens,stream:false})
      const used=reply.usage?.total_tokens
      if(integer(used,10000000))await db.query('UPDATE ModelKeys SET Tokens=Tokens+@used WHERE Id=@id',{used,id})
      return res.json(reply)
    }catch{return fail(502,'Inference unavailable')}
  }
}
