import {planFromLink, readPlan, bindOriginals, fps} from './video-plan.mjs';
const $ = id => document.getElementById(id);
let en = false;
try { en = localStorage.getItem('gi-language-v1') === 'en'; } catch {}
const tr = (lt,english) => en ? english : lt;
if (en) {
  document.documentElement.lang='en';
  const labels = {back:'← GI team',heading:'Edit from originals',intro:'Clips stay on this device. Keep this window open during export.',
    ready:'Open your edit link',planLabel:'Enter a plan manually',fileLabel:'Select the originals',go:'Create MP4',stop:'Stop',
    hint:'MOV or MP4 · SDR · at least 1080p. Frames will be centre-cropped to 9∶16. Do not select preview copies.',
    watch:'Check framing and sound',share:'Share',save:'Save MP4',
    limit:'Beta · 1080 × 1920 · 30 fps · up to 60 s. Closing this window discards the project.'};
  for (const [id,label] of Object.entries(labels)) $(id).textContent=label;
}
const errors = {
  files:tr('Pasirinkite tik plane nurodytus originalus.','Select exactly the originals named in the plan.'),
  duplicate:tr('Keli originalai tuo pačiu vardu. Patikrinkite failus.','Ambiguous filenames. Check your originals.'),
  proxy:tr('Pasirinkta peržiūros kopija. Reikia originalo.','Select the original instead of a preview.'),
  name:tr('Patikrinkite MOV arba MP4 failų vardus.','Check the MOV or MP4 filenames.'),
  duration:tr('Įrašo trukmė nesutampa su planu.','Recording length differs from the plan.'),
  length:tr('Riba – 60 s vaizdo įrašui ir 15 s istorijai.','Limit of 60 s per reel and 15 s per story.'),
  small:tr('Reikia bent 1080p originalo.','Use an original of at least 1080p.'),
  hdr:tr('HDR įrašams dar reikia spalvų pritaikymo.','HDR footage still requires tone mapping.'),
  time:tr('Patikrinkite ištraukų ir subtitrų laiką.','Check the cut and caption times.'),
  codec:tr('Ši naršyklė negali perskaityti įrašo arba sukurti H.264 vaizdo.','This browser cannot decode the clip or create H.264 video.'),
  audio:tr('Reikia vienodo AAC garso visuose klipuose arba visų klipų be garso.','Use matching AAC tracks on all clips or all silent clips.'),
  caption:tr('Sutrumpinkite tekstą ekrane.','Shorten the on-screen text.'),
  plan:tr('Patikrinkite GI Video v1 montažo planą.','Check the GI Video v1 edit plan.')
};
let job, url, file;
function status(message='',error=false) {
  $('status').textContent=message;
  $('status').dataset.error=error ? 'yes' : 'no';
}
function reset() {
  $('result').hidden=true;
  $('preview').pause();
  $('preview').removeAttribute('src');
  $('preview').load();
  $('save').removeAttribute('href');
  if (url) URL.revokeObjectURL(url);
  url=file=null;
}
function prepare() {
  reset();
  $('go').disabled=true;
  $('brief').textContent='';
  status();
  if (!$('plan').value.trim()) return;
  try {
    const plan=readPlan($('plan').value);
    const display = [...new Set(JSON.parse($('plan').value).clips.map(c=>c.file.replace(/^gi-proxy-/i,'').replace(/\.(mov|mp4|m4v)$/i,'')))];
    $('brief').textContent=[plan.title,(plan.frames/fps).toFixed(1)+' s',display.join(', ')].filter(Boolean).join(' · ');
    if (!$('files').files.length) return;
    const clips=bindOriginals(plan,$('files').files);
    $('go').disabled=false;
    return {plan,clips};
  } catch (e) { status(errors[e.message] || errors.plan,true); }
}
function loadLink() {
  $('files').value=$('plan').value='';
  $('manual').hidden=false;
  $('manual').open=false;
  prepare();
  try {
    $('plan').value=planFromLink(location.hash);
    $('manual').hidden=!!$('plan').value;
    $('ready').textContent=$('plan').value ? tr('Montažas paruoštas','Edit loaded') :
      tr('Atverkite gautą montažo nuorodą','Open your edit link');
    prepare();
  } catch {
    $('ready').textContent=tr('Nepavyko atverti plano','Cannot open plan');
    status(tr('Patikrinkite, ar nuoroda visa.','Check that the link is complete.'),true);
  }
}
window.addEventListener('hashchange',()=>job ? location.reload() : loadLink());
window.addEventListener('pageshow',e=>{ if(e.persisted) loadLink(); });
loadLink();
$('plan').oninput=prepare;
$('files').onchange=prepare;
$('stop').onclick=()=>job?.abort();
$('go').onclick=async()=>{
  if (job) return;
  const data=prepare();
  if (!data) return;
  job=new AbortController();
  $('go').hidden=$('files').disabled=$('plan').disabled=true;
  $('progress').hidden=$('stop').hidden=false;
  $('progress').value=0;
  status(tr('Tikrinami originalai…','Checking originals…'));
  try {
    const {render}=await import('./video-render.mjs');
    file=await render(data.plan,data.clips,job.signal,p=>{
      $('progress').value=p;
      status(tr('Kuriamas vaizdo įrašas','Exporting')+' · '+Math.floor(100*p)+'%');
    });
    job.signal.throwIfAborted();
    url=URL.createObjectURL(file);
    $('preview').src=$('save').href=url;
    $('share').hidden=!navigator.canShare?.({files:[file]});
    $('result').hidden=false;
    status(tr('Paruošta peržiūrai','Ready for review')+' · '+(file.size/1e6).toFixed(1)+' MB');
  } catch(e) {
    reset();
    if (job.signal.aborted) status(tr('Sustabdyta.','Stopped.'));
    else status(errors[e.message] || tr('Nepavyko eksportuoti. Bandykite trumpesnę ištrauką.','Export failed. Try a shorter cut.'),true);
  } finally {
    job=null;
    $('go').hidden=$('files').disabled=$('plan').disabled=false;
    $('progress').hidden=$('stop').hidden=true;
  }
};
$('share').onclick=async()=>{
  try { await navigator.share({files:[file]}); }
  catch(e) { if (e.name!=='AbortError') status(tr('Išsaugokite MP4 failą.','Save the MP4 file.'),true); }
};
window.addEventListener('pagehide',()=>{
  job?.abort();
  reset();
  $('files').value=$('plan').value=$('brief').textContent='';
  $('go').disabled=true;
  status();
});
