import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { valid, secret, data } from '../src/auth/local-accounts.js'

const [target, url = 'http://127.0.0.1:8795', recipe] = process.argv.slice(2)
if (!valid(target)) throw Error('Usage: npm run register -- host-name [console-url] [recipes.json]')
const base = new URL(url)
if (base.origin !== url || !(base.protocol === 'https:' ||
    (base.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(base.hostname))))
  throw Error('Use an HTTPS origin or local HTTP origin without a trailing slash')
const file = process.env.TARGETS_FILE || 'targets.json'
const targets = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {}
if (Object.hasOwn(targets,target)) throw Error('Target already registered')
const actions = recipe ? JSON.parse(readFileSync(recipe,'utf8')) :
  { 'check-node': {cwd:'.',steps:[['node','--version']]} }
if (!Object.keys(actions).length || !Object.keys(actions).every(valid)) throw Error('Invalid action names')
const token = secret()
targets[target] = {tokenHash:createHash('sha256').update(token).digest('hex'), actions:Object.keys(actions)}
const output = join(data,'agent-' + target + '.json')
function create(path, value) {
  writeFileSync(path,JSON.stringify(value,null,2),{flag:'wx',mode:0o600})
}
create(output,{target,url,token,actions})
create(file+'.new',targets)
renameSync(file+'.new',file)
console.log('Restart the console. Securely transfer',output,'to the host as agent.json.')
