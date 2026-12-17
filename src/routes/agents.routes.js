import { existsSync, readFileSync } from 'node:fs'
import { createHash, timingSafeEqual } from 'node:crypto'
import { valid } from '../auth/local-accounts.js'
import { openStore } from '../database/agent-jobs.js'
import { wrap, requireAuth, requireGlobalAdmin } from '../middleware/auth.js'
import { db } from '../database/connection.js'
import { audit } from '../services/audit.service.js'

export async function mountAgents(app) {
  const file = process.env.TARGETS_FILE || 'targets.json'
  const targets = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {}
  const seen = new Map(), tokens = new Set()
  for (const [name,t] of Object.entries(targets)) {
    if(typeof t.token==='string'&&t.token.length>=32)t.tokenHash=createHash('sha256').update(t.token).digest('hex')
    if (!valid(name) || !/^[a-f0-9]{64}$/.test(t.tokenHash) ||
        tokens.has(t.tokenHash) || !Array.isArray(t.actions) || !t.actions.every(valid))
      throw Error('Invalid agent configuration for '+name)
    tokens.add(t.tokenHash)
  }
  const store = await openStore()
  app.get('/api/health',wrap(async(req,res)=>{
    await db.one("SELECT COUNT(*) AS available FROM dbo.tbl_Setting")
    await store.list()
    res.json({ok:true,time:new Date().toISOString()})
  }))
  const host = name => valid(name) && Object.hasOwn(targets,name) && targets[name]
  app.post(['/claim','/finish'],wrap(async (req,res) => {
    const {target,id,status} = req.body || {}
    const t = host(target)
    const given = createHash('sha256').update(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]||'').digest()
    const expected = Buffer.from(t?.tokenHash||'', 'hex')
    if (!t || given.length !== expected.length || !timingSafeEqual(given,expected))
      return res.status(401).json({error:'Invalid agent'})
    seen.set(target,Date.now())
    if (req.path === '/claim') return res.json(await store.claim(target))
    if (typeof id !== 'string' || !['failed','succeeded'].includes(status) ||
        !await store.change(id,target,'running',status))
      return res.status(409).json({error:'Invalid job state'})
    res.json({ok:true})
  }))
  app.use('/api/agents',requireAuth,(req,res,next) => {
    if (!req.user.access.globalView && !req.user.access.globalAdmin) return res.sendStatus(403)
    next()
  })
  app.get('/api/agents',wrap(async (req,res) => {
    const hosts = Object.entries(targets).map(([name,t]) => ({
      name, actions:t.actions, lastSeen:seen.get(name), online:Date.now()-seen.get(name)<30000
    }))
    res.json({engine:store.engine,targets:hosts,jobs:await store.list()})
  }))
  app.post('/api/agents/queue', requireGlobalAdmin,wrap(async(req,res) => {
    const {target,action} = req.body
    if (!host(target)?.actions?.includes(action)) return res.status(400).json({error:'Unknown agent action'})
    const id = await store.enqueue(target,action,req.user.userid)
    await audit(req,'AGENT_QUEUE',{entityType:'Agent',entityId:target,details:{id,action}})
    res.status(201).json({id})
  }))
  app.post('/api/agents/cancel',requireGlobalAdmin,wrap(async(req,res) => {
    const {target,id} = req.body
    if (!host(target) || typeof id !== 'string' || !await store.change(id,target,'queued','cancelled'))
      return res.status(409).json({error:'Already claimed or unavailable'})
    await audit(req,'AGENT_CANCEL',{entityType:'Agent',entityId:target,details:{id}})
    res.json({ok:true})
  }))
  return store
}
