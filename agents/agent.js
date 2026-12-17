import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'

export async function runAction(actions, name) {
  if (!Object.hasOwn(actions, name)) throw Error('Action unavailable')
  const { cwd, steps, health } = actions[name]
  if (!cwd || !Array.isArray(steps) || !steps.length) throw Error('Invalid recipe')
  for (const step of steps) {
    if (!Array.isArray(step) || !step.length || !step.every(s => typeof s === 'string'))
      throw Error('Expected executable and arguments')
    const [program,...args] = step
    await promisify(execFile)(program,args,{cwd,timeout:900000,windowsHide:true,
      killSignal:'SIGKILL',maxBuffer:8*1024*1024})
  }
  if (health) {
    for (let i=0;i<10;i++) {
      try {
        const response = await fetch(health,{signal:AbortSignal.timeout(3000),redirect:'error'})
        await response.body?.cancel()
        if (response.ok) return
      } catch {}
      await sleep(2000)
    }
    throw Error('Health check failed')
  }
}

export async function poll(config) {
  const {url, target, token, actions} = config
  const base = new URL(url)
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(base.hostname)))
    throw Error('Remote agents require HTTPS')
  async function post(path, body) {
    const response = await fetch(new URL(path,base),{method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify({target,...body}),signal:AbortSignal.timeout(10000)})
    if (!response.ok) throw Error('Console returned ' + response.status)
    return response.json()
  }
  const job = await post('/claim',{})
  if (!job) return
  let status = 'failed'
  try {
    await runAction(actions,job.action)
    status = 'succeeded'
  } catch (e) { console.error(job.id, 'Recipe failed', e.code || 'Check local configuration and health') }
  for (let i=0;;i++) {
    try { await post('/finish',{id:job.id,status}); break }
    catch (e) { if (i===3) throw e; await sleep(2000) }
  }
  console.log(job.id,status)
}

if (import.meta.main) {
  const config = JSON.parse(readFileSync(process.argv[2] || 'agent.json','utf8'))
  for (;;) {
    try { await poll(config) } catch (e) { console.error(e.message) }
    await sleep(5000)
  }
}
