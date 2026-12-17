import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {readStream} from '../src/features/linux/inference.js'

test('stream splits and usage accounting, no success on early EOF',async()=>{
  const events=[]
  const result=await readStream(Readable.from(['data: {"cho','ices":[]}\r\n\ndata: {"usage":{"completion_tokens":12}}\n\ndata: [DONE]\n\n']),e=>events.push(e))
  assert.equal(events.length,2)
  assert.equal(result.usage.completion_tokens,12)
  await assert.rejects(readStream(Readable.from(['data: {}\n']),()=>{}),/Incomplete/)
})


test('runtime operations are limited to the selected managed container',async()=>{
  const {runtimeCommand}=await import('../src/features/linux/inference.js')
  const id=crypto.randomUUID()
  assert.match(runtimeCommand(id,'start'),/docker start dc-ai-/)
  assert.match(runtimeCommand(id,'status'),/nvidia-smi/)
  assert.throws(()=>runtimeCommand('x;exit','stop'))
  assert.throws(()=>runtimeCommand(id,'remove'))
})
