import {planFromLink,readPlan,bindOriginals,fps,check} from './video-plan.mjs';
import {localDay,batchInfo,draft,proxyPlan,estimate} from './video-project.mjs';
const $=id=>document.getElementById(id);
let en=false;
try { en=localStorage.getItem('gi-language-v1')==='en'; } catch {}
const tr=(lt,english)=>en?english:lt;
if(en){
  document.documentElement.lang='en';
  document.title='Videos · GI';
  $('topic').placeholder='E.g. stream inspection. Keep natural sound.';
  const labels={heading:'Videos',back:'← GI team',intro:'Edit on this device. Files stay here until you share them.',
    ready:'Edit loaded',fileLabel:'＋ Select original videos',topicLabel:'What is this about?',record:'● Record a voice note',
    discard:'Remove note',note:'Text and voice notes are saved only with Editing copies. AI is not connected yet.',
    dateLabel:'Recording date',shotsLabel:'Order and start times in seconds',quality:'What would you like to prepare?',
    full:'High quality',fullHint:'1080p · from originals',light:'Weak signal',lightHint:'720p · smaller movie from originals',
    proxy:'Editing copies',proxyHint:'540p · full clips and notes in one ZIP',durationLabel:'Length',titleLabel:'On-screen title (optional)',
    method:'Simple cut from the start of each clip. Time is split evenly. Natural sound is preserved.',
    hint:'Centre crop to 9∶16. MOV or MP4, SDR. Keep this window open during export.',stop:'Stop',
    watch:'Check framing and sound',revise:'Revise',approve:'Approve',confirmHint:'Approval is local to this tab. Nothing is published automatically.',
    reviewLabel:'What should change?',edit:'Edit timeline',copy:'Copy note with timestamp',share:'Share',
    limit:'Beta · up to 24 clips. Closing this page discards the project. Drive and Metricool are not connected yet.'};
  for(const [id,value] of Object.entries(labels)) $(id).textContent=value;
}
const errors = {
  files:tr('Pasirinkite tik plane nurodytus originalus.','Select exactly the originals named in the plan.'),
  duplicate:tr('Keli originalai tuo pačiu vardu. Patikrinkite failus.','Ambiguous filenames. Check your originals.'),
  proxy:tr('Pasirinkta peržiūros kopija. Reikia originalo.','Select the original instead of a preview.'),
  name:tr('Patikrinkite MOV arba MP4 failų vardus.','Check the MOV or MP4 filenames.'),
  duration:tr('Įrašo trukmė nesutampa su planu.','Recording length differs from the plan.'),
  length:tr('Riba – 60 s vaizdo įrašui ir 15 s istorijai.','Limit of 60 s per reel and 15 s per story.'),
  small:tr('Raiška per maža. 1080p režimui reikia bent 1080p originalo.','Resolution too low for the selected mode.'),
  hdr:tr('HDR įrašams dar reikia spalvų pritaikymo.','HDR footage still requires tone mapping.'),
  time:tr('Patikrinkite ištraukų ir subtitrų laiką.','Check the cut and caption times.'),
  codec:tr('Ši naršyklė negali perskaityti įrašo arba sukurti H.264 vaizdo.','This browser cannot decode the clip or create H.264 video.'),
  audio:tr('Reikia vienodo AAC garso visuose klipuose arba visų klipų be garso.','Use matching AAC tracks on all clips or all silent clips.'),
  caption:tr('Sutrumpinkite tekstą ekrane.','Shorten the on-screen text.'),
  plan:tr('Patikrinkite GI Video v1 montažo planą.','Check the GI Video v1 edit plan.')
};
errors.large=tr('Per daug medžiagos kopijoms. Pasirinkite iki 8 minučių vienu kartu.','Select at most 8 minutes at a time for editing copies.');
errors.batch=tr('Pasirinkite iki 24 klipų.','Select up to 24 clips.');
const mode=()=>document.querySelector('[name=mode]:checked').value;
const startRecord=$('record').textContent, normalHint=$('hint').textContent;
let rows=[], info, linked, job, exportFile, resultUrl, voice, voiceUrl, recording, noteAt, revision=0;
function status(message='',error=false){
  $('status').textContent=message;
  $('status').dataset.error=error?'yes':'no';
}
function resetResult(){
  $('result').hidden=true;
  $('review').hidden=$('approved').hidden=true;
  $('approve').disabled=false;
  $('preview').pause();
  $('preview').removeAttribute('src');
  $('preview').load();
  $('save').removeAttribute('href');
  $('changes').value=$('copied').textContent='';
  if(resultUrl) URL.revokeObjectURL(resultUrl);
  exportFile=resultUrl=null;
}
function busy(value){
  $('editor').disabled=value;
  $('go').hidden=value;
  $('stop').hidden=$('progress').hidden=!value;
  $('progress').value=0;
}
function selection(){
  const plan=linked||draft(rows,Number($('length').value),$('title').value);
  return {plan,clips:bindOriginals(plan,rows.map(r=>r.file))};
}
function update(){
  const proxy=mode()==='proxy';
  $('cutOptions').hidden=proxy||!!linked;
  $('shots').hidden=proxy||!!linked||!info;
  $('hint').textContent=proxy?tr('Kopijose išlieka visas kadras ir garsas. ZIP faile bus ir jūsų pastabos.','Copies keep full framing and sound. ZIP includes your notes.'):normalHint;
  $('go').textContent=proxy?tr('Paruošti kopijas','Prepare copies'):tr('Kurti peržiūrą','Create preview');
  $('go').disabled=true;
  $('estimate').textContent='';
  if(!info || job || recording) return;
  try {
    let seconds=info.seconds;
    if(proxy) check(seconds<=480,'large');
    else seconds=selection().plan.frames/fps;
    $('estimate').textContent=seconds.toFixed(1)+' s · '+tr('apie ','about ')+estimate(seconds,mode())+' MB';
    $('go').disabled=false;
  } catch(e) {status(errors[e.message]||errors.plan,true);}
}
function edited(){
  if(exportFile) resetResult();
  if(info) status();
  update();
}
function showCuts(){
  $('list').replaceChildren();
  rows.forEach((row,i)=>{
    const line=document.createElement('div'), label=document.createElement('span');
    line.className='row';
    label.textContent=(i+1)+'. '+row.file.name+' · '+row.duration.toFixed(1)+' s';
    const start=document.createElement('input');
    start.type='number'; start.min='0'; start.step='0.1'; start.max=String(row.duration-0.2); start.value=String(row.from);
    start.setAttribute('aria-label',tr('Pradžia sekundėmis ','Start seconds ')+row.file.name);
    start.oninput=()=>{row.from=start.valueAsNumber;edited();};
    const move=document.createElement('button');
    move.type='button';move.className='secondary';move.textContent='↑';move.disabled=!i;
    move.setAttribute('aria-label',tr('Pakelti ','Move up ')+row.file.name);
    move.onclick=()=>{
      [rows[i-1],rows[i]]=[row,rows[i-1]];
      showCuts();edited();
    };
    line.append(label,start,move);
    $('list').append(line);
  });
}
async function scanFiles(){
  const files=Array.from($('files').files);
  clearFiles();
  if(!files.length || job) return;
  const controller=job=new AbortController();
  busy(true);
  try{
    check(files.length<=24,'batch');
    const {scan}=await import('./video-render.mjs');
    const next=[];
    for(const f of files){
      controller.signal.throwIfAborted();
      status(tr('Skaitomi failai','Reading files')+' · '+(next.length+1)+' / '+files.length);
      next.push(await scan(f));
      $('progress').value=next.length/files.length;
    }
    controller.signal.throwIfAborted();
    info={...batchInfo(next),id:crypto.randomUUID().slice(0,8)};
    rows=next;
    revision=0;
    $('count').textContent=tr('Klipai · ','Clips · ')+rows.length+' · '+info.seconds.toFixed(1)+' s · '+(info.bytes/1e6).toFixed(1)+' MB';
    $('date').value=info.day;
    $('source').textContent=info.certain?tr('Iš failo duomenų. Galite pataisyti.','From metadata. You can edit it.'):
      info.day?tr('Datos skiriasi arba trūksta. Patikrinkite anksčiausią datą.','Different or missing dates. Check the earliest date.'):
      tr('Failuose datos nerasta. Galite pasirinkti patys.','No date found. You can enter it manually.');
    showCuts();
    status();
  } catch(e){
    $('files').value='';
    status(controller.signal.aborted?tr('Sustabdyta.','Stopped.'):(errors[e.message]||errors.codec),!controller.signal.aborted);
  } finally { job=null;busy(false);update(); }
}
function clearFiles(){
  resetResult();
  info=null; rows=[];
  $('list').replaceChildren();
  $('count').textContent=$('date').value=$('source').textContent='';
  status();update();
}
function loadLink(){
  $('editor').disabled=false;
  $('files').value='';
  linked=null;
  $('brief').textContent='';
  $('ready').hidden=true;
  $('setup').hidden=$('proxyTile').hidden=false;
  document.querySelector('[value=full]').checked=true;
  clearFiles();
  if(!location.hash) return;
  try {
    const raw=planFromLink(location.hash);
    linked=readPlan(raw);
    const names=[...new Set(JSON.parse(raw).clips.map(c=>c.file.replace(/^gi-proxy-/i,'').replace(/\.(mov|mp4|m4v)$/i,'')))];
    $('brief').textContent=[linked.title,(linked.frames/fps).toFixed(1)+' s',names.join(', ')].filter(Boolean).join(' · ');
    $('ready').hidden=false;
    $('setup').hidden=$('proxyTile').hidden=true;
    update();
  } catch {
    $('editor').disabled=true;
    status(tr('Ne visa nuoroda. Atverkite visą gautą adresą.','Incomplete link. Open the full link.'),true);
  }
}
function discard(){
  if(voiceUrl) URL.revokeObjectURL(voiceUrl);
  $('voice').removeAttribute('src');
  $('voice').load();
  $('voice').hidden=$('discard').hidden=true;
  voice=voiceUrl=null;
}
function stopNote(){
  const state=recording;
  if(!state) return;
  clearTimeout(state.timer);
  if(state.recorder?.state==='recording') state.recorder.stop();
  state.stream?.getTracks().forEach(track=>track.stop());
}
function endNote(){
  recording=null;
  $('record').textContent=startRecord;
  $('record').setAttribute('aria-pressed','false');
  $('files').disabled=false;
  $('discard').disabled=false;
  update();
}
$('record').onclick=async()=>{
  if(recording) { stopNote();return; }
  const state=recording={};
  $('preview').pause();
  $('voice').pause();
  $('record').disabled=$('files').disabled=$('discard').disabled=true;
  update();
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if(recording!==state) {stream.getTracks().forEach(t=>t.stop());return;}
    state.stream=stream;
    const chunks=[],rec=state.recorder=new MediaRecorder(stream);
    rec.ondataavailable=e=>{if(e.data.size) chunks.push(e.data);};
    rec.onstop=()=>{
      stream.getTracks().forEach(t=>t.stop());
      if(recording!==state) return;
      if(chunks.length) {
        discard();
        voice=new Blob(chunks,{type:rec.mimeType||chunks[0].type});
        $('voice').src=voiceUrl=URL.createObjectURL(voice);
        $('voice').hidden=$('discard').hidden=false;
      }
      endNote();edited();
    };
    rec.onerror=()=>{ if(recording===state){stopNote();endNote();status(tr('Nepavyko įrašyti.','Recording failed.'),true);} };
    rec.start();
    $('record').textContent=tr('■ Baigti įrašą · iki 60 s','■ Stop recording · up to 60 s');
    $('record').setAttribute('aria-pressed','true');
    state.timer=setTimeout(()=>{if(recording===state)stopNote();},60000);
  }catch{
    stopNote();endNote();
    status(tr('Mikrofonas neprieinamas. Galite įrašyti tekstą.','Microphone unavailable. Type a note instead.'),true);
  }finally{ $('record').disabled=false; }
};
$('discard').onclick=()=>{discard();edited();};
$('files').onchange=scanFiles;
for(const el of document.querySelectorAll('#topic,#date,#length,#title,[name=mode]')) el.oninput=edited;
$('stop').onclick=()=>job?.abort();

async function makePackage(render,signal,base){
  const zip=window.fflate;
  const entries={},manifest={date:$('date').value||null,brief:$('topic').value,clips:[]};
  let done=0, total=0;
  for(const [i,row] of rows.entries()){
    signal.throwIfAborted();
    const name='GI-PROXY-'+row.file.name.replace(/\.[^.]+$/,'')+'.mp4';
    const plan=proxyPlan(row);
    const f=await render(plan,[{...plan.clips[0],width:row.width,height:row.height}],signal,p=>{
      $('progress').value=(done+p*row.duration)/info.seconds;
      status(tr('Ruošiamos kopijos ','Preparing copies ')+(i+1)+' / '+rows.length+' · '+Math.floor(100*$('progress').value)+'%');
    },'proxy');
    total+=f.size;
    check(total<80000000,'large');
    entries[name]=new Uint8Array(await f.arrayBuffer());
    manifest.clips.push({file:name,original:row.file.name,duration:row.duration});
    done+=row.duration;
  }
  signal.throwIfAborted();
  if(voice) entries['Pastaba.'+(voice.type.includes('mp4')?'m4a':'webm')]=new Uint8Array(await voice.arrayBuffer());
  entries['Montazas.json']=zip.strToU8(JSON.stringify(manifest,null,2));
  return new File([zip.zipSync(entries,{level:0})],base+'-kopijos.zip',{type:'application/zip'});
}
$('go').onclick=async()=>{
  if(job||recording||!info) return;
  resetResult();
  const controller=job=new AbortController();
  const signal=controller.signal;
  busy(true);
  status(tr('Tikrinami originalai…','Checking originals…'));
  const proxy=mode()==='proxy';
  try {
    const {render}=await import('./video-render.mjs');
    const base=['GI',$('date').value,info.id].filter(Boolean).join('-');
    if(proxy) exportFile=await makePackage(render,signal,base);
    else {
      const {plan,clips}=selection();
      const f=await render(plan,clips,signal,p=>{
        $('progress').value=p;
        status(tr('Montuojama','Editing')+' · '+Math.floor(100*p)+'%');
      },mode());
      exportFile=new File([f],base+'-v'+(++revision)+'.mp4',{type:f.type});
    }
    signal.throwIfAborted();
    resultUrl=URL.createObjectURL(exportFile);
    $('save').href=resultUrl;
    $('save').download=exportFile.name;
    $('save').textContent=tr('Išsaugoti ','Save ')+(proxy?'ZIP':'MP4');
    $('preview').hidden=$('decision').hidden=proxy;
    if(!proxy) $('preview').src=resultUrl;
    $('watch').textContent=proxy?tr('Kopijos ir pastabos paruoštos','Copies and notes ready'):tr('Patikrinkite kadravimą ir garsą','Check framing and sound');
    $('share').hidden=!navigator.canShare?.({files:[exportFile]});
    $('result').hidden=false;
    status((proxy?tr('Paruošta','Ready'):tr('Peržiūra','Preview')+' · v'+revision)+' · '+(exportFile.size/1e6).toFixed(1)+' MB');
    $('result').scrollIntoView({block:'start'});
  } catch(e) {
    resetResult();
    if(signal.aborted) status(tr('Sustabdyta.','Stopped.'));
    else status(errors[e.message]||tr('Nepavyko eksportuoti. Bandykite trumpesnę ištrauką.','Export failed. Try a shorter cut.'),true);
  } finally {
    job=null; busy(false);update();
  }
};
$('share').onclick=async()=>{
  try { await navigator.share({files:[exportFile]}); }
  catch(e) {if(e.name!=='AbortError') status(tr('Išsaugokite failą.','Save the file.'),true);}
};
$('approve').onclick=()=>{
  if(!exportFile||mode()==='proxy') return;
  $('approved').textContent=tr('Patvirtinta šiame įrenginyje · v','Approved on this device · v')+revision+tr(' · nepaskelbta',' · not published');
  $('approved').hidden=false;
  $('approve').disabled=true;
  $('review').hidden=true;
};
$('revise').onclick=()=>{
  $('preview').pause();
  noteAt=$('preview').currentTime.toFixed(1)+' s';
  $('approved').hidden=true;
  $('approve').disabled=false;
  $('review').hidden=false;
  $('copied').textContent='';
  $('reviewLabel').textContent=tr('Ką pakeisti? ','What should change? ')+noteAt;
  $('edit').hidden=!!linked;
  $('changes').focus();
};
$('edit').onclick=()=>{
  $('shots').open=true;
  $('shots').scrollIntoView({block:'center'});
};
$('copy').onclick=async()=>{
  const text=$('changes').value.trim();
  if(!text) { $('changes').focus();return; }
  try{
    await navigator.clipboard.writeText(exportFile.name+' · '+noteAt+' — '+text);
    $('copied').textContent=tr('Nukopijuota. Galite įklijuoti į pokalbį.','Copied. Paste into chat.');
  } catch { $('changes').select(); }
};
window.addEventListener('pagehide',()=>{
  job?.abort();stopNote();endNote();discard();
  $('topic').value=$('title').value=$('files').value='';
  clearFiles();
});
window.addEventListener('pageshow',e=>{if(e.persisted) loadLink();});
window.addEventListener('hashchange',()=>job||recording?location.reload():loadLink());
loadLink();
