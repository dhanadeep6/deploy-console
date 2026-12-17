window.infrastructure = ({api,esc,fields,openModal,toast,route,isGA,setHeader}) => {
  const get = path=>api('GET','/api/linux/'+path)
  const post = (path,data)=>api('POST','/api/linux/'+path,data)
  const form = (title,defs,onSubmit,help='',submitLabel='Save') => openModal({
    title,body:help+fields(defs),onSubmit,submitLabel
  })
  const field=(name,label,type='text',value='')=>({name,label,type,value,full:true})
  const show=(title,text)=>openModal({title,body:'<pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(text)+'</pre>',noFooter:true})
  function add(){
    form('Connect a Linux server',[field('host','IP address'),field('port','SSH port','number',22)],async values=>{
      const {fingerprint,id}=await post('inspect',values)
      setTimeout(()=>form('Verify and provision',[
        field('confirmed','I verified this SHA256 fingerprint independently','checkbox',false),
        field('username','Root or sudo user','text','root'),
        field('password','One-time password','password'),
        field('privateKey','Or paste an unencrypted SSH private key','textarea'),
        field('install','Install Docker and grant deploy root-equivalent Docker group access','checkbox',false)
      ],async (v,el)=>{
        if(!v.confirmed) throw Error('Confirm the fingerprint first')
        for(const input of el.querySelectorAll('[name=password],[name=privateKey]')) input.value=''
        const result=await post('enroll',{...v,id,confirmed:fingerprint})
        toast(result.warning||'Deploy key verified',result.warning?'error':'ok')
        route()
      },'<p>Compare with the host console before signing in. This adds a dedicated SSH key to the deploy account.</p><code style="overflow-wrap:anywhere">'+esc(fingerprint)+'</code><p>Ubuntu and Debian. Key-based sudo requires passwordless sudo.</p>','Provision host'),0)
    },'','Inspect fingerprint')
  }
  async function render(view){
    if(!isGA()) throw Error('Global administrator required')
    setHeader('Infrastructure','Linux · SSH','<button class="btn primary" id="sshAdd">+ Linux server</button>')
    document.querySelector('#sshAdd').onclick=add
    const hosts=await get('hosts')
    view.innerHTML='<div class="grid g2">'+hosts.map(h=>`<div class="card"><h3>${esc(h.Host)} · ${h.Port}</h3><span class="tag">${esc(h.Platform)}</span><p class="mono" style="overflow-wrap:anywhere">${esc(h.Fingerprint)}</p><button class="btn" data-status="${esc(h.Id)}">Check health</button></div>`).join('')+'</div>'
    if(!hosts.length) view.innerHTML='<div class="card empty">Add an Ubuntu or Debian server to verify its SSH host key and provision a deployment account.</div>'
    view.querySelectorAll('[data-status]').forEach(b=>b.onclick=async()=>{
      try {show('Server health',(await get('hosts/'+b.dataset.status+'/status')).summary)}
      catch(e){toast(e.message,'error')}
    })
  }
  const select=(name,label,options)=>({name,label,type:'select',options,full:true})
  const hostChoice=hosts=>select('host','Linux host',hosts.map(h=>[h.Id,h.Host]))
  async function inference(view){
    if(!isGA())throw Error('Administrator required')
    setHeader('AI inference','Models and usage','<button class="btn primary" id="launch">+ Host model</button>')
    const [{models,keys},hosts]=await Promise.all([get('models'),get('hosts')])
    const endpoint=location.origin+'/v1/chat/completions'
    view.innerHTML=`<div class="card"><h3>Chat completions API</h3><code>POST ${esc(endpoint)}</code>
      <p>Send a bearer token and JSON containing model, messages and max_tokens. HTTPS is required. Streaming is disabled.</p>
      ${location.protocol!=='https:'?'<div class="warn-box">Configure an HTTPS reverse proxy before sending inference requests.</div>':''}</div>
      <h3>Hosted models</h3><div class="grid g2">${models.map(m=>`<article class="card"><span class="tag">${esc(m.Engine)}</span><h3>${esc(m.ModelName)}</h3>
      <p>${esc(hosts.find(h=>h.Id===m.HostId)?.Host)} · loopback port ${m.Port}</p><button class="btn" data-issue="${m.Id}">Generate API token</button></article>`).join('')||'<div class="card empty">Connect a Docker host under Linux & cloud, then choose Host model.</div>'}</div>
      <h3>API tokens</h3><div class="card tablewrap"><table class="t"><thead><tr><th>Label</th><th>Model</th><th>Calls today (UTC)</th><th>Output limit</th><th>Lifetime tokens</th><th>Expires</th><th></th></tr></thead><tbody>
      ${keys.map(k=>`<tr><td>${esc(k.Label)}</td><td>${esc(models.find(m=>m.Id===k.ModelId)?.ModelName)}</td><td>${k.UsageDay===new Date().toISOString().slice(0,10)?k.Calls:0} / ${k.DailyLimit}</td><td>${k.MaxOutput}</td><td>${k.Tokens}</td><td>${esc(k.Expires.slice(0,10))}</td><td>${k.Revoked?'Revoked':`<button class="btn sm danger" data-revoke="${k.Id}">Revoke</button>`}</td></tr>`).join('')||'<tr><td colspan="7">No tokens issued</td></tr>'}</tbody></table></div>`
    document.querySelector('#launch').onclick=()=>hosts.length?form('Host model',[
      hostChoice(hosts),select('engine','Runtime',[['ollama','Ollama'],['vllm','vLLM · NVIDIA GPU']]),
      field('model','Model identifier','text','llama3.2:1b'),field('port','Unused loopback port','number',11434)
    ],async v=>{await post('models',v);route()},'<p>Downloads a container and model on the host. Check model license, memory, GPU and disk requirements. This may take several minutes.</p>','Install and start'):toast('Add a Linux server first','error')
    view.querySelectorAll('[data-issue]').forEach(b=>b.onclick=()=>form('Generate API token',[
      field('label','Consumer'),field('limit','Requests per UTC day','number',100),
      field('output','Maximum output tokens per call','number',512),field('days','Validity in days','number',30)
    ],async v=>{
      const {token}=await post('keys',{...v,model:b.dataset.issue})
      await route()
      setTimeout(()=>show('Save this token now · shown once',token),0)
    }))
    view.querySelectorAll('[data-revoke]').forEach(b=>b.onclick=async()=>{
      if(confirm('Revoke this token immediately?')){await post('keys/'+b.dataset.revoke+'/revoke',{});route()}
    })
  }
  async function reviewers(view){
    const path='/api/v30/assignments'
    const rows=await api('GET',path)
    setHeader('Reviewers','Local release approval assignments','<button class="btn primary" id="assign">+ Assign reviewer</button>')
    view.innerHTML=`<div class="card"><p>Use Deployment for the default group or Deployment:app-code for a specific application. Application assignments override defaults.</p><table class="t"><thead><tr><th>Scope</th><th>Account ID</th><th>Level</th><th>Email</th><th></th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.appn)}</td><td>${esc(r.userempid)}</td><td>${r.sno}</td><td>${esc(r.email)}</td><td><button class="btn sm" data-remove="${r.id}">Remove</button></td></tr>`).join('')||'<tr><td colspan="5">No reviewers assigned</td></tr>'}</tbody></table></div>`
    document.querySelector('#assign').onclick=()=>form('Assign reviewer',[field('username','Local username'),field('scope','Scope','text','Deployment'),field('level','Approval level','number',1),field('email','Email (optional)'),field('category','Category'),field('type','Type')],async v=>{await api('POST',path,v);route()})
    view.querySelectorAll('[data-remove]').forEach(b=>b.onclick=async()=>{if(confirm('Remove assignment for future requests?')){await api('DELETE',path+'/'+b.dataset.remove);route()}})
  }
  return {render,inference,reviewers}
}
