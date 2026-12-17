window.infrastructure = ({canPlatform,api,esc,fields,openModal,toast,route,isGA,setHeader}) => {
  const get = path=>api('GET','/api/linux/'+path)
  const post = (path,data)=>api('POST','/api/linux/'+path,data)
  const form = (title,defs,onSubmit,help='',submitLabel='Save') => openModal({
    title,body:help+fields(defs),onSubmit,submitLabel
  })
  const field=(name,label,type='text',value='')=>({name,label,type,value,full:true})
  const show=(title,text)=>openModal({title,body:'<pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(text)+'</pre>',noFooter:true})
  function add(ip=''){
    form('Connect a Linux server',[field('host','IP address','text',ip),field('port','SSH port','number',22)],async values=>{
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

    setHeader('Infrastructure','Linux · SSH','<button class="btn primary" id="sshAdd">+ Linux server</button>')
    document.querySelector('#sshAdd').onclick=()=>add()
    const hosts=await get('hosts')
    view.innerHTML='<div class="grid g2">'+hosts.map(h=>`<div class="card"><h3>${esc(h.Host)} · ${h.Port}</h3><span class="tag">${esc(h.Platform)}</span><p class="mono" style="overflow-wrap:anywhere">${esc(h.Fingerprint)}</p><button class="btn" data-status="${esc(h.Id)}">Check health</button></div>`).join('')+'</div>'
    if(!hosts.length) view.innerHTML='<div class="card empty">Add an Ubuntu or Debian server to verify its SSH host key and provision a deployment account.</div>'
    if(canPlatform('cloud')){
    const inventory=await get('inventory')
    view.insertAdjacentHTML('beforeend',`<div class="card" style="margin-top:18px"><h3>Cloud inventory</h3>
      <p>Read existing VMs using server-side credentials. Importing does not enroll or change a VM.</p>
      <div class="row"><button class="btn" data-provider="aws">Import AWS EC2</button><button class="btn" data-provider="azure">Import Azure VMs</button></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>Name</th><th>Cloud</th><th>Region</th><th>Size</th><th>IP</th><th></th></tr></thead><tbody>
      ${inventory.map(v=>`<tr><td>${esc(v.DisplayName)}</td><td>${esc(v.Provider)}</td><td>${esc(v.Region)}</td><td>${esc(v.MachineType)}</td><td>${esc(v.Address)}</td><td><button class="btn sm" data-enroll="${esc(v.Address)}">Enroll</button></td></tr>`).join('')}</tbody></table></div></div>`)
    view.querySelectorAll('[data-enroll]').forEach(b=>b.onclick=()=>add(b.dataset.enroll))
    view.querySelectorAll('[data-provider]').forEach(b=>b.onclick=async()=>{
      b.disabled=true
      try{const r=await post('import',{provider:b.dataset.provider});toast(r.count+' VMs imported','ok');route()}
      catch(e){toast(e.message,'error');b.disabled=false}
    })
    }
    if(!isGA())document.querySelectorAll('#sshAdd,[data-enroll]').forEach(el=>el.remove())
    if(!canPlatform('monitor'))view.querySelectorAll('[data-status]').forEach(el=>el.remove())
    view.querySelectorAll('[data-status]').forEach(b=>b.onclick=async()=>{
      try {show('Server health',(await get('hosts/'+b.dataset.status+'/status')).summary)}
      catch(e){toast(e.message,'error')}
    })
  }
  const select=(name,label,options)=>({name,label,type:'select',options,full:true})
  const hostChoice=hosts=>select('host','Linux host',hosts.map(h=>[h.Id,h.Host]))
  async function inference(view){

    setHeader('AI inference','Models and usage','<button class="btn primary" id="launch">+ Host model</button>')
    const [{models,keys},hosts]=await Promise.all([get('models'),get('hosts')])
    const endpoint=location.origin+'/v1/chat/completions'
    view.innerHTML=`<section id="studio"></section><div class="card"><h3>Chat completions API</h3><code>POST ${esc(endpoint)}</code>
      <p>Send a bearer token and JSON containing model, messages and max_tokens. HTTPS is required. Streaming is supported with stream: true.</p>
      ${location.protocol!=='https:'?'<div class="warn-box">Configure an HTTPS reverse proxy before sending inference requests.</div>':''}</div>
      <h3>Hosted models</h3><div class="grid g2">${models.map(m=>`<article class="card"><span class="tag">${esc(m.Engine)}</span><h3>${esc(m.ModelName)}</h3>
      <p>${esc(hosts.find(h=>h.Id===m.HostId)?.Host)} · loopback port ${m.Port}</p><button class="btn" data-issue="${m.Id}">Generate API token</button>
      ${['status','start','stop'].map(action=>`<button class="btn" data-runtime="${m.Id}" data-act="${action}">${action==='status'?'Status & GPU':action==='start'?'Start':'Stop'}</button>`).join(' ')}
      <pre class="runtime-summary"></pre></article>`).join('')||'<div class="card empty">Connect a Docker host under Linux & cloud, then choose Host model.</div>'}</div>
      <h3>API tokens</h3><div class="card tablewrap"><table class="t"><thead><tr><th>Label</th><th>Model</th><th>Calls today (UTC)</th><th>Calls/min</th><th>Output this month</th><th>Output limit</th><th>Lifetime tokens</th><th>Expires</th><th></th></tr></thead><tbody>
      ${keys.map(k=>`<tr><td>${esc(k.Label)}</td><td>${esc(models.find(m=>m.Id===k.ModelId)?.ModelName)}</td><td>${k.UsageDay===new Date().toISOString().slice(0,10)?k.Calls:0} / ${k.DailyLimit}</td><td>${k.Rpm||'—'}</td><td>${k.MonthKey===new Date().toISOString().slice(0,7)?k.OutputUsed:0} / ${k.MonthlyCap||'∞'}</td><td>${k.MaxOutput}</td><td>${k.Tokens}</td><td>${esc(k.Expires.slice(0,10))}</td><td>${k.Revoked?'Revoked':`<button class="btn sm danger" data-revoke="${k.Id}">Revoke</button>`}</td></tr>`).join('')||'<tr><td colspan="9">No tokens issued</td></tr>'}</tbody></table></div>`
    studio(view.querySelector('#studio'),models,keys,endpoint)
    view.querySelectorAll('[data-runtime]').forEach(b=>b.onclick=async()=>{
      if(b.dataset.act==='stop'&&!confirm('Stop this model? Active requests may fail.'))return
      b.disabled=true
      try{
        const {summary}=await post('models/'+b.dataset.runtime+'/'+b.dataset.act,{})
        b.parentElement.querySelector('pre').textContent='Container status · GPU name, load, VRAM used / total, temperature\n'+summary
      }catch(e){toast(e.message,'error')}finally{b.disabled=false}
    })
    document.querySelector('#launch').onclick=()=>hosts.length?form('Host model',[
      hostChoice(hosts),select('engine','Runtime',[['ollama','Ollama'],['vllm','vLLM · NVIDIA GPU']]),
      field('model','Model identifier','text','llama3.2:1b'),field('port','Unused loopback port','number',11434)
    ],async v=>{await post('models',v);route()},'<p>Downloads a container and model on the host. Check model license, memory, GPU and disk requirements. This may take several minutes.</p>','Install and start'):toast('Add a Linux server first','error')
    view.querySelectorAll('[data-issue]').forEach(b=>b.onclick=()=>form('Generate API token',[
      field('label','Consumer'),field('limit','Requests per UTC day','number',100),
      field('rpm','Requests per UTC minute','number',20),field('monthly','Monthly output token budget','number',100000),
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
  async function containers(view){
    setHeader('Containers','Docker · Git · HTTPS','<button class="btn primary" id="containerAdd">+ Application</button>')
    const [hosts,apps]=await Promise.all([get('hosts'),get('containers')])
    view.innerHTML=`<div class="grid g2">${apps.map(a=>`<article class="card"><h3>${esc(a.AppName)}</h3><p>${esc(a.Domain)} · ${esc(a.CurrentSlot||'No slot')} · ${esc(a.LastStatus)}</p>
      <div class="row">${['deploy','rollback','logs'].map(op=>`<button class="btn" data-app="${a.Id}" data-op="${op}">${op}</button>`).join('')}</div></article>`).join('')||'<div class="card">Add a container application to deploy from Git or an image.</div>'}</div>`
    view.insertAdjacentHTML('beforeend','<div class="card"><h3>Deployment queue</h3><div id="queue"></div></div>')
    const panel=view.querySelector('#queue')
    async function refresh(){
      if(!panel.isConnected)return
      try{
        const jobs=await get('containers/queue')
        panel.innerHTML=jobs.map(j=>`<p>${esc(new Date(j.Submitted).toLocaleString())} · ${esc(j.AppName)} · ${esc(j.Operation)} <span class="tag">${esc(j.JobState)}</span></p>`).join('')||'No jobs yet'
        if(jobs.some(j=>['Running','Queued'].includes(j.JobState)))setTimeout(refresh,3000)
      }catch{panel.textContent='Queue unavailable'}
    }
    refresh()
    document.querySelector('#containerAdd').onclick=()=>hosts.length?form('Container application',[
      hostChoice(hosts),field('name','Name (Rust binary name for Rust builds)'),field('domain','Public DNS domain'),field('source','Docker image or Git HTTPS URL'),field('gitToken','Private GitHub repository · read-only token (optional)','password'),field('branch','Git branch','text','main'),field('rust','Generate cached Rust Dockerfile','checkbox',false),field('port','Container port','number',8080),field('health','HTTP health check','text','/health'),field('env','Environment · NAME=value per line','textarea')
    ],async v=>{
      const result=await post('containers',v)
      await route()
      if(result.hook)setTimeout(()=>show('GitHub push webhook · save secret once',location.origin+'/hooks/github/'+result.id+'\nSecret: '+result.hook),0)
    },'<p>Use a dedicated Docker host. Deploy provisions Caddy on ports 80 and 443. Point DNS to this host first. These actions bypass Windows release approvals.</p>'):toast('Add a Linux host first','error')
    view.querySelectorAll('[data-app]').forEach(b=>b.onclick=async()=>{
      const {app,op}=b.dataset
      const path='containers/'+app+'/'+op
      try{
        if(op==='logs'){
          const panel=openModal({title:'Live logs · last 100 lines',body:'<pre style="white-space:pre-wrap"></pre>',noFooter:true})
          const update=async()=>{
            if(!panel.el.isConnected)return
            try {panel.el.querySelector('pre').textContent=(await get(path)).logs;setTimeout(update,4000)}
            catch(e){panel.el.querySelector('pre').textContent=e.message}
          }
          return update()
        }
        if(confirm('Run '+op+' on this Docker host?')){b.disabled=true;await post(path,{});route()}
      }catch(e){toast(e.message,'error');b.disabled=false}
    })
  }
  async function users(view){
    setHeader('Users & roles','Infrastructure permissions')
    const {permissions,users}=await get('users')
    view.innerHTML=`<div class="card"><h3>Local accounts</h3><p>Grant access to host health, Docker deployments, model administration or cloud import. Changes apply to the next request. Global admins already have all permissions.</p>
    <div class="tablewrap"><table class="t"><thead><tr><th>Username</th><th>Access ID</th><th>Base role</th>${permissions.map(p=>'<th>'+esc(p)+'</th>').join('')}</tr></thead>
    <tbody>${users.map(u=>`<tr><td>${esc(u.username)}</td><td>${esc(u.id)}</td><td>${esc(u.role)}</td>${permissions.map(p=>`<td><input type="checkbox" aria-label="${esc(u.username)} ${p}" data-user="${esc(u.username)}" data-perm="${p}" ${u.role==='admin'?'checked disabled':u.grants.includes(p)?'checked':''}></td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p>Create accounts on the host with <code>npm run account -- username viewer</code>. Remove grants before deleting an account.</p></div>`
    const [{members,rules},hosts]=await Promise.all([get('teams'),get('hosts')])
    const entries=[...members.map(m=>({team:m.Team,username:m.Username})),...rules.map(r=>({team:r.Team,host:r.HostId,permission:r.PermissionName}))]
    view.insertAdjacentHTML('beforeend',`<div class="card"><h3>Server teams</h3><p>Direct grants above apply across every server. Team grants add access to selected servers.</p>
      <button class="btn" id="member">Add member</button> <button class="btn" id="rule">Grant server access</button>
      ${entries.map((r,i)=>`<p><b>${esc(r.team)}</b> · ${esc(r.username||r.permission+' on '+hosts.find(h=>h.Id===r.host)?.Host)} <button class="btn sm" data-drop="${i}">Remove</button></p>`).join('')}</div>`)
    const change=async data=>{await post('teams',data);route()}
    const team=field('team','Team name · lowercase letters, numbers, - or _')
    view.querySelector('#member').onclick=()=>form('Add team member',[team,select('username','Member',users.map(u=>[u.username,u.username]))],v=>change({...v,grant:true}))
    view.querySelector('#rule').onclick=()=>hosts.length?form('Grant server access',[team,hostChoice(hosts),select('permission','Permission',['monitor','containers','inference'].map(p=>[p,p]))],v=>change({...v,grant:true})):toast('Enroll a host first','error')
    view.querySelectorAll('[data-drop]').forEach(b=>b.onclick=async()=>{
      try{if(confirm('Remove team entry?'))await change({...entries[b.dataset.drop],grant:false})}catch(e){toast(e.message,'error')}
    })
    view.querySelectorAll('[data-user]').forEach(el=>el.onchange=async()=>{
      const {user:username,perm:permission}=el.dataset
      if(!confirm('Change '+permission+' permission for '+username+'?')){el.checked=!el.checked;return}
      try{await post('users',{username,permission,grant:el.checked});toast('Saved','ok')}
      catch(e){el.checked=!el.checked;toast(e.message,'error')}
    })
  }
  return {render,inference,reviewers,containers,users}
}
