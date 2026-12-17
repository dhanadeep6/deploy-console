import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
test('backup is encrypted, authenticates before restore and never overwrites',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dc-backup-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  process.env.DATA_DIR=dir
  const {save,restore}=await import('../cli/backup.js')
  const db=new DatabaseSync(join(dir,'inventory.sqlite'))
  db.exec("CREATE TABLE example(msg TEXT);INSERT INTO example VALUES('test-secret')")
  db.close()
  const file=join(dir,'snapshot.enc'),target=join(dir,'copy')
  const key=randomBytes(32).toString('hex')
  process.env.BACKUP_KEY=key
  await save(dir,file)
  assert.ok(!readFileSync(file).includes('test-secret'))
  process.env.BACKUP_KEY=randomBytes(32).toString('hex')
  assert.throws(()=>restore(file,target))
  process.env.BACKUP_KEY=key
  restore(file,target)
  assert.throws(()=>restore(file,target))
  const copy=new DatabaseSync(join(target,'inventory.sqlite'))
  assert.equal(copy.prepare('SELECT msg FROM example').get().msg,'test-secret')
  copy.close()
  const {verifiedSnapshot}=await import('../cli/backup.js')
  const snapshot=await verifiedSnapshot(dir,join(dir,'vault'))
  assert.ok(!readFileSync(snapshot).includes('test-secret'))
  restore(snapshot,join(dir,'drill'))
})
