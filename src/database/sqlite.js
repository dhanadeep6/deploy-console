import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { data } from '../auth/local-accounts.js'

// Only application-owned SQL templates reach this layer. Values stay bound.
function translate(text) {
  if (/^MERGE dbo.tbl_Setting/i.test(text)) return `INSERT INTO tbl_Setting
    (SettingKey,SettingValue,UpdatedBy,UpdatedAt) VALUES (@k,@v,@by,CURRENT_TIMESTAMP)
    ON CONFLICT(SettingKey) DO UPDATE SET SettingValue=@v,UpdatedBy=@by,UpdatedAt=CURRENT_TIMESTAMP`
  if (/^MERGE dbo.tbl_ServerStatus/i.test(text)) return `INSERT INTO tbl_ServerStatus
    (ServerId,CollectedAt,Reachable,ErrorMessage,StatusJson) VALUES (@s,CURRENT_TIMESTAMP,@r,@e,@j)
    ON CONFLICT(ServerId) DO UPDATE SET CollectedAt=CURRENT_TIMESTAMP,Reachable=@r,
    ErrorMessage=@e,StatusJson=coalesce(@j,StatusJson)`
  if (text.startsWith('DELETE l FROM dbo.tbl_JobLog')) return "DELETE FROM tbl_JobLog WHERE JobId IN (SELECT JobId FROM tbl_Job WHERE RequestedAt < datetime('now', -@d || ' days'))"
  const top = text.match(/^SELECT TOP \(?(\d+)\)? /i)
  const output = text.match(/OUTPUT INSERTED\.(\w+)/i)
  return text.replace(/\bdbo\./gi,'').replace(/\bN'/g,"'")
    .replace(/\bSELECT TOP \(?\d+\)? /gi,'SELECT ')
    .replace(/OUTPUT INSERTED\.\w+/i,'')
    .replace(/OFFSET (\S+) ROWS FETCH NEXT (\S+) ROWS ONLY/i,'LIMIT $2 OFFSET $1')
    .replace(/SYSDATETIME\(\)|GETDATE\(\)/gi,'CURRENT_TIMESTAMP')
    .replace(/DATEADD\((DAY|HOUR),\s*([^,]+),\s*([^)]+)\)/gi,"datetime($3, $2 || ' $1')")
    .replace(/DATEDIFF\(MINUTE,\s*([^,]+),\s*([^)]+)\)/gi,'((unixepoch($2)-unixepoch($1))/60)')
    .replace(/STRING_SPLIT\((@\w+),\s*','\)/gi,'json_each(csv_json($1))')
    .replace(/TRY_CAST\(/gi,'CAST(').replace(/\bISNULL\(/gi,'ifnull(')
    .replace(/\bLEFT\(/gi,'left_text(')
    .replace(/'\s*\+\s*(@\w+|\w+)/g,"' || $1").replace(/(@\w+)\s*\+\s*'/g,"$1 || '")
    + (top ? ' LIMIT '+top[1] : '') + (output ? ' RETURNING '+output[1] : '')
}

export function openInventory() {
  const db = new DatabaseSync(join(data,'inventory.sqlite'))
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tbl_DefaultUsers'").get() &&
      !db.prepare("SELECT 1 FROM sqlite_master WHERE name='ApprovalAssignments'").get())
    db.exec('ALTER TABLE tbl_DefaultUsers RENAME TO ApprovalAssignments')
  db.exec(readFileSync(new URL('../../database/sqlite/schema.sql',import.meta.url),'utf8'))
  const columns = db.prepare("PRAGMA table_info(ModelKeys)").all().map(row=>row.name)
  for (const [name,type] of Object.entries({'Rpm': 'INT NOT NULL DEFAULT 0', 'MinuteKey': "VARCHAR(16) NOT NULL DEFAULT ''", 'MinuteCalls': 'INT NOT NULL DEFAULT 0', 'MonthlyCap': 'INT NOT NULL DEFAULT 0', 'MonthKey': "VARCHAR(7) NOT NULL DEFAULT ''", 'OutputUsed': 'BIGINT NOT NULL DEFAULT 0'})) {
    if (!columns.includes(name)) db.exec('ALTER TABLE ModelKeys ADD COLUMN '+name+' '+type)
  }
  db.function('csv_json', value => JSON.stringify(String(value ?? '').split(',')))
  db.function('left_text', (s,n) => s?.slice(0,n) ?? null)
  db.function('OBJECT_ID', (name,type) => db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(name)?.[1] ?? null)
  db.function('COL_LENGTH', (name,col) => db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(name,col)?.[1] ?? null)

  async function run(text, params={}) {
    const bound = {}
    for (const [key,raw] of Object.entries(params)) {
      const v = Array.isArray(raw) ? raw[1] : raw
      bound[key] = typeof v === 'boolean' ? Number(v) : v instanceof Date ? v.toISOString().replace('T',' ').slice(0,19) : v ?? null
    }
    const rowsAffected = []
    let recordset = []
    for (const part of text.split(';').map(x=>x.trim()).filter(Boolean)) {
      const query = translate(part)
      try {
        const stmt = db.prepare(query)
        stmt.setAllowUnknownNamedParameters(true)
        if (stmt.columns().length) {
          recordset = stmt.all(bound)
          for (const row of recordset) {
            for (const [key,value] of Object.entries(row)) {
              if (/(At|Time|Until)$/.test(key) && typeof value==='string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value))
                row[key] = value.replace(' ','T')+'Z'
            }
          }
          rowsAffected.push(recordset.length)
        } else rowsAffected.push(stmt.run(bound).changes)
      } catch (e) {
        if (e.errcode === 2067 || e.errcode === 1555) e.number = 2627
        if (e.errcode === 787) e.status = 409
        if (process.env.SQL_DEBUG) console.error(query)
        throw e
      }
    }
    return {recordset, rowsAffected}
  }
  // Serialize readers and writers around asynchronous transaction callbacks.
  let tail = Promise.resolve()
  function schedule(fn) {
    const result = tail.then(fn)
    tail = result.catch(()=>{})
    return result
  }
  return {
    close: () => db.close(),
    query: (text,params) => schedule(()=>run(text,params)),
    tx: fn => schedule(async () => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn(run)
        db.exec('COMMIT')
        return result
      } catch (e) { db.exec('ROLLBACK'); throw e }
    })
  }
}
