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
  return {render}
}
