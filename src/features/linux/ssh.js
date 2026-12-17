import ssh from 'ssh2'
import { isIP } from 'node:net'
import { createHash } from 'node:crypto'

export function address({host,port=22}) {
  if (!isIP(host) || !Number.isInteger(+port) || +port<1 || +port>65535)
    throw Error('Specify an IP address and SSH port from 1 to 65535')
  return {host,port:+port}
}

export function connect(target, credentials, pin) {
  return new Promise((resolve,reject)=>{
    const client = new ssh.Client()
    const abort = () => {client.destroy(); reject(Error('SSH connection or authentication failed'))}
    client.on('error',abort).once('close',()=>reject(Error('SSH disconnected')))
    client.once('ready',()=>resolve(client))
    try {
      client.connect({...address(target), ...credentials, readyTimeout:15000,
        hostVerifier(key) {
          const fingerprint = 'SHA256:'+createHash('sha256').update(key).digest('base64url')
            .replaceAll('-','+').replaceAll('_','/')
          if (!pin) resolve(fingerprint)
          else if (pin!==fingerprint) reject(Error('Host key changed. Verify the fingerprint independently.'))
          return fingerprint===pin
        }
      })
    } catch { abort() }
  })
}

export function execute(client,command,input='',timeout=120000) {
  return new Promise((resolve,reject)=>{
    const fail = () => {clearTimeout(timer); reject(Error('Remote operation failed. Check host permissions and prerequisites.'))}
    const timer = setTimeout(()=>{client.destroy();fail()},timeout)
    client.exec(command,(err,stream)=>{
      if(err) return fail()
      let out=''
      stream.stderr.resume()
      stream.on('error',fail).on('data',data=>{out=(out+data).slice(-65536)})
        .on('close',code=>{clearTimeout(timer);code===0?resolve(out.trim()):fail()})
      stream.end(input)
    })
  })
}

export const quote = value => "'"+String(value).replaceAll("'","'\\''")+"'"

export async function provision(body,save) {
  const {username,password,privateKey,fingerprint,install}=body
  if(typeof username!=='string'||(password&&typeof password!=='string')||(privateKey&&typeof privateKey!=='string')||!/^[a-z_][a-z0-9_-]{0,31}$/.test(username||'') || !fingerprint ||
    !!password===!!privateKey || /[\r\n]/.test(password||'')) throw Error('Provide one authentication method and a confirmed host key')
  const admin=await connect(body,{username,...(password?{password}:{privateKey})},fingerprint)
  try {
    const os=await execute(admin,'. /etc/os-release && echo "$ID"')
    if (!['ubuntu','debian'].includes(os)) throw Error('Provisioning supports Ubuntu and Debian')
    const pair=ssh.utils.generateKeyPairSync('ed25519')
    const script=[
      'set -eu',
      'if id deploy >/dev/null 2>&1; then test -f /var/lib/deploy-console/managed-user; else useradd --create-home --shell /bin/bash deploy; install -d -m 700 /var/lib/deploy-console; touch /var/lib/deploy-console/managed-user; fi',
      'test "$(id -u deploy)" != 0',
      'test "$(getent passwd deploy | cut -d: -f6)" = /home/deploy',
      'runuser -u deploy -- sh -c '+quote('set -eu; cd /home/deploy; umask 077; mkdir -p .ssh; chmod 700 .ssh; echo '+quote(pair.public)+' >> .ssh/authorized_keys; chmod 600 .ssh/authorized_keys')
    ].join('\n')
    const root = cmd => execute(admin,(username==='root'?'':password?'sudo -S -p "" ':'sudo -n ')+'sh -c '+quote(cmd),
      username!=='root' && password ? password+'\n':'',600000)
    await root(script)
    const deploy=await connect(body,{username:'deploy',privateKey:pair.private},fingerprint)
    try {
      if(await execute(deploy,'id -un')!=='deploy') throw Error('Deploy login failed')
      await save(os,pair.private)
    } finally {deploy.end()}
    if(install) {
      try {
        await root('set -eu; if ! command -v docker >/dev/null; then apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io; fi; systemctl enable --now docker; usermod -aG docker deploy')
      } catch {return {os,warning:'SSH saved. Docker setup failed. Check package manager, Docker group and systemd.'}}
    }
    return {os}
  } finally { admin.end() }
}
