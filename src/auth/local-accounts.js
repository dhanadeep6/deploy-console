import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

if (existsSync('.env')) process.loadEnvFile()
export const data = process.env.DATA_DIR || 'data'
mkdirSync(data, { recursive: true, mode: 0o700 })
const derive = (password, salt) => promisify(scrypt)(password, salt, 64,
  { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 })
export const valid = s => typeof s === 'string' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(s)
export const secret = () => randomBytes(32).toString('base64url')

export function account(name) {
  if (!valid(name)) return
  try {
    const row=JSON.parse(readFileSync(join(data, 'user-' + name + '.json'), 'utf8'))
    row.revision??=row.salt
    return row
  }
  catch (e) { if (e.code !== 'ENOENT') throw e }
}

export async function authenticate(username, password, otp) {
  const name = username.toLowerCase()
  const row = account(name)
  const key = await derive(password, row?.salt || 'missing-account')
  if (!row || !timingSafeEqual(key, Buffer.from(row.hash, 'hex'))) return null
  if(row.mfa&&!(await import('./totp.js')).consume(name,row.revision,otp))return null
  if(account(name)?.revision!==row.revision)return null
  return { userid: name, name, empid: row.id, role: row.role, revision: row.revision }
}

if (import.meta.main) {
  const [name, role = 'viewer', id = name] = process.argv.slice(2)
  if (!valid(name) || !valid(id) || !['admin', 'viewer'].includes(role))
    throw Error('Usage: npm run account -- username admin|viewer [access-id]')
  const password = secret()
  const salt = secret()
  const hash = (await derive(password, salt)).toString('hex')
  writeFileSync(join(data, 'user-' + name + '.json'), JSON.stringify({ id, role, salt, hash }),
    { flag: 'wx', mode: 0o600 })
  console.log('Save this generated password in a password manager:', password)
}
