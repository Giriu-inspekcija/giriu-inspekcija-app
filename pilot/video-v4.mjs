// GI Video v4. No session tokens, files, manifests or Drive upload URLs in browser storage.
const step=4*1024*1024,hashes=new WeakMap()
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const valid=(ok,code='integrity')=>{if(!ok)throw Error(code)}
export async function checksum(file){
 if(hashes.has(file))return hashes.get(file)
 const hash=globalThis.sha256.create()
 for(let n=0;n<file.size;n+=step)hash.update(new Uint8Array(await file.slice(n,n+step).arrayBuffer()))
 const result=hash.hex()
 hashes.set(file,result)
 return result
}
function encode(bytes){
 if(bytes.toBase64)return bytes.toBase64()
 let raw=''
 for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384))
 return btoa(raw)
}
const fatal=e=>['denied','session','config','invalid','integrity'].includes(e.message)
export async function put(api,id,slot,file,report,signal){
 const meta={id,slot,filename:file.name,bytes:file.size,sha:await checksum(file)}
 let state,errors=0
 for(;;){
  signal.throwIfAborted()
  try{
   state??=await api({op:'asset',...meta},signal)
   valid(Number.isSafeInteger(state.next)&&state.next>=0&&state.next<=file.size)
   report(state.next/file.size)
   if(state.done){valid(state.next===file.size);return meta}
   const offset=state.next
   valid(offset<file.size)
   const bytes=new Uint8Array(await file.slice(offset,offset+step).arrayBuffer())
   state=await api({op:'chunk',...meta,offset,data:encode(bytes)},signal)
   valid(state.next>offset&&state.next<=offset+step)
   errors=0
  }catch(e){
   if(signal.aborted||fatal(e)||++errors>4)throw e
   state=null // query Drive's last committed byte, even after a lost final response
   await delay(700*2**(errors-1))
  }
 }
}
export async function retrieve(api,run,slot,report,signal){
 const a=run.assets.find(a=>a.slot===slot&&a.drive_id)
 valid(a,'incomplete')
 const parts=[]
 for(let offset=0;offset<a.bytes;offset+=step){
  let part
  for(let n=0;;n++){
   signal.throwIfAborted()
   try{
    part=await api({op:'read',id:run.id,slot,offset},signal)
    valid(part?.size===Math.min(step,a.bytes-offset))
    break
   }catch(e){if(signal.aborted||fatal(e)||n>=3)throw e;await delay(600*2**n)}
  }
  parts.push(part)
  report((offset+part.size)/a.bytes)
 }
 const file=new File(parts,a.filename,{type:slot==='recipe'?'application/json':/\.mov$/i.test(a.filename)?'video/quicktime':'video/mp4'})
 valid(await checksum(file)===a.sha)
 return file
}
function elem(tag,text,cls){
 const node=document.createElement(tag)
 if(text)node.textContent=text
 if(cls)node.className=cls
 return node
}
function link(text,url){
 const a=elem('a',text,'v4link')
 a.href=url;a.target='_blank';a.rel='noopener noreferrer'
 return a
}
function button(text,action){
 const el=elem('button',text,'secondary')
 el.type='button';el.onclick=action;return el
}
export function archiveUI(desk,tr,restore){
 const api=desk.archive,$=id=>document.getElementById(id)
 $('length').value='180'
 let reading,playing,working=false,automated=false,page=0,last,approvedRun,failed=false,epoch=0
 const queue=[],stop=new AbortController()
 const say=text=>{$('syncNote').textContent=text}
 const pct=n=>Math.floor(100*n)+'%'
 const error=e=>e.message==='integrity'?tr('Failo patikra nepavyko. Pasirinkite tą patį originalą.','File verification failed. Choose the same original.'):
  ['session','denied'].includes(e.message)?tr('Prisijunkite prie GI iš naujo.','Sign in to GI again.'):
  tr('Ryšys nutrūko. Palikite šį langą atvertą ir tęskite.','Connection lost. Keep this window open and resume.')
 $('v4').hidden=false
 $('heading').textContent='GI Video v4'
 $('intro').textContent=tr('Peržiūra telefone · 720p. Galutinis įrašas iš originalų · 1080p.','Phone preview · 720p. Final video from originals · 1080p.')
 $('stayLocal').textContent=tr('Pasirinkti originalai automatiškai kopijuojami į GI „Drive“. Iki patikros neužverkite šio lango.','Originals are automatically backed up to GI Drive. Keep this window open until verified.')
 $('aiNotice').textContent=tr('Pasirinkus DI montažą, į „OpenAI“ siunčiamos kalbos ištraukos, aprašymas ir 1–3 maži kadrai iš klipo.','AI editing sends speech samples, your brief and 1–3 small frames per clip to OpenAI.')
 $('limit').textContent=tr('Iki 24 klipų. Nutrūkus ryšiui failų siuntimas tęsiamas dalimis. Užvėrę langą vėl pasirinkite tuos pačius originalus.','Up to 24 clips. Transfers resume in chunks. Reselect the same originals after closing this window.')
 $('fullHint').textContent=tr('720p peržiūra ir 1080p MP4 iš originalų','720p preview and 1080p MP4 from originals')
 $('lightHint').textContent=tr('Tik 720p peržiūra · originalai išsaugomi','720p preview only · originals retained')
 $('v4Title').textContent=tr('Įrašai „Drive“','Drive videos')
 $('syncRetry').textContent=tr('Tęsti įkėlimą','Resume upload')
 $('v4Reload').textContent=tr('Atnaujinti','Refresh')
 $('v4More').textContent=tr('Daugiau','More')
 $('v4Stop').textContent=tr('Stabdyti','Stop')
 const view=$('v4Player'),msg=$('v4Note')
 function clear(){
  view.pause();view.removeAttribute('src');view.load();view.hidden=true
  if(playing)URL.revokeObjectURL(playing)
  playing=null
 }
 async function get(run,edit){
  reading?.abort()
  const controller=reading=new AbortController(),signal=controller.signal
  $('v4Stop').hidden=false
  clear()
  msg.textContent=run.title+' · 0%'
  const load=slot=>retrieve(api,run,slot,n=>{if(!signal.aborted)msg.textContent=run.title+' · '+slot+' · '+pct(n)},signal)
  try{
   if(edit){
    const files=[]
    const recipe=run.assets.some(a=>a.slot==='recipe'&&a.drive_id)?await (await load('recipe')).text():null
    if(run.demo)files.push(await load('master'))
    else for(let i=0;i<run.options.count;i++)files.push(await load('source'+i))
    signal.throwIfAborted()
    await restore(files,recipe,run.demo)
    msg.textContent=tr('Atkurta iš patikrintų failų.','Restored from verified files.')
   }else{
    const f=await load('preview')
    signal.throwIfAborted()
    playing=URL.createObjectURL(f)
    view.hidden=false
    const current=playing
    view.onloadedmetadata=()=>{
     if(playing===current)msg.textContent=run.title+' · 720p · ✓ SHA-256'
    }
    view.src=playing
    view.scrollIntoView({block:'center'})
    view.play().catch(()=>{})
   }
  }catch(e){if(!signal.aborted)msg.textContent=error(e)}
  finally{if(controller===reading){reading=null;$('v4Stop').hidden=true}}
 }
 $('v4Stop').onclick=()=>{reading?.abort();msg.textContent=''}
 view.onerror=()=>{if(playing)msg.textContent=tr('Naršyklė neatkuria MP4. Atverkite failą „Drive“.','Unable to play MP4. Open in Drive.')}
 function show(r){
  const card=elem('article'),tools=elem('div',null,'v4tools')
  const has=s=>r.assets.find(a=>a.slot===s&&a.drive_id)
  card.append(elem('b',r.title))
  const note=[r.demo?tr('Bandymas · neskelbiama','Demo · no publishing'):'',Math.round(r.options.duration)+' s',
   r.options.cues?r.options.cues+tr(' subtitrai',' captions'):'',...r.distribution.map(x=>x.channel+' · '+x.status)].filter(Boolean)
  card.append(elem('small',note.join(' · ')))
  if(has('preview'))tools.append(button('▶ 720p',()=>get(r,false)))
  if(has('preview')&&!has('master'))tools.append(link('720p ↗','https://drive.google.com/file/d/'+has('preview').drive_id+'/view'))
  if(has('master'))tools.append(link('1080p ↗','https://drive.google.com/file/d/'+has('master').drive_id+'/view'))
  if(r.demo?has('master'):Array.from({length:r.options.count},(_,i)=>has('source'+i)).every(Boolean)){
   tools.append(button(r.demo?tr('Išbandyti montažą','Try editing'):tr('Atkurti','Restore'),()=>get(r,true)))
  }else if(!r.demo)card.append(elem('small',tr('Nebaigta. Vėl pasirinkite originalus.','Incomplete. Reselect originals.')))
  for(const entry of r.distribution){
   if(entry.status==='approved')tools.append(button(tr('Atšaukti ','Cancel ')+entry.channel,async()=>{
    if(!confirm(tr('Atšaukti šio tinklo publikavimą?','Cancel publication to this network?')))return
    try{
     const answer=await api({op:'cancel',id:r.id,channel:entry.channel},stop.signal)
     msg.textContent=answer.cancelled?tr('Atšaukta. Naujam skelbimui sukurkite kitą versiją.','Cancelled. Make a new version to publish again.'):tr('Jau perduota. Patikrinkite „Metricool“.','Already submitted. Check Metricool.')
     await refresh()
    }catch(e){msg.textContent=error(e)}
   }))
   if(entry.result_url&&/^https:\/\/(?:[a-z0-9-]+\.)*(?:facebook\.com|instagram\.com|youtube\.com|youtu\.be|tiktok\.com|metricool\.com)\//i.test(entry.result_url))tools.append(link(entry.channel+' ↗',entry.result_url))
  }
  if(r.folder)tools.append(link('Drive ↗','https://drive.google.com/drive/folders/'+r.folder))
  card.append(tools);$('v4Cards').append(card)
 }
 async function refresh(more=false){
  const ticket=++epoch
  try{
   const next=more?page+1:0
   const data=await api({op:'list',page:next},stop.signal)
   if(ticket!==epoch)return
   if(!more)$('v4Cards').replaceChildren()
   automated=data.automated===true
   publication()
   page=next
   data.runs.sort((a,b)=>Number(a.demo)-Number(b.demo)|| (a.demo?a.title.localeCompare(b.title):0)).forEach(show)
   $('v4More').hidden=data.runs.length<12
   $('v4Load').textContent=$('v4Cards').childElementCount?'':tr('Įrašų dar nėra.','No videos yet.')
  }catch(e){$('v4Load').textContent=error(e)}
 }
 $('v4Reload').onclick=()=>refresh()
 $('v4More').onclick=()=>refresh(true)
 refresh()
 function publication(){
  $('v4Approve').hidden=!(automated&&approvedRun&&last===approvedRun&&last.done&&last.options.quality==='full'&&!last.demo)
 }
 async function flush(){
  if(working||!queue.length)return
  working=true;failed=false;$('syncRetry').hidden=true
  try{
   while(queue.length){
    const run=queue[0],{title,options,files}=run
    say(tr('Tikrinama','Checking')+' · '+title)
    const keys=[]
    for(const [slot,file] of files)keys.push([slot,file.name,file.size,await checksum(file)])
    const hex=globalThis.sha256(JSON.stringify([desk.scope,keys,options]))
    const id=run.id=hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-8'+hex.slice(17,20)+'-'+hex.slice(20,32)
    let rec
    for(let n=0;;n++){
     try{rec=await api({op:'begin',id,title,options},stop.signal);break}
     catch(e){if(stop.signal.aborted||fatal(e)||n>=3)throw e;await delay(1000*2**n)}
    }
    for(const [slot,file] of files){
     if(rec.assets.some(a=>a.slot===slot&&a.drive_id&&a.sha===hashes.get(file)))continue
     await put(api,id,slot,file,n=>say('Drive · '+file.name+' · '+pct(n)),stop.signal)
    }
    run.done=true
    if(run.master){run.sha=hashes.get(run.master);run.master=null}
    run.files=null
    queue.shift()
    say('✓ Drive · '+title+' · SHA-256')
    publication()
    void refresh()
   }
  }catch(e){failed=true;say(error(e));$('syncRetry').hidden=false}
  finally{working=false}
 }
 $('syncRetry').onclick=flush
 window.addEventListener('online',flush)
 window.addEventListener('pagehide',()=>{stop.abort();reading?.abort();clear();queue.length=0})
 const sourceFiles=rows=>rows.map((r,i)=>['source'+i,r.file])
 $('v4Approve').textContent=tr('Pasirinkti tinklus ir skelbti','Choose networks and publish')
 $('v4Approve').onclick=async()=>{
  const run=last
  if(!automated||!run?.done||approvedRun!==run||run.demo)return
  const posts={}
  for(const key of ['facebook','instagram','tiktok','youtube']){
   const caption=$('post-'+key)?.value.trim()
   if(caption&&confirm(tr('Įtraukti šį tinklą? ','Include this channel? ')+key+'\n\n'+caption))posts[key]=caption
  }
  if(!Object.keys(posts).length){$('v4Queue').textContent=tr('Įrašykite tekstus pasirinktiems tinklams.','Add captions for the selected networks.');return}
  let youtubeTitle,kids
  if(posts.youtube){
   youtubeTitle=prompt(tr('„YouTube Shorts“ pavadinimas (iki 100 ženklų)','YouTube Shorts title (up to 100 characters)'),posts.youtube.split('\n')[0].slice(0,100))?.trim()
   if(!youtubeTitle||youtubeTitle.length>100)return
   const age=prompt(tr('Ar įrašas skirtas vaikams? Įrašykite „taip“ arba „ne“.','Is this video made for children? Type yes or no.'))?.trim().toLowerCase()
   if(!['taip','ne','yes','no'].includes(age))return
   kids=['taip','yes'].includes(age)
  }
  const channels=Object.keys(posts).join(', ')
  if(!confirm(tr('Leisti viešai skelbti per „Metricool“?','Publish publicly via Metricool?')+'\n'+run.title+' · 1080p\n'+channels+'\n'+tr('Eilė tikrinama kas valandą. Patvirtintas failas bus perduotas laikina nuoroda.','The queue is checked hourly. The approved file will be shared using a temporary link.')))return
  $('v4Approve').disabled=true
  try{
   const response=await api({op:'approve',id:run.id,sha:run.sha,confirm:true,publish:true,posts,youtubeTitle,kids},stop.signal)
   if(last!==run||approvedRun!==run)return
   $('v4Queue').textContent=response.approved.length?tr('Laukia skelbimo · ','Queued for publishing · ')+response.approved.join(', '):tr('Ši versija jau pateikta. Patikrinkite būseną archyve.','Already submitted. Check the archive.')
   $('v4List').open=true
   await refresh()
  }catch(e){$('v4Queue').textContent=error(e);$('v4Approve').disabled=false}
 }
 return {
  pending:()=>working||failed,
  sources(rows,day,seconds){
   const files=sourceFiles(rows)
   queue.push({files,title:((day||'GI')+' · '+files[0][1].name).slice(0,150),options:{count:rows.length,cues:0,quality:'sources',duration:seconds}})
   void flush()
  },
  output(rows,recipe,preview,master,srt,duration,demo){
   const base=preview.name.replace(/\.mp4$/i,'')
   const files=[['recipe',new File([JSON.stringify(recipe)],base+'.json',{type:'application/json'})],['preview',preview]]
   if(srt)files.push(['srt',srt])
   if(master)files.push(['master',master])
   files.push(...sourceFiles(rows))
   const title=[recipe.day,recipe.title||recipe.brief.slice(0,55)||recipe.project,'v'+recipe.revision].filter(Boolean).join(' · ')
   last={files,title,master,demo,options:{duration,quality:master?'full':'light',count:rows.length,cues:recipe.captions.length}}
   queue.push(last)
   void flush()
  },
  approve(){approvedRun=last;publication()},
  revoke(){approvedRun=null;$('v4Approve').disabled=false;$('v4Queue').textContent='';publication()},
  reset(){last=null;approvedRun=null;publication()}
 }
}
