function studio(root,models,keys,endpoint){
  const live=location.protocol==='https:'&&models.length>0
  const date=new Date().toISOString()
  const sum=fn=>keys.reduce((s,k)=>s+Number(fn(k)),0).toLocaleString()
  root.innerHTML=`<div class="studio">
    <div class="studio-heading"><div><small>INFERENCE LAB</small><h2>Model comparison</h2></div>
    <button type="button" class="btn" id="example">Load sample comparison</button></div>
    <div class="studio-counts">
      <span><b>${models.length}</b> Hosted models</span>
      <span><b>${sum(k=>k.UsageDay===date.slice(0,10)?k.Calls:0)}</b> Calls today</span>
      <span><b>${sum(k=>k.MonthKey===date.slice(0,7)?k.OutputUsed:0)}</b> Output budget used this month</span>
      <span><b>${sum(k=>k.Tokens)}</b> Lifetime tokens</span>
    </div>
    <div class="studio-lanes">${['A','B'].map(label=>`<section>
      <label>Model ${label}${label==='B'?' · optional':''}<select aria-label="Model ${label}"></select></label>
      <input type="password" autocomplete="off" aria-label="API token ${label}" placeholder="Model API token" />
      <div class="answer">Waiting for a prompt</div><small role="status"></small>
    </section>`).join('')}</div>
    <textarea rows="2" maxlength="12000" placeholder="Enter one prompt to compare both models…" aria-label="Shared prompt"></textarea>
    <div class="studio-heading"><label>Output limit <input type="number" min="1" max="32768" value="256"></label>
      <div><button type="button" class="btn" id="clear-lab">Clear</button> <button type="button" class="btn primary" id="run-lab">Run prompt</button></div></div>
    <p role="status">${live?'Each selected model uses its own token allowance. Tokens clear after each run.':'Connect a model and enable HTTPS for live comparisons. Try the sample without credentials.'}</p>
  </div>`
  const lanes=[...root.querySelectorAll('section')]
  const prompt=root.querySelector('textarea'),limit=root.querySelector('[type=number]')
  const run=root.querySelector('#run-lab'),sample=root.querySelector('#example')
  const status=root.querySelector('p'),initial=status.textContent
  let session
  lanes.forEach((lane,i)=>{
    const select=lane.querySelector('select')
    select.add(new Option(i?'Off':'Choose a model',''))
    models.forEach(m=>select.add(new Option(m.ModelName+' · '+m.Engine+' · '+m.Port,m.ModelName)))
    select.disabled=lane.querySelector('input').disabled=!live
  })
  run.disabled=!live
  function clear(){
    session?.abort()
    session=null
    run.textContent='Run prompt'
    status.textContent=initial
    prompt.value=''
    for(const lane of lanes){
      lane.querySelector('input').value=''
      lane.querySelector('.answer').textContent='Waiting for a prompt'
      lane.querySelector('small').textContent=''
    }
  }
  root.querySelector('#clear-lab').addEventListener('click',clear)
  sample.addEventListener('click',()=>{
    clear()
    status.textContent='Illustrative responses and metrics · no model called'
    prompt.value='Explain a blue-green deployment in one sentence.'
    lanes.forEach((lane,i)=>{
      lane.querySelector('.answer').textContent=i?'Run the new release alongside the old one, switch traffic after health checks, and keep the old release ready for rollback.':'Blue-green deployments switch traffic between two environments to release updates with minimal downtime.'
      lane.querySelector('small').textContent=i?'Sample B · 380 ms to first text · 29 output tokens':'Sample A · 210 ms to first text · 18 output tokens'
    })
  })
  async function generate(lane,controller){
    const input=lane.querySelector('input'),meta=lane.querySelector('small'),answer=lane.querySelector('.answer')
    const model=lane.querySelector('select').value,token=input.value.trim()
    input.value=''
    answer.textContent=''
    meta.textContent=''
    if(!model)return
    const start=performance.now(),elapsed=()=>Math.round(performance.now()-start)
    let first,usage,done=false
    try{
      meta.textContent='Connecting…'
      const response=await fetch(endpoint,{method:'POST',credentials:'omit',redirect:'error',signal:controller.signal,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({model,messages:[{role:'user',content:prompt.value}],stream:true,max_tokens:limit.valueAsNumber})})
      if(!response.ok)throw Error((await response.json()).error?.message||'Check model and token')
      let pending=''
      for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
        if(controller.signal.aborted)return
        const lines=(pending+chunk).split('\n')
        pending=lines.pop()
        for(const line of lines){
          if(!line.startsWith('data:'))continue
          const value=line.slice(5).trim()
          if(value==='[DONE]'){done=true;break}
          const event=JSON.parse(value)
          if(event.error)throw Error('Stream interrupted')
          if(event.usage)usage=event.usage
          const part=event.choices?.[0]?.delta?.content
          if(part){
            first??=elapsed()
            meta.textContent=first+' ms to first text · streaming'
            answer.append(document.createTextNode(part))
          }
        }
      }
      if(!done)throw Error('Stream interrupted')
      meta.textContent=(first??'—')+' ms to first text · '+elapsed()+' ms total · '+(usage?.completion_tokens??'—')+' output tokens'
    }catch(e){if(!controller.signal.aborted)meta.textContent=e.message}
  }
  run.addEventListener('click',async()=>{
    if(session){session.abort();session=null;run.textContent='Run prompt';status.textContent='Stopped · reserved tokens may still count';return}
    if(!prompt.value.trim()||!limit.value||!limit.reportValidity()||!lanes[0].querySelector('select').value||
      lanes.some(l=>l.querySelector('select').value&&!l.querySelector('input').value.trim())){
      status.textContent='Choose model A, enter a token for each selected model and add a prompt.'
      return
    }
    const controller=session=new AbortController()
    status.textContent='Running · each response is metered separately'
    run.textContent='Stop'
    await Promise.all(lanes.map(l=>generate(l,controller)))
    if(session===controller){session=null;run.textContent='Run prompt';status.textContent='Finished · refresh for updated quotas'}
  })
}
