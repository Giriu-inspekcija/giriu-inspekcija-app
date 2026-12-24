import {readRecipe,restoreRows,makeRecipe,networks,handoff,cutawaysOf} from './video-recipes.mjs';
import {planFromLink,readPlan,bindOriginals,fps,check} from './video-plan.mjs';
import {localDay,batchInfo,draft,proxyPlan,estimate} from './video-project.mjs';
import {archiveUI} from './video-v4.mjs';
let vault,demoEdit=false,previewUrl;
const $=id=>document.getElementById(id);
let en=false;
try { en=localStorage.getItem('gi-language-v1')==='en'; } catch {}
const tr=(lt,english)=>en?english:lt;
if(en){
  document.documentElement.lang='en';
  document.title='Videos · GI';
  $('topic').placeholder='E.g. stream inspection. Keep natural sound.';
  $('spoken').value='en';
  const labels={
    sendSet:'Share approved files',speechTitle:'Subtitles from speech',speechInfo:'Test media only. Only audio from this preview is sent to OpenAI. Your soundtrack stays unchanged. Timing is approximate.',
    spokenLabel:'Spoken language',speechStart:'Send preview audio and transcribe',speechWarn:'Applying replaces existing subtitles. Check the text and times before approving.',
    speechCancel:'Discard',speechUse:'Apply and edit',
    aiHeading:'AI edit',aiNotice:'AI listens to the speech, picks the strongest moments, orders the clips and writes subtitles. Only automatically selected likely speech fragments (16 kHz, may include background sound), your brief and 1–3 small frames per clip go to OpenAI. Original videos and filenames stay on this phone.',
    listenLabel:'Listen to speech and create subtitles',listenHint:'For interviews and commentary. Turn off for music or forest sounds.',listenLangLabel:'Language in the clips',
    stayLocal:'Originals stay on this phone. AI receives only short speech fragments and small frames; the movie is built from the originals right here.',
    extrasLabel:'More options',durationLabel:'Up to',aspectLabel:'Shape',brollLabel:'Pictures over speech',
    brollHint:'Speech and sound continue while another clip\'s picture is shown. Times are film seconds.',addBroll:'＋ Show a picture over speech',
    shotsHint:'Untick a clip that is only needed as a picture over speech, or not at all.',step1:'Clips',step2:'Edit',step3:'Review',step4:'Share',
    includeVoiceLabel:'Also send the voice note',suggest:'Listen and edit with AI',useCut:'Apply and preview',ignoreCut:'Discard',
    undoCut:'Restore previous edit',askRevision:'Send correction and small frames to AI',tryVideo:'Test without files · 2 s, silent',libLabel:'My edits',fileOpen:'Open a project file',reload:'Show versions in my GI account',more:'Load more',
    archivesNote:'Choose a saved project, then the same original videos. Video and voice files are not included.',
    cancelProject:'Start over',subtitleLabel:'Subtitles',subHint:'Seconds from the start of the movie. Subtitles are burned into the video. *Words between asterisks* are highlighted.',
    addCaption:'＋ Add subtitle',networkLabel:'Social media text',networkHint:'Write separate captions for each channel. They are saved with the project.',
    cloudSave:'Save version to GI account',saveReviewed:'Save version to GI account',localSave:'Download project file',
    privacy:'The project contains filenames, times, date, brief, subtitles and post text. Keep it private.',
    useCaption:'Insert as a subtitle here',heading:'Videos',back:'← GI team',intro:'From filming to a post that is ready to publish, on your phone. No need to upload originals to Drive.',
    ready:'Edit loaded',fileLabel:'＋ Select videos from the gallery',topicLabel:'What is this about?',record:'● Record a voice note',
    discard:'Remove note',note:'The voice note stays here until you add it to editing copies or choose to send it to AI.',
    dateLabel:'Recording date',shotsLabel:'Clip order, start and end',quality:'Quality',
    full:'High quality',fullHint:'1080p · from originals',light:'Weak signal',lightHint:'720p · smaller movie from originals',
    proxy:'Editing copies',proxyHint:'540p · full clips and notes in one ZIP',durationLabel:'Length',titleLabel:'On-screen title (optional)',
    method:'Simple cut from the start of each clip. Time is split evenly. Natural sound is preserved.',
    hint:'Centre crop to 9∶16. MOV or MP4, SDR. Keep this window open during export.',stop:'Stop',
    watch:'Check framing and sound',revise:'Revise',approve:'Approve',confirmHint:'Approval is local to this tab. Nothing is published automatically.',
    reviewLabel:'What should change?',edit:'Edit timeline',copy:'Copy note with timestamp',share:'Share',
    limit:'Up to 24 clips. Save the version in your GI account before closing. Use Share to send the finished MP4 straight to Drive, Metricool or social apps; they upload in the background.'};
  $('listenLang').value='en';
  for(const [id,value] of Object.entries(labels)) $(id).textContent=value;
}
const errors = {
  silent:tr('Kalbos nerasta. Patikrinkite garsą arba įveskite subtitrus patys.','No speech found. Check the sound or add subtitles manually.'),
  unavailable:tr('DI šiame serveryje dar nepasiekiamas. Galite montuoti rankiniu būdu.','AI unavailable on this server. You can edit manually.'),
  noteSize:tr('Sutrumpinkite balso pastabą arba išjunkite jos siuntimą.','Try a shorter voice note or turn voice off.'),
  answer:tr('Pasiūlymo pritaikyti nepavyko. Jūsų montažas išliko.','Could not apply the suggestion. Your edit is unchanged.'),
  mismatch:tr('Failai nesutampa. Pasirinkite ankstesnius originalus iš sąrašo.','File mismatch. Select the originals in the list.'),
  recipe:tr('Nepavyko perskaityti projekto. Pasirinkite GI projekto JSON failą.','Cannot read the project. Choose a GI project JSON file.'),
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
errors.speechLong=tr('Šis veiksmas veikia iki 60 s. Ilgesniam filmui naudokite „Išklausyti ir sumontuoti su DI“.','Works up to 60 s. For longer films use “Listen and edit with AI”.');
errors.length=tr('Riba – 3 min. filmui ir 15 s istorijai.','Limit of 3 min per film and 15 s per story.');
const mode=()=>document.querySelector('[name=mode]:checked').value;
const aspect=()=>$('aspect').value;
const used=()=>rows.filter(r=>!r.skip || cutaways.some(c=>c.row===r));
const startRecord=$('record').textContent, normalHint=$('hint').textContent;
let cutaways=[];
let rows=[], info, linked, job, exportFile, resultUrl, voice, voiceUrl, recording, noteAt, revision=0;
let desk, pending, pageOffset=0, loadingVersions=false, saving=false, noteTime=0;
const saveError=tr('Patikrinkite ryšį ir prisijungimą. Galite išsaugoti projektą telefone.','Check your connection and sign-in. You can save the project on this device.');
const postFields={};
for(const [network,limit] of Object.entries(networks)){
  const label=document.createElement('label'),input=document.createElement('textarea');
  input.rows=2;input.maxLength=limit;input.id='post-'+network;
  label.textContent=({facebook:'Facebook',instagram:'Instagram',tiktok:'TikTok',youtube:'YouTube',story:'Story · Instagram + Facebook'})[network];
  label.append(input);
  $('postBoxes').append(label);
  postFields[network]=input;
  input.oninput=()=>{revokeApproval();hideProposal();$('archiveMsg').textContent=$('saveMsg').textContent='';};
}
function subtitles(){
  return Array.from($('captions').children,line=>Array.from(line.querySelectorAll('input'),(el,i)=>i===2?el.value:el.valueAsNumber));
}
function addLine(a,b,text){
  if($('captions').children.length>=300) return;
  const line=document.createElement('div'), fields=document.createElement('div');
  fields.className='pair';
  for(const [name,value] of [[tr('Nuo','From'),a],[tr('Iki','To'),b]]){
    const label=document.createElement('label'),el=document.createElement('input');
    label.textContent=name;el.type='number';el.min='0';el.step='0.1';el.max='180';el.value=String(value);el.oninput=edited;
    label.append(el);fields.append(label);
  }
  const remove=document.createElement('button');
  remove.className='secondary remove';remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',tr('Šalinti subtitrą','Remove subtitle'));
  remove.onclick=()=>{line.remove();edited();};
  fields.append(remove);
  const el=document.createElement('input');
  el.maxLength=90;el.placeholder=tr('Subtitro tekstas','Subtitle text');el.setAttribute('aria-label',el.placeholder);el.value=text;el.oninput=edited;
  line.append(fields,el);
  const next=Array.from($('captions').children).find(row=>row.querySelector('input').valueAsNumber>a);
  $('captions').insertBefore(line,next||null);
  return el;
}
function insertSubtitle(a,text=''){
  try {
    const end=draft(rows,Number($('length').value),$('title').value).frames/fps;
    const subs=subtitles();
    check(text.length<=90 && subs.length<300,'caption');
    check(!subs.some(([from,to])=>from<=a && a<to),'time');
    const b=Math.min(a+3,end,...subs.map(c=>c[0]).filter(t=>t>a));
    check(b>a,'time');
    $('subtitles').open=true;
    const input=addLine(a,Math.round(b*1000)/1000,text);
    edited();input.focus();
  } catch(e){status(errors[e.message]||errors.time,true);$('status').scrollIntoView({block:'center'});}
}
$('addCaption').onclick=()=>insertSubtitle(subtitles().at(-1)?.[1]||0);
$('useCaption').onclick=()=>insertSubtitle(noteTime,$('changes').value.trim());
function snapshot(){
  return makeRecipe(rows,{project:info.id,revision,brief:$('topic').value,title:$('title').value,cutaways,aspect:aspect(),
    mode:mode(),day:$('date').value,length:Number($('length').value),captions:subtitles(),
    posts:Object.fromEntries(Object.entries(postFields).map(([k,el])=>[k,el.value]))});
}
function clearText(){
  discard();
  $('title').value=$('topic').value='';
  $('length').value=vault?'180':'30';
  $('captions').replaceChildren();
  cutaways=[];showBroll();
  delete $('estimate').dataset.lost;
  $('archiveMsg').textContent='';
  for(const el of Object.values(postFields)) el.value='';
}
function openRecipe(r){
  if(job||recording||linked) return;
  if((info||voice||$('topic').value||$('title').value) && !confirm(tr('Atverti kitą projektą? Neišsaugoti pakeitimai ir peržiūra dings.','Open another project? Unsaved edits and the preview will be lost.'))) return;
  let reused;
  if(info) try { reused=restoreRows(r,rows); } catch {}
  clearText();clearFiles();
  pending=r;
  resetTest();$('files').value='';
  $('library').open=false;
  $('cancelProject').hidden=false;
  $('projectMsg').textContent=tr('Pasirinkite originalus · ','Select originals · ')+r.clips.map(c=>c.name).join(', ');
  if(reused) acceptFiles(reused);
  update();
}
function acceptFiles(next){
  const metadata=batchInfo(next),r=pending;
  rows=r?restoreRows(r,next):next;
  revision=r?.revision||0;
  info={...metadata,id:r?.project||crypto.randomUUID().slice(0,8)};
  $('count').textContent=tr('Klipai · ','Clips · ')+rows.length+' · '+info.seconds.toFixed(1)+' s · '+(info.bytes/1e6).toFixed(1)+' MB';
  $('date').value=r?r.day:info.day;
  $('source').textContent=r?tr('Iš projekto.','From project.'):info.certain?tr('Iš failo duomenų. Galite pataisyti.','From metadata. You can edit it.'):
    info.day?tr('Datos skiriasi arba trūksta. Patikrinkite anksčiausią datą.','Different or missing dates. Check the earliest date.'):
    tr('Failuose datos nerasta. Galite pasirinkti patys.','No date found. You can enter it manually.');
  if(r){
    $('title').value=r.title;$('topic').value=r.brief;$('length').value=String(r.length);
    $('aspect').value=r.aspect||'9:16';
    cutaways=cutawaysOf(r,rows);showBroll();
    document.querySelector('[name=mode][value='+r.mode+']').checked=true;
    $('captions').replaceChildren();
    for(const line of r.captions) addLine(...line);
    for(const [k,el] of Object.entries(postFields)) el.value=r.posts[k]||'';
    $('projectMsg').textContent=tr('Atkurta · ','Restored · ')+info.id+' · v'+revision;
    pending=null;
  }
  showCuts();showBroll();status();
  lastAnchors=anchors();
}
$('cancelProject').onclick=()=>{
  if(info && !confirm(tr('Išvalyti atvertą projektą?','Clear the open project?'))) return;
  pending=null;$('projectMsg').textContent='';$('cancelProject').hidden=true;
  $('files').value='';clearText();clearFiles();
};
$('importRecipe').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';
  if(!file) return;
  try{
    check(file.size<=98304);
    openRecipe(readRecipe(await file.text()));
  }catch{$('projectMsg').textContent=errors.recipe;}
};
$('localSave').onclick=()=>{
  try{
    const r=snapshot(),a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(r)],{type:'application/json'}));
    a.download='GI-'+r.project+'-v'+r.revision+'.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    $('archiveMsg').textContent=tr('Projekto failas paruoštas. Išsaugokite ir originalus.','Project file ready. Keep your originals too.');
  }catch(e){$('archiveMsg').textContent=errors[e.message]||errors.recipe;}
};
async function saveVersion(){
  if(!desk||!info||saving||job||recording) return;
  let raw;
  try {raw=JSON.stringify(snapshot());}
  catch { $('archiveMsg').textContent=$('saveMsg').textContent=errors.recipe;return; }
  saving=true;update();
  let message;
  try {
    await desk.save(raw);
    message=tr('Versija išsaugota GI paskyroje.','Version saved in your GI account.');
    $('versions').replaceChildren();$('more').hidden=true;
  }catch{message=saveError;}
  finally{
    saving=false;update();
    if(info && !linked && mode()!=='proxy'){
      try{if(JSON.stringify(snapshot())===raw) $('archiveMsg').textContent=$('saveMsg').textContent=message;}catch{}
    }
  }
}
$('saveReviewed').onclick=$('cloudSave').onclick=saveVersion;
async function listVersions(more=false){
  if(!desk||loadingVersions) return;
  loadingVersions=true;
  if(!more){pageOffset=0;$('versions').replaceChildren();}
  $('more').hidden=true;
  $('projectMsg').textContent=tr('Ieškoma…','Loading…');
  try{
    const list=await desk.list(pageOffset);
    for(const item of list){
      const row=document.createElement('div'),open=document.createElement('button'),remove=document.createElement('button');
      row.className='pair';
      open.className=remove.className='secondary';open.type=remove.type='button';
      open.textContent=[item.title||item.day||'GI Video',item.project,'v'+item.revision,
        new Date(item.created_at).toLocaleString(en?'en-GB':'lt-LT',{dateStyle:'short',timeStyle:'short'})].join(' · ');
      open.onclick=async()=>{try{openRecipe(await desk.get(item.id));}catch{$('projectMsg').textContent=saveError;}};
      remove.textContent='×';remove.classList.add('remove');
      remove.setAttribute('aria-label',tr('Pašalinti versiją','Delete version'));
      remove.onclick=async()=>{
        if(!confirm(tr('Pašalinti šią versiją iš GI paskyros?','Delete this version from your GI account?')))return;
        try{await desk.remove(item.id);row.remove();pageOffset=Math.max(0,pageOffset-1);}
        catch{$('projectMsg').textContent=saveError;}
      };
      row.append(open,remove);$('versions').append(row);
    }
    pageOffset+=list.length;
    $('more').hidden=list.length<10;
    $('projectMsg').textContent=pageOffset?'':tr('Versijų dar nėra.','No versions yet.');
  }catch{$('projectMsg').textContent=saveError;}
  finally{loadingVersions=false;}
}
$('reload').onclick=()=>listVersions();
$('more').onclick=()=>listVersions(true);
window.giVideoHasChanges=()=>!!(vault?.pending()||info||voice||$('topic').value||$('title').value||recording||job);
window.giVideoAttach=(api,leave)=>{
  if(window.parent===window || desk || linked) return;
  desk=api;
  if(api.archive)vault=archiveUI(api,tr,async(files,raw,demo)=>{
    if(job||recording||linked)throw Error('busy');
    if(info&&!confirm(tr('Atkurti įrašą vietoje atverto montažo?','Restore over the current edit?')))return;
    const controller=job=new AbortController();
    busy(true);
    try{
      const {scan}=await import('./video-render.mjs'),next=[];
      for(const file of files){next.push(await scan(file));controller.signal.throwIfAborted();}
      const recipe=raw?readRecipe(raw):null;
      if(recipe)restoreRows(recipe,next);
      clearText();clearFiles();pending=recipe;demoEdit=demo;
      $('files').value='';acceptFiles(next);
      if(demo){
        $('length').value='180';$('aspect').value='9:16';
        document.querySelector('[name=mode][value=full]').checked=true;
        $('projectMsg').textContent=tr('Bandomasis montažas. Pakeitimai lieka šiame lange.','Trial edit. Changes stay in this window.');
      }
      $('v4List').open=false;
      $('cancelProject').hidden=false;
      $('steps').scrollIntoView({block:'start'});
    }finally{job=null;busy(false);update();}
  });
  $('back').onclick=e=>{e.preventDefault();leave();};
  $('cloud').hidden=$('cloudSave').hidden=false;
  update();
};
function steps(){
  const step=!info?1:!exportFile?2:$('approved').hidden?3:4;
  for(let i=1;i<=4;i++){
    const el=$('step'+i);
    el.toggleAttribute('data-on',i===step);el.toggleAttribute('data-done',i<step);
    if(i===step)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
  }
}
function status(message='',error=false){
  $('status').textContent=message;
  $('status').dataset.error=error?'yes':'no';
}
let speechLines=null;
function resetSpeech(){
  speechLines=null;
  $('speechOffer').hidden=true;
  $('speechStatus').textContent=$('speechDraft').textContent='';
}
let approvalNumber=0;
function revokeApproval(){
  vault?.revoke();
  approvalNumber++;
  $('approved').hidden=$('handoff').hidden=true;
  $('approve').disabled=false;
  $('setHint').textContent='';
  steps();
}
function resetResult(){
  vault?.reset();
  if(previewUrl)URL.revokeObjectURL(previewUrl);
  previewUrl=null;
  revokeApproval();
  resetSpeech();
  $('speechBox').open=false;
  $('speechBox').hidden=true;
  $('saveMsg').textContent='';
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
  const plan=linked||draft(rows,Number($('length').value),$('title').value,subtitles(),{cutaways,aspect:aspect()});
  return {plan,clips:bindOriginals(plan,(linked?rows:used()).map(r=>r.file))};
}
function update(){
  const proxy=mode()==='proxy';
  $('cutOptions').hidden=proxy||!!linked;
  $('shots').hidden=proxy||!!linked||!info;
  $('hint').textContent=proxy?tr('Kopijose išlieka visas kadras ir garsas. ZIP faile bus ir jūsų pastabos.','Copies keep full framing and sound. ZIP includes your notes.'):normalHint;
  $('go').textContent=proxy?tr('Paruošti kopijas','Prepare copies'):vault&&mode()==='full'?tr('Kurti peržiūrą ir 1080p įrašą','Create preview and 1080p video'):tr('Kurti peržiūrą','Create preview');
  $('tryVideo').hidden=!!(linked||info||pending);
  $('tryVideo').disabled=!!recording;
  $('library').hidden=!!linked;
  $('archive').hidden=$('distribution').hidden=proxy||!!linked||!info;
  $('saveReviewed').hidden=!desk||proxy||!!linked;
  $('go').disabled=$('cloudSave').disabled=$('localSave').disabled=$('saveReviewed').disabled=true;
  $('assistant').hidden=!desk||!info||!!linked||proxy;
  $('askRevision').hidden=$('assistant').hidden;
  $('includeVoiceBox').hidden=!voice;
  $('suggest').disabled=true;
  $('addCaption').disabled=!info;
  $('setup').hidden=!!linked||!!pending;
  if(pending) $('cutOptions').hidden=true;
  $('estimate').textContent='';
  $('listenLangBox').hidden=!$('listenSpeech').checked;
  steps();
  if(!info || job || recording) return;
  try {
    let seconds=info.seconds;
    if(proxy) check(seconds<=480,'large');
    else seconds=selection().plan.frames/fps;
    $('estimate').textContent=seconds.toFixed(1)+' s · '+tr('apie ','about ')+estimate(seconds,mode(),aspect())+' MB'
      +($('estimate').dataset.lost?' · '+$('estimate').dataset.lost+tr(' subtitrai ar vaizdai pašalinti, nes jų vieta iškirpta',' subtitles or pictures removed: their place was cut'):'');
    $('go').disabled=false;
    if(!linked&&!proxy){
      $('suggest').disabled=false;
      $('localSave').disabled=false;
      $('cloudSave').disabled=$('saveReviewed').disabled=saving;
    }
  } catch(e) {status(errors[e.message]||errors.plan,true);}
}
// Subtitles and pictures over speech belong to words and places in a clip,
// not to a moment in the film. Remember where in its source each one starts,
// and put it back there after the order, start or end of a clip changes.
const round3=x=>Math.round(x*1000)/1000;
function timeline(){
  try { return {plan:draft(rows,Number($('length').value),$('title').value),seq:rows.filter(r=>!r.skip)}; }
  catch { return null; }
}
function anchors(){
  const t=timeline();
  if(!t) return null;
  const locate=at=>{
    const i=t.plan.clips.findIndex(c=>c.start/fps<=at+1e-6 && at<(c.start+c.count)/fps-1e-6);
    return i<0?null:{row:t.seq[i],src:t.plan.clips[i].from+(at-t.plan.clips[i].start/fps)};
  };
  return {captions:subtitles().map(([a,b,text])=>({anchor:locate(a),length:b-a,text})),
    cuts:cutaways.map(c=>({c,anchor:locate(c.at)}))};
}
function reanchor(saved){
  const t=timeline();
  if(!saved || !t) return;
  const place=anchor=>{
    const i=anchor?t.seq.indexOf(anchor.row):-1;
    if(i<0) return null;
    const c=t.plan.clips[i];
    if(anchor.src<c.from-1e-6 || anchor.src>=c.from+c.count/fps-1e-6) return null;
    return {at:c.start/fps+(anchor.src-c.from),end:(c.start+c.count)/fps};
  };
  let lost=0;
  const lines=[];
  for(const {anchor,length,text} of saved.captions){
    const p=place(anchor);
    if(!p){lost++;continue;}
    lines.push([round3(p.at),round3(Math.min(p.at+length,p.end)),text]);
  }
  lines.sort((x,y)=>x[0]-y[0]);
  $('captions').replaceChildren();
  let until=0;
  for(const line of lines){
    if(line[0]<until-1e-6 || line[1]-line[0]<.3){lost++;continue;}
    addLine(...line);until=line[1];
  }
  const kept=[];
  for(const {c,anchor} of saved.cuts){
    const p=place(anchor);
    const next=p&&{...c,at:round3(p.at),length:round3(Math.min(c.length,p.end-p.at))};
    if(!next || next.length<.5 || kept.some(o=>next.at<o.at+o.length && o.at<next.at+next.length)){lost++;continue;}
    kept.push(next);
  }
  cutaways=kept.sort((a,b)=>a.at-b.at);
  showBroll();
  if(lost) $('estimate').dataset.lost=String(lost);
  else delete $('estimate').dataset.lost;
}
function showBroll(){
  const list=$('brollList');
  list.replaceChildren();
  cutaways.forEach((c,i)=>{
    const box=document.createElement('div'),pair=document.createElement('div'),pick=document.createElement('select');
    pair.className='pair';
    for(const r of rows){
      const o=document.createElement('option');
      o.value=String(rows.indexOf(r));o.textContent=r.file.name;o.selected=r===c.row;pick.append(o);
    }
    pick.setAttribute('aria-label',tr('Vaizdo klipas','Picture clip'));
    pick.onchange=()=>{c.row=rows[Number(pick.value)];edited();};
    const field=(name,key,step)=>{
      const label=document.createElement('label'),el=document.createElement('input');
      label.textContent=name;el.type='number';el.min='0';el.step=step;el.value=String(c[key]);
      el.oninput=()=>{if(Number.isFinite(el.valueAsNumber)){c[key]=el.valueAsNumber;edited();}};
      label.append(el);return label;
    };
    const remove=document.createElement('button');
    remove.type='button';remove.className='secondary remove';remove.textContent='×';
    remove.setAttribute('aria-label',tr('Šalinti vaizdą','Remove picture'));
    remove.onclick=()=>{cutaways.splice(i,1);showBroll();edited();};
    pair.append(field(tr('Filme nuo','In film at'),'at','0.1'),field(tr('Trukmė','Length'),'length','0.1'),field(tr('Klipe nuo','From clip at'),'from','0.1'),remove);
    box.append(pick,pair);list.append(box);
  });
  $('addBroll').disabled=!info || cutaways.length>=48;
}
$('addBroll').onclick=()=>{
  if(!info)return;
  const end=cutaways.at(-1)?cutaways.at(-1).at+cutaways.at(-1).length:2;
  const row=rows.find(r=>r.skip)||rows.at(-1);
  cutaways.push({row,at:Math.round(end*10)/10,from:0,length:Math.min(3,row.duration)});
  $('brollBox').open=true;showBroll();edited();
};
let lastAnchors=null;
function edited(){
  hideProposal();
  $('archiveMsg').textContent=$('saveMsg').textContent='';
  if(exportFile) resetResult();
  if(info) status();
  update();
  lastAnchors=info?anchors():null;
}
function showCuts(){
  $('list').replaceChildren();
  rows.forEach((row,i)=>{
    const line=document.createElement('div'), label=document.createElement('span');
    line.className='row'+(row.skip?' off':'');
    const use=document.createElement('input');
    use.type='checkbox';use.checked=!row.skip;
    use.setAttribute('aria-label',tr('Naudoti sekoje ','Use in sequence ')+row.file.name);
    use.onchange=()=>{
      if(!use.checked && rows.filter(r=>!r.skip).length<2){use.checked=true;return;}
      const saved=anchors();
      row.skip=!use.checked||undefined;showCuts();reanchor(saved);edited();
    };
    label.textContent=(i+1)+'. '+row.file.name+' · '+row.duration.toFixed(1)+' s';
    const start=document.createElement('input');
    start.type='number'; start.min='0'; start.step='0.1'; start.max=String(row.duration-0.2); start.value=String(row.from);
    start.setAttribute('aria-label',tr('Pradžia sekundėmis ','Start seconds ')+row.file.name);
    let saved=null;
    start.onfocus=()=>{saved=anchors();};
    start.oninput=()=>{row.from=start.valueAsNumber;edited();};
    start.onchange=()=>{reanchor(saved);saved=anchors();edited();};
    const end=document.createElement('input');
    end.type='number';end.min='0.2';end.step='0.1';end.max=String(row.duration);end.placeholder=tr('iki galo','to end');
    end.value=Number.isFinite(row.to)?String(row.to):'';
    end.setAttribute('aria-label',tr('Pabaiga sekundėmis ','End seconds ')+row.file.name);
    end.onfocus=()=>{saved=anchors();};
    end.oninput=()=>{row.to=Number.isFinite(end.valueAsNumber)?end.valueAsNumber:undefined;edited();};
    end.onchange=()=>{reanchor(saved);saved=anchors();edited();};
    const move=document.createElement('button');
    move.type='button';move.className='secondary';move.textContent='↑';move.disabled=!i;
    move.setAttribute('aria-label',tr('Pakelti ','Move up ')+row.file.name);
    move.onclick=()=>{
      const kept=anchors();
      [rows[i-1],rows[i]]=[row,rows[i-1]];
      showCuts();reanchor(kept);edited();
    };
    line.append(use,label,start,end,move);
    $('list').append(line);
  });
}
async function scanFiles(){
  const files=Array.from($('files').files);
  if(!files.length || job) return;
  if(info && !linked){
    if(!confirm(tr('Keisti originalus ir pradėti naują projektą? Neišsaugota peržiūra ir tekstai dings.','Replace originals and start a new project? The unsaved preview and text will be lost.'))){$('files').value='';return;}
    clearText();$('projectMsg').textContent='';$('cancelProject').hidden=true;
  }
  clearFiles();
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
    acceptFiles(next);
    if(vault&&!linked){
      $('v4List').open=false;
      vault.sources(rows,$('date').value,info.seconds);
    }
  } catch(e){
    $('files').value='';
    status(controller.signal.aborted?tr('Sustabdyta.','Stopped.'):(errors[e.message]||errors.codec),!controller.signal.aborted);
  } finally { job=null;busy(false);update(); }
}
function resetTest(){
  const video=$('checkVideo');
  if(video.hasAttribute('src')){
    video.pause();URL.revokeObjectURL(video.src);
    video.removeAttribute('src');video.load();
  }
  video.hidden=true;$('checkInfo').textContent='';
}
$('tryVideo').onclick=async()=>{
  if(info||job||recording||linked||pending)return;
  resetTest();
  const controller=job=new AbortController();
  busy(true);
  $('checkInfo').textContent=tr('Tikrinamas 1080p eksportas…','Testing 1080p export…');
  try{
    const {selfTest}=await import('./video-render.mjs');
    const f=await selfTest(controller.signal,p=>{$('progress').value=p;},en);
    controller.signal.throwIfAborted();
    const video=$('checkVideo');
    video.src=URL.createObjectURL(f);video.hidden=false;video.muted=true;
    $('checkInfo').textContent=tr('1080p MP4 sukurtas. Patikrinkite, ar matote judantį žiedą.','1080p MP4 created. Check that the ring moves.');
    video.play().catch(()=>{});
  }catch{
    $('checkInfo').textContent=controller.signal.aborted?tr('Sustabdyta.','Stopped.'):tr('1080p bandymas nepavyko. Bandykite atverti „Safari“ arba „Chrome“.','1080p test failed. Try opening in Safari or Chrome.');
  }finally{job=null;busy(false);update();}
};
function clearFiles(){
  demoEdit=false;
  forgetEdits();
  listener?.forget();
  resetTest();
  resetResult();
  info=null; rows=[];
  $('list').replaceChildren();
  $('count').textContent=$('date').value=$('source').textContent='';
  status();update();
}
function loadLink(){
  $('editor').disabled=false;
  $('files').value='';
  linked=pending=null;
  clearText();$('projectMsg').textContent='';$('cancelProject').hidden=true;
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
  $('includeVoice').checked=false;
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
for(const el of document.querySelectorAll('#topic,#date,#title,#aspect,[name=mode]')) el.oninput=edited;
// A new length shares time differently: keep subtitles and pictures with their words.
$('length').onchange=()=>{if(lastAnchors)reanchor(lastAnchors);edited();};
$('stop').onclick=()=>job?.abort();

let proposal=null,beforeCut=null,listener=null;
function hideProposal(){
  proposal=null;
  $('proposal').hidden=true;
  $('cutSummary').textContent=$('transcript').textContent=$('aiMessage').textContent='';
}
function forgetEdits(){
  hideProposal();beforeCut=null;
  $('undoCut').hidden=true;
  $('includeVoice').checked=false;
}
function applyFields(cut){
  rows=cut.ordered;
  cutaways=(cut.cutaways||[]).map(c=>({...c,row:rows.find(r=>r.file===c.row.file)}));
  showBroll();
  $('title').value=cut.title;
  $('length').value=String(cut.length);
  $('captions').replaceChildren();
  for(const line of cut.captions)addLine(...line);
  for(const [k,el] of Object.entries(postFields))el.value=cut.posts[k]||'';
  showCuts();edited();
}
async function suggest(review){
  if(!desk || job || linked || !info || recording || mode()==='proxy')return;
  const feedback=review?$('changes').value.trim():'';
  if(review && !feedback){$('changes').focus();return;}
  if(review && !confirm(tr('Siųsti pastabą, aprašymą ir mažus kadrus į „OpenAI“? Balso pastaba nebus siunčiama.','Send the correction, brief and small frames to OpenAI? The voice note stays here.')))return;
  const controller=job=new AbortController(),signal=controller.signal;
  const length=Number($('length').value);
  const note=!review && $('includeVoice').checked?voice:null;
  const language=$('listenLang').value;
  hideProposal();busy(true);
  resetSpeech();$('speechBox').open=false;
  $('preview').pause();
  $('assistant').scrollIntoView({block:'center'});
  $('aiMessage').textContent=tr('Tikrinamas ryšys su DI…','Checking AI connection…');
  for(const el of $('result').querySelectorAll('button'))el.disabled=true;
  try{
    const ready=await desk.suggest({check:true},signal);
    signal.throwIfAborted();
    check(ready?.ready===true,'unavailable');
    const {samples,applyCut}=await import('./video-assist.mjs');
    let speech=null,heardFailed=false;
    if($('listenSpeech').checked){
      listener=await import('./video-listen.mjs');
      const {listen,heard}=listener;
      if(review) speech=rows.map(row=>heard(row,language)||[]);
      else {
        const mb=(info.bytes/1e6).toFixed(0);
        try{
        const result=await listen(rows,language,(body,sig)=>desk.suggest(body,sig),signal,p=>{
          const clip=tr('klipas ','clip ')+p.clip+' / '+p.clips;
          if(p.phase==='decode') $('aiMessage').textContent=tr('Klausomasi telefone · ','Listening on this phone · ')+clip;
          else $('aiMessage').textContent=(p.phase==='retry'?tr('Ryšys nutrūko, kartojama… ','Connection dropped, retrying… '):tr('Atpažįstama kalba · ','Transcribing · '))
            +clip+' · '+(p.sent/1e6).toFixed(1)+' MB '+tr('vietoj ','instead of ')+mb+' MB';
          $('progress').value=.6*((p.clip-1)+(p.total?p.done/p.total:0))/p.clips;
        });
        speech=result.speech;
        }catch(e){
          if(signal.aborted)throw e;
          // Still edit from frames when speech is unavailable, e.g. before the server update.
          speech=null;heardFailed=true;
        }
      }
    }
    const media=await samples(rows,note,signal,(i,n)=>{
      $('aiMessage').textContent=tr('Ruošiami kadrai · ','Sampling frames · ')+i+' / '+n;
      $('progress').value=.6+.15*i/n;
    },speech);
    signal.throwIfAborted();
    const body={brief:$('topic').value,feedback:review?(noteAt+' '+feedback).slice(0,1200):'',language:en?'en':'lt',length,...media};
    const size=new Blob([JSON.stringify(body)]).size;
    check(size<=6000000,'noteSize');
    $('aiMessage').textContent=tr('DI rengia pasiūlymą · ','Preparing edit · ')+(size/1e6).toFixed(2)+' MB';
    const answer=await desk.suggest(body,signal);
    signal.throwIfAborted();
    proposal={length,...applyCut(rows,length,answer?.result,speech||[])};
    const shots=proposal.ordered.filter(r=>!r.skip).map((r,i)=>(i+1)+'. '+r.file.name+' · '+r.from.toFixed(1)+(Number.isFinite(r.to)?'–'+r.to.toFixed(1):'')+' s');
    for(const r of proposal.ordered.filter(r=>r.skip))shots.push('– '+r.file.name+tr(' · tik vaizdui arba nenaudojamas',' · pictures only or unused'));
    for(const c of proposal.cutaways)shots.push('▣ '+c.at.toFixed(1)+' s · '+c.row.file.name+' '+c.from.toFixed(1)+'–'+(c.from+c.length).toFixed(1)+' s '+tr('ant kalbos','over speech'));
    $('cutSummary').textContent=[proposal.title,...shots,...proposal.captions.map(c=>c[2]),
      ...Object.entries(proposal.posts).map(([k,v])=>k+' · '+v)].filter(Boolean).join('\n');
    $('transcript').textContent=proposal.transcript?tr('Balso pastaba · ','Voice note · ')+proposal.transcript:'';
    $('aiMessage').textContent=(proposal.dropped?proposal.dropped+tr(' paskutiniai klipai netilpo į 3 min ir paliekami tik vaizdui. ',' last clips did not fit in 3 min and are kept for pictures only. '):'')+(proposal.extended?tr('Kad sakiniai nebūtų nukirpti, trukmė padidinta iki ','To keep sentences whole, the length was raised to ')+proposal.length+' s. ':'')+(heardFailed?tr('Kalbos išklausyti nepavyko, montažas pagal kadrus. ','Could not listen to speech; edited from frames. '):'')+(proposal.spoken?tr('Subtitrai sukurti iš kalbos, laikai apytiksliai. ','Subtitles come from speech; timing is approximate. '):'')
      +tr('Patikrinkite pasiūlymą. Pritaikius bus pakeista seka, ištraukos, antraštė, subtitrai ir kanalų tekstai.','Review before replacing order, cuts, title, captions and post text.');
    $('proposal').hidden=false;
  }catch(e){
    $('aiMessage').textContent=signal.aborted?tr('Sustabdyta.','Stopped.'):errors[e.message]||tr('DI nepasiekiamas. Galite montuoti rankiniu būdu.','AI unavailable. You can edit manually.');
  }finally{
    for(const el of $('result').querySelectorAll('button'))el.disabled=false;
    $('approve').disabled=!$('approved').hidden;
    job=null;busy(false);update();
  }
}
$('suggest').onclick=()=>suggest(false);
$('askRevision').onclick=()=>suggest(true);
$('ignoreCut').onclick=hideProposal;
$('includeVoice').onchange=hideProposal;
$('listenSpeech').onchange=()=>{hideProposal();update();};
$('listenLang').onchange=hideProposal;
function rememberCut(){
  beforeCut={ordered:rows.map(r=>({...r})),cutaways:cutaways.map(c=>({...c})),title:$('title').value,length:Number($('length').value),
    captions:subtitles(),posts:Object.fromEntries(Object.entries(postFields).map(([k,v])=>[k,v.value]))};
}
$('useCut').onclick=()=>{
  if(!proposal||job||!info||recording)return;
  rememberCut();
  applyFields(proposal);
  $('undoCut').hidden=false;
  $('go').click();
};
$('undoCut').onclick=()=>{
  if(!beforeCut || job || recording)return;
  if(beforeCut.captionsOnly){
    $('captions').replaceChildren();
    for(const line of beforeCut.captions)addLine(...line);
    edited();
  }else applyFields(beforeCut);
  beforeCut=null;$('undoCut').hidden=true;
};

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
    const date=$('date').value;
    const base=['GI',/^\d{4}-\d{2}-\d{2}$/.test(date)?date:'',info.id].filter(Boolean).join('-');
    if(proxy) exportFile=await makePackage(render,signal,base);
    else {
      const {plan,clips}=selection();
      const dual=vault&&!linked&&mode()==='full',duration=plan.frames/fps;
      const {qualityCheck,passthrough}=await import('./video-render.mjs');
      const make=async quality=>{
        const blob=await render(plan,clips,signal,p=>{
          $('progress').value=p;
          status((quality==='full'?'1080p':'720p')+' · '+Math.floor(100*p)+'%');
        },quality);
        await qualityCheck(blob,plan,quality);
        return blob;
      };
      const preview=dual?await make('light'):null;
      if(preview){
        previewUrl=URL.createObjectURL(preview);
        $('preview').src=previewUrl;
        $('result').hidden=$('preview').hidden=false;
        $('share').hidden=$('decision').hidden=$('save').hidden=true;
        $('watch').textContent=tr('Peržiūra · ruošiamas 1080p įrašas','Preview · preparing 1080p master');
      }
      const original=dual?await passthrough(plan,clips):null;
      const f=original||await make(mode());
      signal.throwIfAborted();
      exportFile=new File([f],base+'-v'+(++revision)+'.mp4',{type:'video/mp4'});
      if(vault&&!linked&&!demoEdit){
        const copy=new File([preview||f],base+'-v'+revision+'-720p.mp4',{type:'video/mp4'});
        const srt=approvedFiles().find(file=>file.name.endsWith('.srt'));
        vault.output(rows,snapshot(),copy,dual?exportFile:null,srt,duration,false);
      }
    }
    signal.throwIfAborted();
    resultUrl=URL.createObjectURL(exportFile);
    $('save').hidden=false;
    $('save').href=resultUrl;
    $('save').download=exportFile.name;
    $('save').textContent=tr('Išsaugoti ','Save ')+(proxy?'ZIP':'MP4');
    $('speechBox').hidden=proxy||!!linked||!desk;
    $('preview').hidden=$('decision').hidden=proxy;
    if(!proxy&&!previewUrl) $('preview').src=resultUrl;
    if(vault&&mode()==='light'){
      $('decision').hidden=true;
      $('save').textContent=tr('Išsaugoti 720p peržiūrą','Save 720p preview');
    }
    $('watch').textContent=proxy?tr('Kopijos ir pastabos paruoštos','Copies and notes ready'):tr('Patikrinkite kadravimą ir garsą','Check framing and sound');
    if(previewUrl){
      $('save').textContent=tr('Išsaugoti 1080p MP4','Save 1080p MP4');
      $('watch').textContent=tr('720p peržiūra · patikrinkite kadrą ir garsą','720p preview · check frame and sound');
    }
    $('share').hidden=!!(vault&&mode()==='light')||!navigator.canShare?.({files:[exportFile]});
    if(vault&&mode()==='light')$('watch').textContent=tr('720p peržiūra. Sklaidai pasirinkite aukštą kokybę.','720p preview. Select high quality to share.');
    $('result').hidden=false;
    status((proxy?tr('Paruošta','Ready'):tr('Peržiūra','Preview')+' · v'+revision)+' · '+(exportFile.size/1e6).toFixed(1)+' MB');
    steps();
    $('result').scrollIntoView({block:'start'});
  } catch(e) {
    resetResult();
    if(signal.aborted) status(tr('Sustabdyta.','Stopped.'));
    else status(errors[e.message]||tr('Nepavyko eksportuoti. Bandykite trumpesnę ištrauką.','Export failed. Try a shorter cut.'),true);
  } finally {
    job=null; busy(false);update();
  }
};
$('speechCancel').onclick=$('spoken').onchange=resetSpeech;
$('speechStart').onclick=async()=>{
  if(!desk || job || linked || recording || mode()==='proxy'|| !exportFile)return;
  const controller=job=new AbortController(),signal=controller.signal;
  const file=exportFile;
  resetSpeech();busy(true);$('preview').pause();
  $('spoken').disabled=true;
  const buttons=Array.from($('result').querySelectorAll('button:not(:disabled)'));
  for(const button of buttons)button.disabled=true;
  const msg=$('speechStatus');
  try{
    msg.textContent=tr('Tikrinamas ryšys su DI…','Checking AI connection…');
    const ready=await desk.suggest({check:true},signal);
    signal.throwIfAborted();check(ready?.ready===true,'unavailable');
    const seconds=selection().plan.frames/fps;
    check(seconds<=60,'speechLong');
    const {speechSample,timedLines}=await import('./video-speech.mjs');
    msg.textContent=tr('Ruošiamas peržiūros garsas…','Preparing preview audio…');
    const {pcm16,timing}=await speechSample(file,seconds,signal);
    signal.throwIfAborted();check(file===exportFile,'session');
    msg.textContent=tr('Atpažįstama kalba · ','Transcribing · ')+(pcm16.length/1e6).toFixed(2)+' MB';
    const answer=await desk.suggest({operation:'speech',language:$('spoken').value,pcm16},signal);
    signal.throwIfAborted();check(file===exportFile,'session');
    const lines=timedLines(answer?.result?.text,timing,seconds);
    draft(rows,Number($('length').value),$('title').value,lines);
    speechLines=lines;
    $('speechDraft').textContent=lines.map(([a,b,text])=>a.toFixed(1)+'–'+b.toFixed(1)+' s · '+text).join('\n');
    msg.textContent=tr('Patikrinkite nuorašą ir apytikslius laikus.','Check transcript and approximate times.');
    $('speechOffer').hidden=false;
  }catch(e){
    msg.textContent=signal.aborted?tr('Sustabdyta.','Stopped.'):errors[e.message]||tr('Kalbos atpažinti nepavyko.','Could not transcribe.');
  }finally{
    for(const button of buttons)button.disabled=false;
    $('spoken').disabled=false;
    job=null;busy(false);update();
  }
};
$('speechUse').onclick=()=>{
  if(job || !speechLines || !exportFile || linked || recording)return;
  const lines=speechLines;
  rememberCut();beforeCut.captionsOnly=true;
  $('captions').replaceChildren();
  for(const line of lines)addLine(...line);
  $('subtitles').open=true;edited();
  $('undoCut').hidden=false;
  $('subtitles').scrollIntoView({block:'start'});
};
$('share').onclick=async()=>{
  try { await navigator.share({files:[exportFile]}); }
  catch(e) {if(e.name!=='AbortError') status(tr('Išsaugokite failą.','Save the file.'),true);}
};
function approvedFiles(){
  return handoff(exportFile,Object.fromEntries(Object.entries(postFields).map(([k,el])=>[k,el.value])),selection().plan.captions);
}
function downloadKit(files){
  // Make a ZIP only when multi-file sharing isn't supported, never on approval.
  const movie=exportFile,version=approvalNumber;
  if(movie.size>100000000)return;
  const inputs=files.map(async f=>[f.name,new Uint8Array(await f.arrayBuffer())]);
  return Promise.all(inputs).then(entries=>{
    if(movie!==exportFile || version!==approvalNumber || $('approved').hidden)return;
    const blob=new Blob([window.fflate.zipSync(Object.fromEntries(entries),{level:0})],{type:'application/zip'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);a.download=movie.name.replace(/mp4$/,'zip');
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  });
}
$('sendSet').onclick=async()=>{
  if(job || !exportFile || linked || $('approved').hidden || $('handoff').hidden)return;
  const files=approvedFiles();
  try{
    if(navigator.canShare?.({files}))await navigator.share({files});
    else await downloadKit(files);
  }catch(e){
    if(e.name!=='AbortError')$('setHint').textContent=tr('Perduoti nepavyko. Išsaugokite MP4 atskirai.','Could not share. Save the MP4 separately.');
  }
};
$('approve').onclick=()=>{
  if(!exportFile||mode()==='proxy'||(vault&&mode()==='light')) return;
  resetSpeech();$('speechBox').open=false;
  $('approved').textContent=tr('Patvirtinta šiame įrenginyje · v','Approved on this device · v')+revision+tr(' · nepaskelbta',' · not published');
  $('approved').hidden=false;
  vault?.approve();
  $('approve').disabled=true;
  $('review').hidden=true;
  steps();
  if(!linked){
    const files=approvedFiles(),share=navigator.canShare?.({files});
    $('handoff').hidden=files.length<2 || (!share && exportFile.size>100000000);
    $('sendSet').textContent=share?tr('Dalytis patvirtintu rinkiniu','Share approved files'):tr('Atsisiųsti patvirtintą rinkinį · ZIP','Download approved ZIP');
    $('setHint').textContent=files.map(f=>f===exportFile?'MP4':f.name.endsWith('.srt')?'SRT':f.name.slice(exportFile.name.length-3,-4)).join(' · ');
  }
};
$('revise').onclick=()=>{
  resetSpeech();$('speechBox').open=false;
  $('preview').pause();
  noteTime=Math.floor($('preview').currentTime*10)/10;
  noteAt=noteTime.toFixed(1)+' s';
  $('useCaption').hidden=!!linked;
  revokeApproval();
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
  job?.abort();stopNote();endNote();clearText();pending=null;
  $('versions').replaceChildren();$('projectMsg').textContent='';
  $('topic').value=$('title').value=$('files').value='';
  clearFiles();
});
window.addEventListener('pageshow',e=>{if(e.persisted) loadLink();});
window.addEventListener('hashchange',()=>job||recording?location.reload():loadLink());
loadLink();
