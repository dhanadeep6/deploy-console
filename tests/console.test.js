import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'

test('full console on SQLite', async t => {
  const dir = mkdtempSync(join(tmpdir(),'inventory-'))
  Object.assign(process.env,{INVENTORY_ONLY:'true',DATA_DIR:dir, PORT:'0',HOST:'127.0.0.1',SQL_USER:'',SQL_PASSWORD:'',TARGETS_FILE:join(dir,'targets.json'),COOKIE_SECURE:'false'})
  const {start} = await import('../src/server.js')
  const server = await start()
  if (!server.listening) await once(server,'listening')
  const url = 'http://127.0.0.1:'+server.address().port
  t.after(async () => {
    server.close()
    const {db} = await import('../src/database/connection.js')
    await server.listeners("request")[0].locals.agents.close()
    db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  let cookie=''
  async function api(path,body,expected=200,method=body?'POST':'GET') {
    const r=await fetch(url+'/api/'+path,{method,headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)})
    const data=await r.json()
    assert.equal(r.status,expected,path+' '+(data.error||''))
    if (r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0]
    return data
  }
  async function login(username) {
    const password=execFileSync(process.execPath,['src/auth/local-accounts.js',username,username],{encoding:'utf8'}).trim().split(' ').at(-1)
    await api('auth/login',{username,password})
  }
  assert.match(await (await fetch(url)).text(),/js\/app.js/)
  await t.test('MFA requires a valid code, rejects replay and uses a standard test vector',async()=>{
    const {codeAt,base32}=await import('../src/auth/totp.js')
    const {encrypt}=await import('../src/services/crypto.service.js')
    const {account}=await import('../src/auth/local-accounts.js')
    const {writeFileSync}=await import('node:fs')
    const key=Buffer.from('12345678901234567890')
    assert.equal(codeAt(key,1), '287082')
    assert.equal(base32(Buffer.from('foo')),'MZXW6')
    const username='second'
    const password=execFileSync(process.execPath,['src/auth/local-accounts.js',username],{encoding:'utf8'}).trim().split(' ').at(-1)
    writeFileSync(join(dir,'user-second.json'),JSON.stringify({...account(username),mfa:encrypt(key.toString('hex')),lastStep:0}))
    await api('auth/login',{username,password},401)
    const otp=codeAt(key,Math.floor(Date.now()/30000))
    await api('auth/login',{username,password,otp})
    await api('auth/login',{username,password,otp},401)
  })
  await login('viewer')
  const viewerCookie=cookie
  await api('servers',{},403)
  await api('linux/hosts',undefined,403)
  await api('dashboard')
  await login('admin')
  await t.test('monitor grants do not allow model administration',async()=>{
    const adminCookie=cookie
    await api('linux/users',{username:'viewer',permission:'monitor',grant:true})
    cookie=viewerCookie
    await api('linux/hosts')
    await api('linux/models',undefined,403)
    await api('linux/users',undefined,403)
    cookie=adminCookie
    await api('linux/users',{username:'viewer',permission:'monitor',grant:false})
    cookie=viewerCookie
    await api('linux/hosts',undefined,403)
    cookie=adminCookie
  })
  await api('linux/inspect',{host:'invalid'},400)
  await api('linux/enroll',{confirmed:true},400)
  assert.deepEqual(await api('linux/hosts'),[])
  await t.test('model-bound access, metering, daily cap and revocation',async()=>{
    const {db}=await import('../src/database/connection.js')
    const {chatHandler,launchCommand}=await import('../src/features/linux/inference.js')
    assert.throws(()=>launchCommand({model:';exit',engine:'ollama',port:8000,id:crypto.randomUUID()}))
    assert.match(launchCommand({model:'qwen',engine:'ollama',port:8000,id:crypto.randomUUID()}),/127.0.0.1:8000/)
    await db.query("INSERT INTO LinuxHosts VALUES ('lab','127.0.0.1',22,'ubuntu','test','test')")
    await db.query("INSERT INTO HostedModels VALUES ('demo','lab','ollama','demo',8050)")
    const {token,id}=await api('linux/keys',{label:'test',model:'demo',limit:1,output:40,days:1})
    assert.ok(token)
    const chat=chatHandler(async()=>({usage:{total_tokens:13}}))
    async function request(model='demo',max_tokens=10,secure=true){
      let status=200
      await chat({secure,headers:{authorization:'Bearer '+token},body:{model,max_tokens,messages:[{role:'user',content:'hello'}]}},
        {set(){},status(n){status=n;return this},json(){}})
      return status
    }
    assert.equal(await request('demo',10,false),403)
    assert.equal(await request('other'),403)
    assert.equal(await request('demo',41),400)
    assert.deepEqual((await Promise.all([request(),request()])).sort(),[200,429])
    const list=await api('linux/models')
    assert.equal(list.keys[0].Tokens,13)
    assert.ok(!JSON.stringify(list).includes(token))
    await api('linux/keys/'+id+'/revoke',{})
    assert.equal(await request(),401)
    const limited=await api('linux/keys',{label:'budget',model:'demo',limit:100,output:20,days:1,rpm:1,monthly:20})
    const run=async amount=>{
      let status=200
      await chatHandler(async()=>({usage:{completion_tokens:6,total_tokens:16}}))(
        {secure:true,headers:{authorization:'Bearer '+limited.token},body:{model:'demo',max_tokens:amount,messages:[{role:'user',content:'test'}]}},
        {set(){},status(n){status=n;return this},json(){}})
      return status
    }
    assert.deepEqual((await Promise.all([run(10),run(10)])).sort(),[200,429])
    await db.query("UPDATE ModelKeys SET MinuteKey='' WHERE Id=@id",{id:limited.id})
    assert.equal(await run(15),429)
    assert.equal(await run(14),200)
    assert.equal((await db.one('SELECT OutputUsed FROM ModelKeys WHERE Id=@id',{id:limited.id})).OutputUsed,12)
  })
  await t.test('team grants filter models, keys and host operations',async()=>{
    const {db}=await import('../src/database/connection.js')
    await db.query("INSERT INTO LinuxHosts VALUES ('other','127.0.0.2',22,'ubuntu','other','other')")
    const admin=cookie
    await api('linux/teams',{team:'ml',username:'viewer',grant:true})
    await api('linux/teams',{team:'ml',host:'other',permission:'inference',grant:true})
    cookie=viewerCookie
    assert.deepEqual((await api('linux/hosts')).map(h=>h.Id),['other'])
    assert.deepEqual(await api('linux/models'),{models:[],keys:[]})
    await api('linux/keys',{model:'demo'},403)
    await api('linux/models/demo/start',{},403)
    await api('linux/teams',undefined,403)
    cookie=admin
    await api('linux/teams',{team:'ml',username:'viewer',grant:false})
    cookie=viewerCookie
    await api('linux/models',undefined,403)
    cookie=admin
  })
  await t.test('local reviewer scopes and self-approval exclusion',async()=>{
    const {resolveApprovers}=await import('../src/features/release-governance/approvers.js')
    await api('v30/assignments',{username:'viewer',scope:'Deployment',level:1})
    assert.equal((await resolveApprovers({},'demo','viewer')).levels.length,0)
    assert.equal((await resolveApprovers({},'demo','admin')).levels.length,1)
    const [row]=await api('v30/assignments')
    await api('v30/assignments/'+row.id,undefined,200,'DELETE')
    assert.deepEqual(await api('v30/assignments'),[])
  })
  await t.test('deployment settings encrypt secrets and validate source and DNS',async()=>{
    const {db}=await import('../src/database/connection.js')
    const form={host:'lab',name:'demo',domain:'example.org',source:'https://example.org/demo.git',branch:'main',env:'KEY=never-store-cleartext',port:9000,health:'/ready'}
    await api('linux/containers',{...form,source:'-flag'},400)
    await api('linux/containers',{...form,domain:'unsafe;'},400)
    const created=await api('linux/containers',form)
    const {enqueue,runNext,cloneStep,validateApp}=await import('../src/features/linux/containers.js')
    const gitToken='private_test_123'
    const cfg=validateApp({...form,source:'https://github.com/test/example',gitToken})
    assert.ok(!cloneStep(cfg).includes(gitToken))
    assert.throws(()=>validateApp({...form,source:'https://other.example/test/example',gitToken}))
    await enqueue(created.id,'rollback')
    let calls=0
    const worker=async(row,rollback)=>{calls++;assert.equal(row.Id,created.id);assert.ok(rollback)}
    await Promise.all([runNext(worker),runNext(worker)])
    assert.equal(calls,1)
    assert.equal((await api('linux/containers/queue'))[0].JobState,'Succeeded')
    const row=await db.one('SELECT * FROM ContainerApps')
    assert.ok(!row.ConfigCipher.includes('never-store-cleartext'))
    assert.ok(!row.ConfigCipher.includes(created.hook))
    assert.equal((await api('linux/containers'))[0].ConfigCipher,undefined)
  })
  await t.test('read-only cloud adapters paginate and normalize VM inventory',async()=>{
    const {discover}=await import('../src/features/linux/cloud.js')
    const aws=await discover('aws',{AWS_REGION:'test'},{send:async cmd=>({
      NextToken:cmd.input.NextToken?undefined:'second',Reservations:[{Instances:[{InstanceId:cmd.input.NextToken||'first'}]}]
    })})
    assert.equal(aws.length,2)
    const azure=await discover('azure',{},{virtualMachines:{listAll:async function*(){yield {id:'azure',name:'vm',location:'region'}}}})
    assert.equal(azure[0].name,'vm')
    await api('linux/import',{provider:'unexpected'},400)
  })
  const host={ServerName:'build',HostName:'build.example.org'}
  const {ServerId}=await api('servers',host)
  await api('servers',host,409)
  await api('servers/'+ServerId,{Description:'Test'},200,'PUT')
  const {AppId}=await api('apps',{AppCode:'sample',DisplayName:'Sample',RepoFolder:'sample'})
  const app='apps/'+AppId
  for(const runtime of ['go','node','python']) await api(app+'/components',{ComponentCode:runtime,Runtime:runtime,Kind:'backend',HostingMode:'service'})
  await api(app+'/environments',{EnvName:'staging',SourceServerId:ServerId,TargetServerId:ServerId,Branch:'main'})
  assert.equal((await api(app)).components.length,3)
  assert.equal((await api('dashboard')).stats.Apps,1)
  const created = await api('v22/apps',{
    sourceServerId:ServerId, app:{AppCode:'service',DisplayName:'Service',RepoFolder:'service'},
    components:[{ComponentCode:'api',Kind:'backend',Runtime:'go',HostingMode:'service',EntryPoint:'api.exe'}],
    environments:[{EnvName:'test',TargetServerId:ServerId,Branch:'main',targets:{api:{
      DeployRoot:'D:\\apps\\service',BluePort:5301,GreenPort:5302,GatewayPort:5300,SwitchMode:'gateway'
    }}}]
  })
  assert.equal((await api('apps/'+created.AppId)).targets[0].GatewayPort,5300)
  assert.equal((await api('servers'))[0].Description,'Test')
  assert.equal((await api('v30/settings')).schema.ok,true)
  const {registerWorkflow,createJob} = await import('../src/services/jobs.service.js')
  registerWorkflow('LOCAL_TEST',async ctx => {
    await ctx.step('Check','local',async()=>ctx.log('Test step executed'))
    return {verified:true}
  })
  const id = await createJob({type:'LOCAL_TEST',title:'Test',appId:AppId,user:{userid:'admin',empid:'admin',name:'Admin'}})
  let job
  for(let i=0;i<30;i++) {
    job = await api('jobs/'+id)
    if (job.Status==='Succeeded' || job.Status==='Failed') break
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  assert.equal(job.Status,'Succeeded',job.ErrorMessage)
  const store=(await import('../src/database/connection.js')).db
  assert.match((await store.one('SELECT ParamsJson FROM tbl_Job WHERE JobId=@id',{id})).ParamsJson,/^v2:/)
  assert.equal(job.steps[0].Status,'Succeeded')
  assert.ok((await api('jobs/'+id+'/logs')).logs.some(row=>row.Line.includes('Test step executed')))
  for(const path of ['auth/me','apps',app+'/history','jobs','gateway','monitor','v30/settings/ApprovalDirectory','admin/settings','admin/certs','admin/audit','v28/creators','v28/can-create','v27/removed-apps','v30/me','v30/register','v30/register/list','v30/approvals','v30/requests','v30/form/apps','v30/settings','v25/server-notes'])
    await t.test(path,async()=>{await api(path)})
})
