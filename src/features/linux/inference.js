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
  keys:await db.rows('SELECT Id,ModelId,Label,DailyLimit,MaxOutput,Rpm,MonthlyCap,MonthKey,OutputUsed,UsageDay,Calls,Tokens,Revoked,Expires FROM ModelKeys')
})))
export function runtimeCommand(id,action){
  if(!/^[a-f0-9-]{36}$/.test(id)||!['start','stop','status'].includes(action))throw Error('Invalid model action')
  const name='dc-ai-'+id
  const inspect="docker inspect --format '{{.State.Status}}' "+name+
    "; nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader 2>/dev/null || echo 'GPU telemetry unavailable'"
  return 'set -e; '+(action==='status'?'':'docker '+action+' '+name+' >/dev/null; ')+inspect
}
linux.post('/models/:id/:action',route(async req=>{
  const {id,action}=req.params
  const command=runtimeCommand(id,action)
  const model=await db.one('SELECT HostId FROM HostedModels WHERE Id=@id',{id})
  if(!model)throw Error('Unknown model')
  await audit(req,'MODEL_'+action.toUpperCase(),{entityId:id})
  return {summary:await remote(model.HostId,c=>execute(c,command))}
}))
linux.post('/keys',route(async req=>{
  const {model,label,limit,output,days,rpm=60,monthly=1000000}=req.body
  if(!integer(rpm,10000)||!integer(monthly,1000000000)||monthly<output)throw Error("Check minute and monthly limits")
  if(!integer(limit,1000000)||!integer(output,32768)||!integer(days,365)||!label?.trim()||label.length>80||
    !await db.one('SELECT Id FROM HostedModels WHERE Id=@model',{model}))throw Error('Invalid model or key limits')
  const token='dc_'+randomBytes(32).toString('hex')
  const id=randomUUID()
  await db.query('INSERT INTO ModelKeys (Id,ModelId,Label,TokenHash,DailyLimit,MaxOutput,Rpm,MonthlyCap,MonthKey,OutputUsed,UsageDay,Expires) VALUES (@id,@model,@label,@hash,@limit,@output,@rpm,@monthly,@month,0,@day,@expires)',
    {id,model,label,hash:digest(token),limit,output,rpm,monthly,month:day().slice(0,7),day:day(),expires:new Date(Date.now()+days*86400000).toISOString()})
  await audit(req,'MODEL_KEY_CREATE',{entityId:id,details:{model,limit,output,days}})
  return {id,token}
}))
linux.post('/keys/:id/revoke',route(async req=>{
  await db.query('UPDATE ModelKeys SET Revoked=1 WHERE Id=@id',{id:req.params.id})
  await audit(req,'MODEL_KEY_REVOKE',{entityId:req.params.id})
  return {ok:true}
}))

function infer(model,payload,onEvent,signal) {
  return remote(model.HostId,client=>sendThroughTunnel(client,model.Port,payload,onEvent,signal))
}
export function sendThroughTunnel(client,port,payload,onEvent,signal){
  return new Promise((resolve,reject)=>{
    const body=JSON.stringify(payload)
    const request=http.request({
      host:'127.0.0.1',port,path:'/v1/chat/completions',method:'POST',
      headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)},
      createConnection:(_opts,done)=>{client.forwardOut('127.0.0.1',0,'127.0.0.1',port,done)},
      signal:AbortSignal.any([AbortSignal.timeout(180000),...(signal?[signal]:[])])
    },res=>{
      if(res.statusCode===200 && payload.stream){
        readStream(res,onEvent).then(resolve,reject)
        return
      }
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
      if((stream!==undefined&&typeof stream!=="boolean")||!integer(max_tokens,key.MaxOutput)||!Array.isArray(messages)||!messages.length||messages.length>100||
        !messages.every(m=>['user','assistant','system'].includes(m?.role)&&typeof m.content==='string')||
        JSON.stringify(messages).length>64000)return fail(400,'Use text messages and check max_tokens')
      const now=new Date().toISOString(),id=key.Id,month=now.slice(0,7)
      const result=await db.query(`UPDATE ModelKeys SET
        Calls=CASE WHEN UsageDay=@today THEN Calls+1 ELSE 1 END, UsageDay=@today,
        MinuteCalls=CASE WHEN MinuteKey=@minute THEN MinuteCalls+1 ELSE 1 END, MinuteKey=@minute,
        OutputUsed=CASE WHEN MonthKey=@month THEN OutputUsed+@amount ELSE @amount END, MonthKey=@month
        WHERE Id=@id AND Revoked=0 AND Expires>@now AND (UsageDay<>@today OR Calls<DailyLimit)
        AND (Rpm=0 OR MinuteKey<>@minute OR MinuteCalls<Rpm)
        AND (MonthlyCap=0 OR (CASE WHEN MonthKey=@month THEN OutputUsed ELSE 0 END)+@amount<=MonthlyCap)`,
        {today:now.slice(0,10),minute:now.slice(0,16),month,id,now,amount:max_tokens})
      if(!result.rowsAffected[0])return fail(429,'Minute, day or monthly output allowance exhausted')
      const controller=new AbortController()
      res.once?.('close',()=>controller.abort())
      const emit=event=>{
        if(!res.headersSent)res.set('Content-Type','text/event-stream').set('X-Accel-Buffering','no')
        res.write('data: '+JSON.stringify(event)+'\n\n')
      }
      const reply=await send(model,{model:name,messages:messages.map(({role,content})=>({role,content})),max_tokens,
        stream:!!stream,...(stream?{stream_options:{include_usage:true}}:{})},emit,controller.signal)
      const used=reply.usage?.total_tokens,output=reply.usage?.completion_tokens
      const refund=Number.isInteger(output)&&output>=0&&output<=max_tokens?max_tokens-output:0
      await db.query(`UPDATE ModelKeys SET Tokens=Tokens+@used,
        OutputUsed=OutputUsed-CASE WHEN MonthKey=@month THEN @refund ELSE 0 END WHERE Id=@id`,
        {used:integer(used,10000000)?used:0,month,refund,id})
      if(stream){
        if(!res.headersSent)res.set('Content-Type','text/event-stream')
        return res.end('data: [DONE]\n\n')
      }
      return res.json(reply)
    }catch{
      if(res.headersSent)return res.end('data: {"error":{"message":"Interrupted stream"}}\n\n')
      return fail(502,'Inference unavailable')
    }
  }
}

export async function readStream(source,emit){
  let pending='',size=0,usage
  source.setEncoding('utf8')
  for await(const chunk of source){
    size+=chunk.length
    if(size>4000000)throw Error('Response too large')
    const lines=(pending+chunk).split('\n')
    pending=lines.pop()
    for(const line of lines){
      if(!line.startsWith('data:'))continue
      const value=line.slice(5).trim()
      if(value==='[DONE]')return {usage}
      const event=JSON.parse(value)
      if(event.error)throw Error('Model error')
      if(event.usage)usage=event.usage
      emit(event)
    }
  }
  throw Error('Incomplete stream')
}
