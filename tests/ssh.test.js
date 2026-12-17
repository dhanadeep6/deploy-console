import test from 'node:test'
import assert from 'node:assert/strict'
import ssh from 'ssh2'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {connect,provision} from '../src/features/linux/ssh.js'
test('SSH probe and mismatched pin send no credentials, verified bootstrap saves deploy key', async t=>{
  const key=ssh.utils.generateKeyPairSync('ed25519')
  const users=[]
  const server=new ssh.Server({hostKeys:[key.private]},client=>{
    client.on('tcpip',(accept,deny,info)=>{
      assert.equal(info.destIP,'127.0.0.1')
      assert.equal(info.destPort,11434)
      const channel=accept()
      let request=''
      channel.on('data',chunk=>{
        request+=chunk
        if(!request.includes('test-message'))return
        assert.match(request,/POST \/v1\/chat\/completions/)
        const body=JSON.stringify({model:'demo'})
        channel.end('HTTP/1.1 200 OK\r\nContent-Length: '+body.length+'\r\nConnection: close\r\n\r\n'+body)
      })
    })
    client.on('error',()=>{}).on('authentication',auth=>{
      if(auth.method==='none')return auth.reject()
      users.push(auth.username)
      auth.accept()
    }).on('ready',()=>client.on('session',accept=>accept().on('exec',(ok,deny,info)=>{
      const stream=ok()
      stream.resume()
      stream.write(info.command.startsWith('. /etc')?'ubuntu':info.command==='id -un'?'deploy':'')
      stream.exit(0);stream.end()
    })))
  })
  await new Promise(done=>server.listen(0,'127.0.0.1',done))
  t.after(()=>server.close())
  const host={host:'127.0.0.1',port:server.address().port}
  const fingerprint=await connect(host,{username:'probe'})
  assert.match(fingerprint,/^SHA256:/)
  await assert.rejects(connect(host,{username:'root',password:'test'},'wrong'),/changed/)
  assert.deepEqual(users,[])
  let stored
  await provision({...host,username:'root',password:'test',fingerprint},async(os,value)=>{stored=value})
  assert.match(stored,/PRIVATE KEY/)
  assert.ok(users.includes('deploy'))
  process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'ssh-inference-'))
  t.after(()=>rmSync(process.env.DATA_DIR,{recursive:true,force:true}))
  const {sendThroughTunnel}=await import('../src/features/linux/inference.js')
  const client=await connect(host,{username:'deploy',privateKey:stored},fingerprint)
  try {
    assert.deepEqual(await sendThroughTunnel(client,11434,{messages:['test-message']}),{model:'demo'})
  } finally {client.end()}
})
