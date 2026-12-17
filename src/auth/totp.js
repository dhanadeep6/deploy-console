import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {encrypt,decrypt} from '../services/crypto.service.js'
import {account,data,secret} from './local-accounts.js'

export function codeAt(key,step){
  const counter=Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const hash=createHmac('sha1',key).update(counter).digest()
  return String((hash.readUInt32BE(hash[19]&15)&0x7fffffff)%1000000).padStart(6,'0')
}
function save(name,row){
  const target=join(data,'user-'+name+'.json')
  const tmp=target+'.'+secret()+'.tmp'
  writeFileSync(tmp,JSON.stringify(row),{mode:0o600,flag:'wx'})
  renameSync(tmp,target)
}
export function consume(name,revision,otp){
  const row=account(name)
  if(!row?.mfa||row.revision!==revision||typeof otp!=='string'||!/^\d{6}$/.test(otp))return false
  const key=Buffer.from(decrypt(row.mfa),'hex')
  const now=Math.floor(Date.now()/30000)
  for(const step of [now,now-1,now+1]){
    if(step>row.lastStep&&timingSafeEqual(Buffer.from(codeAt(key,step)),Buffer.from(otp))){
      save(name,{...row,lastStep:step})
      return true
    }
  }
  return false
}
export function base32(key){
  const bits=[...key].map(n=>n.toString(2).padStart(8,'0')).join('')
  return bits.match(/.{1,5}/g).map(b=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(b.padEnd(5,'0'),2)]).join('')
}
if(import.meta.main){
  const [action,name]=process.argv.slice(2)
  const row=account(name)
  if(!row||!['enable','disable'].includes(action))throw Error('Use node src/auth/totp.js enable|disable USER')
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Use a private interactive terminal')
  const ui=createInterface({input:process.stdin,output:process.stdout})
  try{
    if(action==='enable'){
      if(row.mfa)throw Error('Already enrolled')
      const key=randomBytes(20)
      console.log('Enter this setup key in your authenticator app for '+name+' (time-based):',base32(key))
      const otp=await ui.question('Enter the six-digit code to confirm: ')
      const step=Math.floor(Date.now()/30000)
      if(codeAt(key,step)!==otp)throw Error('Incorrect code. No changes made.')
      save(name,{...row,mfa:encrypt(key.toString('hex')),lastStep:step,revision:secret()})
    }else{
      if(await ui.question('Type the account name to disable MFA and invalidate sessions: ')!==name)throw Error('Cancelled')
      save(name,{...row,mfa:null,lastStep:0,revision:secret()})
    }
    console.log('Updated. Sign in again with a fresh code if enabled.')
  }finally{ui.close()}
}
