import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {DatabaseSync,backup} from 'node:sqlite'
import {data} from '../src/auth/local-accounts.js'

const names=['inventory.sqlite','console.sqlite']
const header=Buffer.from('DCBK01')
function key() {
  const secret=process.env.BACKUP_KEY
  if(!/^[a-f0-9]{64}$/i.test(secret||''))throw Error('Set BACKUP_KEY to 32 random bytes encoded in hex')
  return Buffer.from(secret,'hex')
}

export async function save(source,destination) {
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),iv)
  const tmp=mkdtempSync(join(source,'.snapshot-'))
  try {
    const files={}
    for(const name of names){
      const from=join(source,name)
      if(!existsSync(from))continue
      const db=new DatabaseSync(from,{readOnly:true})
      try {await backup(db,join(tmp,name))} finally {db.close()}
      files[name]=readFileSync(join(tmp,name)).toString('base64')
    }
    if(!files[names[0]])throw Error('Missing inventory database')
    const bytes=Buffer.concat([cipher.update(JSON.stringify(files)),cipher.final()])
    writeFileSync(destination,Buffer.concat([header,iv,cipher.getAuthTag(),bytes]),{mode:0o600,flag:'wx'})
  } finally {rmSync(tmp,{recursive:true,force:true})}
}
export function restore(file,destination){
  const buf=readFileSync(file)
  if(!buf.subarray(0,6).equals(header))throw Error('Invalid snapshot')
  const decipher=createDecipheriv('aes-256-gcm',key(),buf.subarray(6,18))
  decipher.setAuthTag(buf.subarray(18,34))
  const files=JSON.parse(Buffer.concat([decipher.update(buf.subarray(34)),decipher.final()]).toString())
  mkdirSync(destination,{mode:0o700})
  for(const name of names)if(files[name]){
    const path=join(destination,name)
    writeFileSync(path,Buffer.from(files[name],'base64'),{flag:'wx',mode:0o600})
    const db=new DatabaseSync(path,{readOnly:true})
    try {
      if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Integrity check failed')
    } finally {db.close()}
  }
}
export async function verifiedSnapshot(source,folder){
  if(process.env.SQL_USER||process.env.SQL_PASSWORD)throw Error('Use native SQL Server backups')
  mkdirSync(folder,{recursive:true,mode:0o700})
  const stamp=new Date().toISOString().replace(/[:.]/g,'-')
  const snapshot=join(folder,'console-'+stamp+'.dcbak')
  await save(source,snapshot)
  const scratch=mkdtempSync(join(folder,'.restore-check-'))
  try{restore(snapshot,join(scratch,'recovered'))}
  finally{rmSync(scratch,{recursive:true,force:true})}
  return snapshot
}
if(import.meta.main){
  const [cmd,path,target]=process.argv.slice(2)
  if(cmd==='schedule'&&path){
    const hours=Number(target||24)
    if(!Number.isInteger(hours)||hours<1||hours>168)throw Error('Choose an interval of 1 to 168 hours')
    async function tick(){
      console.log('Verified snapshot',await verifiedSnapshot(data,resolve(path)))
      setTimeout(()=>tick().catch(()=>{console.error('Scheduled backup failed');process.exitCode=1}),hours*3600000)
    }
    await tick()
  }else if(cmd==='save'&&path){
    if(process.env.SQL_USER||process.env.SQL_PASSWORD)throw Error('Use native SQL Server backups')
    await save(data,resolve(path))
  }else if(cmd==='verify'&&path)console.log('Verified snapshot',await verifiedSnapshot(data,resolve(path)))
  else if(cmd==='restore'&&path&&target)restore(resolve(path),resolve(target))
  else throw Error('npm run backup -- save FILE, restore FILE NEW_DIRECTORY, verify DIRECTORY or schedule DIRECTORY HOURS')
  console.log('Snapshot operation completed')
}
