import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {poll,runAction} from '../agents/agent.js'

const dir = mkdtempSync(join(tmpdir(),'console-test-'))
process.env.DATA_DIR = dir
const {openStore} = await import('../src/database/agent-jobs.js')

test('registration creates a matching, host-specific configuration', async () => {
  const file = join(dir,'targets.json')
  execFileSync(process.execPath,['cli/register-agent.js','demo'],{env:{...process.env,TARGETS_FILE:file}})
  const agent = JSON.parse(readFileSync(join(dir,'agent-demo.json')))
  const targets = JSON.parse(readFileSync(file))
  assert.equal(targets.demo.token,undefined)
  assert.equal((await import('node:crypto')).createHash('sha256').update(agent.token).digest('hex'),targets.demo.tokenHash)
  assert.deepEqual(targets.demo.actions,['check-node'])
  assert.deepEqual(agent.actions['check-node'].steps,[['node','--version']])
})

test('rejects incomplete database credentials',async () => {
  await assert.rejects(openStore({SQL_USER:'test'}), /Incomplete/)
})
test('agent refuses unknown actions and plaintext remote connections', async () => {
  await assert.rejects(runAction({},'deploy'),/unavailable/)
  await assert.rejects(poll({url:'http://example.org'}), /HTTPS/)
})
test('local accounts, job lifecycle and durable SQLite history', async t => {
  const token = crypto.randomUUID()
  const file = join(dir,'agent-targets.json')
  writeFileSync(file,JSON.stringify({lab:{token,actions:['verify']}}))
  Object.assign(process.env,{DATA_DIR:dir, PORT:'0',HOST:'127.0.0.1',SQL_USER:'',SQL_PASSWORD:'',TARGETS_FILE:file,COOKIE_SECURE:'false'})
  const {start} = await import('../src/server.js')
  const server = await start()
  if (!server.listening) await new Promise(resolve=>server.once('listening',resolve))
  t.after(async () => {
    server.close()
    await server.listeners('request')[0].locals.agents.close()
    const {db} = await import('../src/database/connection.js')
    db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const url = 'http://127.0.0.1:'+server.address().port
  const post = (path,body={},cookie='') => fetch(url+path,{method:'POST',
    headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(body)})
  async function login(username) {
    const password = execFileSync(process.execPath,['src/auth/local-accounts.js',username,username],{encoding:'utf8'}).trim().split(' ').at(-1)
    const res = await post('/api/auth/login',{username,password})
    assert.equal(res.status,200)
    return res.headers.get('set-cookie').split(';')[0]
  }
  assert.equal((await fetch(url+'/api/health')).status,200)
  assert.equal((await fetch(url+'/api/agents')).status,401)
  assert.equal((await post('/claim',{target:'lab'})).status,401)
  const body = {target:'lab',action:'verify'}
  const viewer = await login('viewer')
  assert.equal((await post('/api/agents/queue',body,viewer)).status,403)
  const admin = await login('admin')
  assert.equal((await post('/api/auth/login',{username:'admin',password:'wrong'})).status,401)
  assert.equal((await post('/api/agents/queue',{...body,action:'other'},admin)).status,400)
  const {id} = await (await post('/api/agents/queue',body,admin)).json()
  assert.equal((await post('/api/agents/cancel',{id,target:'lab'},admin)).status,200)
  assert.equal((await post('/api/agents/queue',body,admin)).status,201)
  await poll({url,token,target:'lab',actions:{verify:{cwd:dir,steps:[[process.execPath,'--version']],health:url+'/api/health'}}})
  const state = await (await fetch(url+'/api/agents',{headers:{cookie:viewer}})).json()
  assert.equal(state.engine,'SQLite')
  assert.deepEqual(state.jobs.map(j=>j.status).sort(),['cancelled','succeeded'])
  assert.equal(state.targets[0].token,undefined)
  const db = await openStore({})
  assert.equal((await db.list()).length,2)
  db.close()
  assert.match((await post('/api/auth/logout',{},admin)).headers.get('set-cookie'),/Expires=/)
  assert.equal((await fetch(url+'/api/agents',{headers:{cookie:''}})).status,401)
})
