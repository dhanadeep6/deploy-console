import { join } from 'node:path'
import { data } from '../auth/local-accounts.js'

export async function openStore(env = process.env) {
  const {SQL_SERVER: server, SQL_USER: user, SQL_PASSWORD: password} = env
  const remote = !!(user || password)
  let query, close
  if (remote) {
    if (!server || !user || !password) throw Error('Incomplete SQL Server configuration')
    const sql = (await import('mssql')).default
    const pool = await new sql.ConnectionPool({
      server, user, password, database: env.SQL_APP_DATABASE || 'DeployConsole',
      port: env.SQL_PORT ? Number(env.SQL_PORT) : undefined,
      options: {
        instanceName: env.SQL_PORT ? undefined : env.SQL_INSTANCE || undefined,
        encrypt: true, trustServerCertificate: false
      }
    }).connect()
    close = () => pool.close()
    query = async (text, params = {}) => {
      const req = pool.request()
      for (const [key, value] of Object.entries(params)) req.input(key, value)
      const result = await req.query(text)
      return {rows: result.recordset, changes: result.rowsAffected[0]}
    }
  } else {
    const {DatabaseSync} = await import('node:sqlite')
    const db = new DatabaseSync(join(data, 'console.sqlite'))
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000')
    close = () => db.close()
    query = async (text, params = {}) => {
      const stmt = db.prepare(text)
      return text.startsWith('SELECT') ? {rows: stmt.all(params)} : stmt.run(params)
    }
  }
  const table = remote ? 'dbo.ConsoleJobs' : 'ConsoleJobs'
  await query((remote ? "IF OBJECT_ID('dbo.ConsoleJobs','U') IS NULL CREATE TABLE " : 'CREATE TABLE IF NOT EXISTS ') +
    table + ` (id VARCHAR(36) PRIMARY KEY, target VARCHAR(48) NOT NULL,
    action VARCHAR(48) NOT NULL, actor VARCHAR(48) NOT NULL, status VARCHAR(20) NOT NULL,
    created VARCHAR(24) NOT NULL, updated VARCHAR(24) NOT NULL)`)
  const now = () => new Date().toISOString()
  return {
    close, engine: remote ? 'SQL Server' : 'SQLite',
    async list() {
      return (await query(`SELECT ${remote ? 'TOP 100' : ''} * FROM ${table}
        ORDER BY created DESC ${remote ? '' : 'LIMIT 100'}`)).rows
    },
    async enqueue(target, action, actor) {
      const id = crypto.randomUUID()
      await query(`INSERT INTO ${table} (id,target,action,actor,status,created,updated)
        VALUES (@id,@target,@action,@actor,'queued',@time,@time)`,
        {id, target, action, actor, time: now()})
      return id
    },
    async change(id, target, previous, status) {
      return (await query(`UPDATE ${table} SET status=@status, updated=@time
        WHERE id=@id AND target=@target AND status=@previous`,
        {id, target, previous, status, time: now()})).changes === 1
    },
    async claim(target) {
      const job = (await query(`SELECT ${remote ? 'TOP 1' : ''} id,action FROM ${table}
        WHERE target=@target AND status='queued' ORDER BY created,id ${remote ? '' : 'LIMIT 1'}`, {target})).rows[0]
      return job && await this.change(job.id, target, 'queued', 'running') ? job : null
    }
  }
}
