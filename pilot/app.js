(() => {
  'use strict';
  // Translate only application-owned labels; names, descriptions and API values stay unchanged.
  const tr=(text,params={})=>window.giI18n?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(match,key)=>Object.hasOwn(params,key)?String(params[key]):match);
  const displayLocale=()=>window.giI18n?.locale()||'lt-LT';
  const URL = 'https://mkhxokzuietqgjdpkcqq.supabase.co';
  const KEY = 'sb_publishable_VndeTSWHdWbtJXzNEBZDPg_KGX6eru1';
  const $ = id => document.getElementById(id);
  let pendingReceiptLink=location.hash.startsWith('#kvitas/');
  window.addEventListener('hashchange',()=>{
    if(!location.hash.startsWith('#kvitas/'))return;
    if(currentUser && approved() && !$('realCasesNav').hidden){openPanel('realCases');void realCases.open();}
    else pendingReceiptLink=true;
  });
  const statusNames = {
    proposed:tr('Laukia patvirtinimo'), pool:tr('Užduočių fonde'), assigned:tr('Paskirta'),
    accepted:tr('Priimta'), in_progress:tr('Vykdoma'), submitted:tr('Rezultatas pateiktas'),
    returned:tr('Grąžinta'), approved:tr('Patvirtinta'), cancelled:tr('Atšaukta')
  };
  const roleNames = {
    pending:tr('Laukia patvirtinimo'),candidate:tr('Kandidatas'),volunteer:tr('Savanoris'),coordinator:tr('Koordinatorius'),admin:tr('Administratorius')
  };
  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const client = window.supabase && window.supabase.createClient(URL, KEY, {
    auth:{autoRefreshToken:true,persistSession:true,detectSessionInUrl:true}
  });
  let currentUser = null, profile = null, members = [], tasks = [], agentProposals = [], feedback = [], workLogs = [], incidents = [], memberEmails = {}, loading = false, activePanel = 'tasks';
  let closeVideoDesk,pendingVideoLink=new URLSearchParams(location.search).get('video')==='v4';
  $('openVideoDesk')?.addEventListener('click',async event=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||!currentUser||!staff())return;
    event.preventDefault();
    try{
      const {openDesk}=await import('./video-desk.mjs');
      closeVideoDesk?.();
      closeVideoDesk=openDesk(client,()=>staff()?currentUser?.id:null,document.documentElement.lang==='en');
    }catch{location.assign('./video.html');}
  });
  let memberAccessStates=null,assignmentAvailability=null;
  const memberAssignable=id=>assignmentAvailability?.[id]===true;
  let authMode = 'login', passwordRecovery = false, mutationInFlight=false, toastTimer=null, timeOwnTasks=[];
  let ownProfileName=null,ownProfileNameOwner=null,ownProfileNameRevision=0,ownProfileNameSaving=false;
  // Only a short-lived, non-authoritative UI reminder in this browser tab.
  // Verification and access are ALWAYS decided by Supabase Auth and database roles.
  const SIGNUP_WAITING_KEY = 'gi-pilot-signup-waiting-v1';
  function loadSignupWaiting() {
    try {
      const item=JSON.parse(window.sessionStorage.getItem(SIGNUP_WAITING_KEY)||'null');
      if(item && typeof item.email==='string' && Number.isFinite(item.at)
        && Date.now()-item.at>=0 && Date.now()-item.at<3600000) return item;
    } catch {}
    try {window.sessionStorage.removeItem(SIGNUP_WAITING_KEY)} catch {}
    return null;
  }
  let signupWaiting=loadSignupWaiting();
  function rememberSignupWaiting(email) {
    signupWaiting={email,at:Date.now()};
    try {window.sessionStorage.setItem(SIGNUP_WAITING_KEY,JSON.stringify(signupWaiting))} catch {}
    updateAccountSwitcher();
  }
  function clearSignupWaiting() {
    signupWaiting=null;
    try {window.sessionStorage.removeItem(SIGNUP_WAITING_KEY)} catch {}
    updateAccountSwitcher();
  }
  function showSignupWaiting() {
    const show=authMode==='signup' && !!signupWaiting;
    $('signupWaiting').hidden=!show;
    $('authForm').hidden=show;
    $('signupWaitingEmail').textContent=show?signupWaiting.email:'';
    if(show)$('signupWaitingStatus').textContent=tr('Laiško užklausa priimta. Laukiama, kol atidarysite patvirtinimo nuorodą.');
    updateOtpButton();
    updateAccountSwitcher();
  }
  // Browser-side convenience only; Supabase rate limits must also remain enabled.
  const OTP_COOLDOWN_MS = 120000;
  const OTP_COOLDOWN_KEY = 'gi-pilot-confirmation-email-until';
  let inMemoryOtpCooldownUntil = 0;
  let otpRequestInFlight = false;
  function otpCooldownUntil() {
    try {
      return Math.max(inMemoryOtpCooldownUntil,
        Number(window.localStorage.getItem(OTP_COOLDOWN_KEY)) || 0);
    } catch {
      return inMemoryOtpCooldownUntil;
    }
  }
  function otpRemainingSeconds() {
    return Math.max(0,Math.ceil((otpCooldownUntil()-Date.now())/1000));
  }
  function setOtpCooldown() {
    const until=Date.now()+OTP_COOLDOWN_MS;
    inMemoryOtpCooldownUntil=until;
    try { window.localStorage.setItem(OTP_COOLDOWN_KEY,String(until)); } catch {}
    updateOtpButton();
    return until;
  }
  function clearOtpCooldownIfOwned(until) {
    if(inMemoryOtpCooldownUntil===until)inMemoryOtpCooldownUntil=0;
    try {
      if(Number(window.localStorage.getItem(OTP_COOLDOWN_KEY))===until)
        window.localStorage.removeItem(OTP_COOLDOWN_KEY);
    } catch {}
    updateOtpButton();
  }
  function updateOtpButton() {
    const remaining=otpRemainingSeconds();
    const status=$('signupSendStatus');
    status.hidden=authMode!=='signup'||!!signupWaiting;
    if(authMode!=='signup')return;
    $('authSubmit').disabled=otpRequestInFlight||remaining>0;
    $('authSubmit').textContent=otpRequestInFlight?tr('Siunčiama...')
      :remaining>0?tr('Siųsti dar kartą po ')+remaining+' s':tr('Registruotis');
    const resend=$('resendSignupEmail');
    resend.disabled=otpRequestInFlight||remaining>0;
    resend.textContent=remaining>0?tr('Siųsti naują laišką po ')+remaining+' s':tr('Siųsti naują laišką');
    status.textContent=remaining>0
      ?tr('Pakartotinai siųsti galėsite po 2 minučių nuo paskutinio bandymo.')
      :tr('Prieš siųsdami įsitikinkite, kad abu el. pašto adresai teisingi.');
  }

  const TASK_PAGE_SIZE = 50;
  let taskCursor = null, hasMoreTasks = false, taskFilter = 'all', memberSearchTerm = '';
  let ownerLookupRevision=0, ownerLookupTimer=null, selectedOwnerLabel=null;
  let memberReturn=null;

  let nomination=null, projectDefaults=null;
  let refreshFinished=Promise.resolve();
  const expiredSession=error=>['PGRST301','PGRST303','session_not_found'].includes(error?.code)
    || /JWT expired|token has expired|invalid JWT/i.test(error?.message||'');
  function endExpiredSession(){
    showLoggedOut();
    selectAuthMode('login');
    notice(tr('Prisijungimo laikas baigėsi. Prisijunkite iš naujo.'),true);
    client.auth.signOut({scope:'local'}).catch(()=>{});
  }
  const FEEDBACK_PAGE_SIZE=60;
  let feedbackNewRows=[],feedbackNewCount=null,feedbackPage=0,feedbackPageBusy=false,feedbackPageRevision=0;
  let feedbackGroups=[],cases=[],documents=[],documentRequest=null,caseRequest=new Map();
  const taskHistoryCache=new Map();
  const taskHistoryRequests=new Set();
  const taskEventLabels={create:tr('Sukurta'),agent_propose:tr('DI pasiūlymas'),propose:tr('Pasiūlyta'),
    publish:tr('Paskelbta fonde'),assign:tr('Priskirta'),claim:tr('Pasiimta'),accept:tr('Priimta'),
    decline:tr('Atsisakyta'),unassign:tr('Paskyrimas atšauktas'),start:tr('Pradėta'),
    submit:tr('Pateiktas rezultatas'),approve:tr('Patvirtinta'),return:tr('Grąžinta taisyti'),
    set_due:tr('Terminas nustatytas'),clear_due:tr('Terminas pašalintas'),
    time_approve:tr('Laikas patvirtintas'),time_return:tr('Laikas grąžintas'),archive:tr('Archyvuota'),restore:tr('Atkurta iš archyvo'),cancel:tr('Užduotis atšaukta')};
  const canWriteDocuments=()=>staff() || (profile?.role==='volunteer' && profile.can_prepare_documents);
  let reviewableLogs=new Set(), timeTotals={submitted:0,approved:0};
  let searchText='', ownerFilter='', dueFilter='all';
  let lifecycleSelecting=false,lifecycleRetry=null;
  const lifecycleSelected=new Set();
  const taskLocked=t=>!!t.archived_at||t.status==='cancelled';
  let proposalRef=null, timeRequest=null;
  let lastControl=null;
  document.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(b&&!b.closest('#decision'))lastControl=b;
  },true);
  document.addEventListener('submit',event=>{
    if(event.submitter&&!event.target.closest('#decision'))lastControl=event.submitter;
  },true);
  function busy(button,label){
    if(!button)return ()=>{};
    const text=button.textContent,disabled=button.disabled;
    button.disabled=true;button.setAttribute('aria-busy','true');button.textContent=label;
    return ()=>{button.textContent=text;button.disabled=disabled;button.removeAttribute('aria-busy');};
  }
  function ask(message,options={}){
    const dialog=$('decision'),entry=options.input===true;
    if(dialog.open)return Promise.resolve(null);
    const action=options.action||lastControl?.textContent.trim()||tr('Patvirtinti');
    $('decisionTitle').textContent=action;
    $('decisionText').textContent=message;
    $('decisionField').hidden=!entry;
    $('decisionInput').value=options.value||'';
    $('decisionInput').required=entry;
    $('decisionSubmit').textContent=action;dialog.returnValue='cancel';
    return new Promise(resolve=>{
      dialog.addEventListener('close',()=>resolve(dialog.returnValue==='accept'?(entry?$('decisionInput').value:true):null),{once:true});
      dialog.showModal();
      if(entry)$('decisionInput').focus();else dialog.querySelector('[value=cancel]').focus();
    });
  }
  async function copyText(value,label){
    try{await navigator.clipboard.writeText(value);return true;}
    catch{await ask(tr('Pažymėkite ir nukopijuokite tekstą.'),{action:label,input:true,value});return false;}
  }
  function showTaskToastLink(id){
    // Visible only after a confirmed server mutation; no additional privileges.
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))return;
    const host=$('actionToast');
    if(host.hidden||host.classList.contains('error'))return;
    const url=new window.URL(location.pathname,location.origin);
    url.searchParams.set('task',id);
    const a=document.createElement('a');
    a.href=url.href;a.dataset.thread='task';a.dataset.key=id;
    a.textContent=tr('Atverti užduotį');
    host.append(document.createTextNode(' · '),a);
    if(toastTimer)clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>{host.hidden=true;toastTimer=null;},11000);
  }
  function notice(msg, error = false) {
    const el = $('notice');
    $('workspaceRetry').hidden=true;
    if(!msg) {el.hidden = true; return;}
    el.textContent = msg;
    el.classList.toggle('error', !!error);
    el.hidden = false;
  }
  function recoverWorkspace(error){
    const message=navigator.onLine===false
      ?tr('Šiuo metu nėra interneto ryšio. Prisijunkite ir paspauskite „Bandyti dar kartą“.')
      :error?.accessCheck===true?tr('Nepavyko patikrinti paskyros prieigos. Paspauskite „Bandyti dar kartą“.')
      :tr('Duomenų paslauga laikinai neatsakė. Paspauskite „Bandyti dar kartą“.');
    notice(message,true);
    $('workspaceRetry').hidden=false;
  }
  function toast(msg,error=false){
    const el=$('actionToast');
    if(toastTimer)clearTimeout(toastTimer);
    el.textContent=msg;
    el.classList.toggle('error',!!error);
    el.hidden=false;
    toastTimer=setTimeout(()=>{el.hidden=true;toastTimer=null;},6500);
  }
  const staff = () => ['coordinator','admin'].includes(profile?.role);
  const admin = () => profile?.role === 'admin';
  const approved = () => ['candidate','volunteer','coordinator','admin'].includes(profile?.role);
  const personName = p => (p?.display_name || tr('Naudotojas ') + String(p?.id || '').slice(0,8)).trim();
  function updateAccountSwitcher() {
    const email=currentUser?.email || signupWaiting?.email || '';
    $('accountSwitchBar').hidden=!(email || passwordRecovery);
    $('accountSwitchLabel').textContent=email?tr('Paskyra: ')+email:tr('Slaptažodžio keitimas');
    $('switchAccount').textContent=currentUser?tr('Atsijungti'):tr('Kita paskyra');
  }
  function clearOwnProfileName(){
    ownProfileNameRevision++;
    ownProfileName=null;ownProfileNameOwner=null;ownProfileNameSaving=false;
    $('profileNameDialog').close();$('profileNameForm').reset();
    $('profileFullName').setCustomValidity('');
    $('profileFullName').disabled=false;$('profileNameClose').disabled=false;
    $('profileNameSave').disabled=false;$('profileNameSave').textContent=tr('Išsaugoti');
    $('profileNameSave').removeAttribute('aria-busy');
    $('profileNameStatus').textContent='';
    $('editProfileName').hidden=true;$('profileNameReminder').hidden=true;
  }
  function syncOwnProfileNameControls(){
    const available=!!currentUser&&profile?.registration_state==='active'&&!passwordRecovery;
    $('editProfileName').hidden=!available;
    $('profileNameReminder').hidden=!(available&&ownProfileNameOwner===currentUser.id&&ownProfileName?.needs_completion===true);
    if(!available)$('profileNameDialog').close();
  }
  async function refreshOwnProfileName(force=false){
    syncOwnProfileNameControls();
    if(!currentUser||profile?.registration_state!=='active'||passwordRecovery)return null;
    const actor=currentUser.id;
    if(!force&&$('profileNameDialog').open)return ownProfileNameOwner===actor?ownProfileName:null;
    if(!force&&ownProfileNameOwner===actor&&ownProfileName)return ownProfileName;
    const revision=++ownProfileNameRevision;
    try{
      const {data,error}=await client.rpc('gi_my_profile_name');
      if(actor!==currentUser?.id||revision!==ownProfileNameRevision)return null;
      if(error)throw error;
      if(!data||typeof data.full_name!=='string'||typeof data.needs_completion!=='boolean')
        throw Error(tr('Nepavyko gauti paskyros duomenų.'));
      ownProfileName=data;ownProfileNameOwner=actor;syncOwnProfileNameControls();
      return data;
    }catch(error){
      if(actor!==currentUser?.id||revision!==ownProfileNameRevision)return null;
      if(expiredSession(error)){endExpiredSession();return null;}
      if($('profileNameDialog').open){
        $('profileNameStatus').textContent=tr('Nepavyko įkelti duomenų. Patikrinkite ryšį ir bandykite dar kartą.');
        $('profileNameRetry').hidden=false;
      }
      return null;
    }
  }
  async function openOwnProfileName(){
    if(!currentUser||profile?.registration_state!=='active'||passwordRecovery||ownProfileNameSaving)return;
    const actor=currentUser.id;
    $('profileNameForm').reset();$('profileFullName').setCustomValidity('');
    $('profileFullName').disabled=true;$('profileNameSave').disabled=true;
    $('profileNameRetry').hidden=true;$('profileNameStatus').textContent=tr('Įkeliama…');
    if(!$('profileNameDialog').open)$('profileNameDialog').showModal();
    const data=await refreshOwnProfileName(true);
    if(!data||actor!==currentUser?.id||!$('profileNameDialog').open)return;
    $('profileFullName').value=data.full_name;
    $('profileFullName').disabled=false;$('profileNameSave').disabled=false;
    $('profileNameStatus').textContent=data.needs_completion?tr('Įrašykite pilną vardą ir pavardę, be trumpinių.'):'';
    $('profileFullName').focus();
  }
  function checkFullNameField(input){
    const result=window.giProfileName?.validate(input.value)
      ||{valid:false,error:tr('Nepavyko patikrinti vardo. Atnaujinkite programėlę.')};
    input.setCustomValidity(result.valid?'':result.error);
    if(!result.valid){input.reportValidity();input.focus();}
    return result;
  }
  const incidentCategoryLabel={cutting:tr('Kirtimai'),timber_truck:tr('Medienos vežimas'),pollution:tr('Tarša'),tree_damage:tr('Medžių pažeidimai'),waste:tr('Atliekos'),other:tr('Kita'),unknown:tr('Nežinau')};
  const thread=window.giTeamThread({client,user:()=>currentUser,isStaff:staff,role:()=>profile?.role,html:escapeHTML,
    when:value=>window.giDeadlines.display(value),statuses:statusNames,actions:taskEventLabels,
    categories:incidentCategoryLabel,busy,ask,copyText,refresh:refreshWorkspace,peopleOptions:incidentPeopleOptions,incidentTaskDetails,showMap:(points,title)=>incidentLocation.openThreadView(points,title),closeMap:()=>incidentLocation.closeView()});
  const incidentLocation=window.giIncidentLocation();
  const navigation=window.giWorkspaceNavigation({client,root:$('workspaceNav'),user:()=>currentUser,
    role:()=>profile?.role,isApproved:approved,feedbackPendingCount:()=>staff()?feedbackNewCount:0});
  let mapWorkspacePoints=[],mapTaskRequest=null;
  // A missing optional case module must never prevent login or expose case data.
  const realCases=typeof window.giRealCases==='function'&&$('realCasesSection')
    ?window.giRealCases({client,apiUrl:URL,publishableKey:KEY,user:()=>currentUser,isStaff:staff,volunteers:()=>members.filter(p=>p.role==='volunteer'&&memberAssignable(p.id)),root:$('realCasesSection'),onExpensesChanged:()=>navigation.refresh(),pickMap:(points,done)=>incidentLocation.openPicker(points,done),showMap:(points,title)=>incidentLocation.openView(points,title),closeMap:()=>{
      // Case-panel cleanup must not dismiss a viewer owned by the open thread.
      if(!incidentLocation.isThreadView())incidentLocation.closeView();
    }})
    :{clear(){ $('realCasesSection')?.replaceChildren(); },gate:async()=>false,open:async()=>{},refresh:async()=>{}};
  window.giI18n?.addDraftCheck(()=>!!realCases.hasDraft?.()||mapWorkspacePoints.length>0||!!incidentLocation.hasDraft?.());
  const teamHours=window.giTeamHours?.create&&$('teamHoursPanel')
    ?window.giTeamHours.create({client,root:$('teamHoursPanel'),user:()=>currentUser,isStaff:staff})
    :{open(){},refresh(){},invalidate(){},clear(){}};
  let signInFlight=null, feedbackSending=false, feedbackRetry=null, savedMapSeq=0;
  const feedbackImages=window.giFeedbackAttachments;
  let feedbackAttachmentAvailable=false,feedbackAttachmentOwner=null,feedbackImageSeq=0,feedbackSubmitEpoch=0;
  function syncFeedbackImageFields(){
    for(const formId of ['feedbackForm','quickFeedbackForm']){
      const field=$(formId).querySelector('.feedback-image-field');
      if(!field)continue;
      const input=field.querySelector('input'),remove=field.querySelector('[data-feedback-image-clear]');
      const selected=!!input.files?.length;
      field.hidden=!feedbackAttachmentAvailable&&!selected;
      input.disabled=!feedbackAttachmentAvailable||feedbackSending;
      if(remove){remove.hidden=!selected;remove.disabled=feedbackSending;}
    }
  }
  function clearFeedbackImage(){
    feedbackImageSeq++;
    if($('feedbackImageDialog')?.open)$('feedbackImageDialog').close();
    $('feedbackImagePreview')?.removeAttribute('src');
    if($('feedbackImagePreview'))$('feedbackImagePreview').hidden=true;
    if($('feedbackImageStatus'))$('feedbackImageStatus').textContent='';
  }
  async function loadFeedbackImageCapability(actor){
    if(!feedbackImages||feedbackAttachmentOwner===actor)return;
    const status=await feedbackImages.checkAvailability(client,{isCurrent:()=>currentUser?.id===actor&&approved()});
    if(currentUser?.id!==actor)return;
    feedbackAttachmentAvailable=status.available;
    // Recheck missing/unavailable capability on a later workspace refresh so an
    // already-open client can discover the completed migration without sign-out.
    feedbackAttachmentOwner=status.available?actor:null;
    syncFeedbackImageFields();
  }
  const feedbackImageButton=path=>feedbackImages?.isPath(path)
    ?'<button type="button" class="outline feedback-image-open" data-feedback-image="'+escapeHTML(path)+tr('">Rodyti paveikslėlį</button>'):'';
  // Signing URLs are requested only after the director taps a specific contract.
  let contractEpoch=0,contractOwner='',contractAt=0,contractBusy=false;
  let pendingContracts=new URLSearchParams(location.search).get('sutartys')==='1';
  const contractsAllowed=()=>!!currentUser&&admin()&&profile?.registration_state==='active'&&currentUser.id===profile.id&&!passwordRecovery;
  function clearContracts(){
    contractEpoch++;contractOwner='';contractAt=0;contractBusy=false;
    if(!$('contractDesk'))return;
    $('contractDesk').hidden=true;$('contractItems').replaceChildren();$('contractInfo').textContent='';
    $('contractReload').disabled=false;
    $('contractArchive').hidden=true;$('contractArchive').removeAttribute('href');
  }
  async function contractRequest(action,id=0){
    const owner=currentUser?.id;
    if(!contractsAllowed())throw Error('access');
    const {data,error}=await client.functions.invoke('gi-contracts',{body:{action,id}});
    if(error||!contractsAllowed()||currentUser.id!==owner||!/^\d{10}\.[0-9a-f]{48}\.[0-9a-f]{64}$/.test(data?.pass||''))throw Error('access');
    const response=await fetch('https://giriuinspekcija.lt/wp-json/gi-parama/v1/team',{
      method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      body:new URLSearchParams({op:action,doc:String(id),pass:data.pass}),
      signal:AbortSignal.timeout?.(45000)
    });
    if(!response.ok||!contractsAllowed()||currentUser.id!==owner)throw Error('request');
    return response.json();
  }
  function drawContracts(items){
    const list=$('contractItems');list.replaceChildren();
    const priority=['ready','review','pending','done','closed'];
    const labels={ready:tr('Laukia jūsų parašo'),review:tr('Reikia patikrinti'),pending:tr('Laukiama rėmėjo parašo'),done:tr('Abu pasirašė. PDF perduotas siųsti.'),closed:tr('Pasirašymas uždarytas')};
    const history=document.createElement('details'),title=document.createElement('summary');
    title.textContent=tr('Užbaigtos ir uždarytos sutartys');history.append(title);
    for(const entry of items.sort((a,b)=>priority.indexOf(a.stage)-priority.indexOf(b.stage)||b.id-a.id)){
      if(!priority.includes(entry.stage)||!Number.isSafeInteger(entry.id)||!Number.isSafeInteger(entry.cents)||!/^GI-PS-\d{4}-\d{2}-\d{2}-\d+$/.test(entry.number))continue;
      const row=document.createElement('article'),text=document.createElement('div'),id=document.createElement('span'),amount=document.createElement('strong'),state=document.createElement('span');
      row.dataset.step=entry.stage;id.textContent=entry.number;
      amount.textContent=new Intl.NumberFormat(displayLocale(),{style:'currency',currency:'EUR'}).format(entry.cents/100);
      state.textContent=entry.stage==='review'&&displayLocale().startsWith('lt')?entry.detail:labels[entry.stage];
      text.append(id,amount,state);row.append(text);
      if(entry.stage==='done'||entry.stage==='closed'){history.append(row);continue;}
      const btn=document.createElement('button');btn.type='button';
      const open=entry.stage==='ready';
      btn.textContent=open?tr('Peržiūrėti ir pasirašyti'):tr('Tikrinti būseną');
      if(!open)btn.className='outline';
      btn.addEventListener('click',()=>void loadContracts(open?'open':'refresh',entry.id));
      row.append(btn);list.append(row);
    }
    if(history.children.length>1)list.append(history);
  }
  async function loadContracts(action='list',id=0){
    if(!contractsAllowed()||activePanel!=='documents'||!$('contractDesk')||contractBusy)return;
    const owner=currentUser.id,seq=++contractEpoch;
    const valid=()=>seq===contractEpoch&&owner===currentUser?.id&&contractsAllowed()&&activePanel==='documents';
    contractOwner=owner;contractBusy=true;$('contractDesk').hidden=false;
    const status=$('contractInfo'),setBusy=v=>$('contractDesk').querySelectorAll('button').forEach(b=>b.disabled=v);
    setBusy(true);status.textContent=action==='open'?tr('Atveriama sutartis…'):tr('Tikrinamos sutartys…');
    try{
      let data=await contractRequest(action,id);
      if(!valid())return;
      if(action==='open'){
        if(!/^https:\/\/api\.elpako\.(lt|eu)\/gw\/v1\/signing\/[a-zA-Z0-9_-]{16,128}\?access_token=[a-zA-Z0-9_-]{16,128}$/.test(data?.url))throw Error('destination');
        contractAt=0;location.assign(data.url);return;
      }
      if(action==='refresh')data=await contractRequest('list');
      if(!valid())return;
      if(!Array.isArray(data?.items))throw Error('list');
      drawContracts(data.items);contractAt=Date.now();
      const archive=$('contractArchive');
      archive.hidden=!/^[A-Za-z0-9_-]{20,100}$/.test(data.archive||'');
      if(!archive.hidden)archive.href='https://drive.google.com/drive/folders/'+data.archive+'?authuser=info%40giriuinspekcija.lt';
      else archive.removeAttribute('href');
      status.textContent=!data.enabled?tr('Naujų sutarčių pasirašymas laikinai išjungtas.'):
        data.items.some(x=>x.stage==='ready')?tr('Prieš pasirašydami patikrinkite sumą, rekvizitus ir atstovo įgaliojimus.'):tr('Šiuo metu jūsų parašo nelaukia nė viena sutartis.');
    }catch{
      if(valid()){
        $('contractItems').replaceChildren();contractAt=0;
        status.textContent=tr('Nepavyko gauti sutarčių. Atnaujinkite sąrašą arba naudokite GI paštu gautą kvietimą.');
      }
    }finally{if(seq===contractEpoch){setBusy(false);contractBusy=false;}}
  }
  function syncContracts(){
    if(activePanel!=='documents'||!contractsAllowed()){clearContracts();return;}
    if(contractOwner!==currentUser.id)clearContracts();
    if(Date.now()-contractAt>30000)void loadContracts();
  }
  $('contractReload')?.addEventListener('click',()=>void loadContracts());
  $('contractCopy')?.addEventListener('click',async()=>{
    if(!contractsAllowed())return;
    try{await navigator.clipboard.writeText('https://giriuinspekcija.lt/parama/?sutartis=1');$('contractInfo').textContent=tr('Formos nuoroda nukopijuota.');}
    catch{$('contractInfo').textContent='https://giriuinspekcija.lt/parama/?sutartis=1';}
  });
  window.addEventListener('pageshow',e=>{if(e.persisted)syncContracts();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&activePanel==='documents')syncContracts();});

  function showLoggedOut() {
    clearContracts();
    clearOwnProfileName();
    $('authLoading').hidden=true;$('workspaceRetry').hidden=true;feedbackRetry=null;
    navigation.clear();resetMapWorkspace();
    teamHours.clear();
    feedbackSubmitEpoch++;
    clearFeedbackImage();feedbackAttachmentAvailable=false;feedbackAttachmentOwner=null;
    $('feedbackForm').reset();$('quickFeedbackForm').reset();syncFeedbackImageFields();
    closeVideoDesk?.(); closeVideoDesk=null;
    mapInbox.reset();
    currentUser = null; profile = null; tasks = []; agentProposals = []; members = []; feedback = []; workLogs=[];incidents=[];memberEmails={};memberAccessStates=null;assignmentAvailability=null;
    clearOwnerLookup();selectedOwnerLabel=null;memberReturn=null;$('returnToMember').hidden=true;
    savedMapSeq++;incidentLocation.closeView();realCases.clear();$('realCasesNav').hidden=true;
    thread.clear();if($('decision').open)$('decision').close('cancel');
    if($('quickFeedbackDialog').open)$('quickFeedbackDialog').close();
    feedbackVisibleCount=4;feedbackShowResolved=false;
    feedbackNewRows=[];feedbackNewCount=null;feedbackPage=0;feedbackPageBusy=false;feedbackPageRevision++;
    activePanel='tasks';
    nomination=null;projectDefaults=null;feedbackGroups=[];cases=[];documents=[];documentRequest=null;caseRequest.clear();
    taskHistoryCache.clear();taskHistoryRequests.clear();
    $('documentList').replaceChildren();$('documentCreate').reset();
    $('incidentForm').reset();incidentLocation.reset();$('incidentId').value='';$('incidentsList').replaceChildren();
    reviewableLogs.clear();
    proposalRef=null;timeRequest=null;searchText='';ownerFilter='';dueFilter='all';lifecycleSelected.clear();lifecycleSelecting=false;lifecycleRetry=null;
    $('taskSearchForm').reset();
    $('proposalForm').reset();
    $('manualTimeForm').reset();
    $('taskList').replaceChildren();
    $('workLogsList').replaceChildren();
    for(const id of ['staffTimeLogs','feedbackQueue','feedbackList','pendingMembers','batchReview','taskSummary','dueReminderButtons']){
      $(id).replaceChildren();
    }
    $('workspace').hidden=true;$('batchJson').value='';reviewedBatch=null;$('batchImport').disabled=true;
    document.body.classList.remove('signed-in');
    timeOwnTasks=[];manualSearchSeq++;clearTimeout(manualSearchTimer);manualSearchRows=null;manualSelectedTask=null;
    taskCursor = null; hasMoreTasks = false; taskFilter = 'all'; memberSearchTerm = '';
    $('authView').hidden = false;
    $('appView').hidden = true;
    $('passwordResetView').hidden = true;
    $('passwordSetupView').hidden = true;
    updateAccountSwitcher();
  }

  // Account access checks fail closed, including in acceptance tests.
  function transientAccessFailure(response){
    const error=response?.error,status=Number(response?.status||error?.status||0);
    if(!error||expiredSession(error)||[401,403].includes(status))return false;
    if(error.code&&!['PGRST000','PGRST001','PGRST002','PGRST003'].includes(error.code))return false;
    return [408,502,503,504].includes(status)||['AbortError','TimeoutError'].includes(error.name)
      ||/load failed|failed to fetch|networkerror|network request failed|timeout|fetch failed/i.test(error.message||'')
      ||['PGRST000','PGRST001','PGRST002','PGRST003'].includes(error.code);
  }
  async function checkAccessState(){
    const actor=currentUser?.id;
    let state;
    for(let attempt=0;attempt<2;attempt++){
      try{state=await client.rpc('gi_my_access_state');}catch(error){state={error};}
      if(currentUser?.id!==actor)return false;
      // This is a read, so one transport retry is safe. Confirmed denials and
      // malformed responses never retry or keep a previously verified workspace.
      if(attempt!==0||navigator.onLine===false||!transientAccessFailure(state))break;
    }
    if(currentUser?.id!==actor)return false;
    if(state?.error || !['active','suspended','sign_in_required'].includes(state?.data)){
      $('workspace').hidden=true;
      navigation.clear();closeMapWorkspace();
      savedMapSeq++;incidentLocation.closeView();realCases.clear();$('realCasesNav').hidden=true;
      thread.clear();
      teamHours.clear();
      clearFeedbackImage();
      feedbackSubmitEpoch++;
      const error=state?.error||new Error(tr('Nepavyko patikrinti paskyros prieigos.'));
      error.accessCheck=true;
      throw error;
    }
    if(state.data==='active')return true;
    const message=state.data==='suspended'
      ?tr('GI prieiga sustabdyta. Kreipkitės į administratorių.')
      :tr('Prisijunkite iš naujo, kad galėtumėte tęsti darbą.');
    showLoggedOut();selectAuthMode('login');
    try{await client.auth.signOut({scope:'local'});}catch{}
    notice(message,true);
    return false;
  }

  async function fetchProfile() {
    if(!currentUser) return;
    const owner=currentUser.id;
    const {data,error} = await client.from('gi_profiles').select('id,display_name,role,registration_state,membership_intent,volunteer_rank,preferred_activity,region_label,can_prepare_documents')
      .eq('id',currentUser.id).maybeSingle();
    if(error) throw error;
    if(currentUser?.id!==owner)return;
    profile = data || {id:currentUser.id,role:'pending',display_name:null};
    void refreshOwnProfileName();
  }
  // Keep expanded controls, dirty drafts, and viewport stable after re-fetching data.
  function captureWorkspaceUi(){
    const active=document.activeElement;
    const anchor=active?.closest?.('[data-task],[data-document]');
    const docBodies=new Map();
    document.querySelectorAll('#documentList [data-document] textarea[data-body]').forEach(el=>{
      if(el.dataset.dirty==='true')docBodies.set(el.closest('[data-document]').dataset.document,el.value);
    });
    const controls=new Map();
    document.querySelectorAll('#taskList [data-due],#taskList [data-person]').forEach(el=>{
      if(!el.closest('details')?.open)return;
      const taskId=el.closest('[data-task]')?.dataset.task;
      if(taskId)controls.set(taskId+':'+(el.matches('[data-due]')?'due':'person'),el.value);
    });
    const results=new Map();
    document.querySelectorAll('#taskList form[data-submit-result]').forEach(form=>{
      const value=form.querySelector('[name="result"]')?.value||'';
      if(value)results.set(form.dataset.submitResult,value);
    });
    // The textarea/date field is replaced during refresh. Restore keyboard focus
    // without scrolling the phone to the top of the newly rendered list.
    const focusSelector=anchor&&active?.matches?.('input,textarea,select')
      ?(active.matches('[data-due]')?'[data-due]':active.matches('[data-person]')?'[data-person]'
        :active.matches('textarea[data-body]')?'textarea[data-body]'
        :active.matches('[name="result"]')?'[name="result"]':null):null;
    const focusRange=focusSelector&&active.matches('textarea,input[type="text"],input[type="search"]')
      ?[active.selectionStart,active.selectionEnd]:null;
    return {
      focusSelector,focusRange,
      openKeys:[...document.querySelectorAll('#taskList details[data-ui-key][open]')].map(el=>el.dataset.uiKey),
      docBodies,results,controls,
      anchorType:anchor?.hasAttribute('data-task')?'task':anchor?.hasAttribute('data-document')?'document':null,
      anchorId:anchor?.dataset.task||anchor?.dataset.document||null,
      anchorTop:anchor?.getBoundingClientRect().top,
      scrollY:window.scrollY,panel:activePanel
    };
  }
  function restoreWorkspaceUi(state){
    if(!state)return;
    const keys=new Set(state.openKeys);
    document.querySelectorAll('#taskList details[data-ui-key]').forEach(el=>{
      if(keys.has(el.dataset.uiKey))el.open=true;
    });
    document.querySelectorAll('#taskList [data-due],#taskList [data-person]').forEach(el=>{
      const taskId=el.closest('[data-task]')?.dataset.task;
      if(!taskId)return;
      const key=taskId+':'+(el.matches('[data-due]')?'due':'person');
      if(state.controls.has(key))el.value=state.controls.get(key);
    });
    document.querySelectorAll('#taskList form[data-submit-result]').forEach(form=>{
      const value=state.results.get(form.dataset.submitResult);
      if(value!==undefined){const field=form.querySelector('[name="result"]');if(field)field.value=value;}
    });
    document.querySelectorAll('#documentList [data-document] textarea[data-body]').forEach(el=>{
      const id=el.closest('[data-document]').dataset.document;
      if(state.docBodies.has(id)){el.value=state.docBodies.get(id);el.dataset.dirty='true';}
    });
    if(state.panel!==activePanel)return;
    const anchor=state.anchorType==='task'
      ?[...document.querySelectorAll('#taskList [data-task]')].find(el=>el.dataset.task===state.anchorId)
      :state.anchorType==='document'
        ?[...document.querySelectorAll('#documentList [data-document]')].find(el=>el.dataset.document===state.anchorId)
        :null;
    if(anchor&&state.focusSelector){
      const field=anchor.querySelector(state.focusSelector);
      if(field&&!field.disabled){
        field.focus({preventScroll:true});
        if(state.focusRange&&Number.isInteger(state.focusRange[0])&&Number.isInteger(state.focusRange[1]))
          field.setSelectionRange(...state.focusRange);
      }
    }
    if(anchor&&Number.isFinite(state.anchorTop)){
      const delta=anchor.getBoundingClientRect().top-state.anchorTop;
      if(Math.abs(delta)>3)window.scrollBy(0,delta);
    }else if(window.scrollY!==state.scrollY){
      const max=Math.max(0,document.documentElement.scrollHeight-window.innerHeight);
      window.scrollTo(0,Math.min(state.scrollY,max));
    }
  }
  async function refreshWorkspace({appendTasks = false} = {}) {
    if(!currentUser || loading) return false;
    savedMapSeq++;
    // The open thread rechecks its own row; account and role failures still clear it.
    if(!incidentLocation.isThreadView())incidentLocation.closeView();
    const uiState=captureWorkspaceUi();
    loading = true;
    const actor=currentUser.id;
    const previousRole=profile?.role;
    let accessVerified=false;
    let finish;
    refreshFinished=new Promise(resolve=>{finish=resolve;});
    try {
      if(!await checkAccessState())return false;
      await fetchProfile();
      if(currentUser?.id!==actor)return false;
      if(previousRole!==profile?.role){navigation.clear();closeMapWorkspace();}
      accessVerified=true;
      if(!staff()){teamHours.clear();clearFeedbackImage();}
      if(!approved())feedbackSubmitEpoch++;
      $('greeting').textContent = tr('Darbo vieta');
      $('roleName').textContent = (profile.display_name?profile.display_name+' · ':'') + (roleNames[profile.role] || tr('Laukia patvirtinimo')) + (profile.volunteer_rank ? ' · '+({pradedantysis:tr('Pradedantysis'),patyres:tr('Patyręs'),vyriausias:tr('Vyriausias'),regiono_vadas:tr('Regiono vadas')}[profile.volunteer_rank] || profile.volunteer_rank) : '');
      $('pendingView').hidden = approved();
      const regState=profile.registration_state||'active';
      $('pendingHeading').textContent=regState==='rejected'?tr('Registracija atmesta'):regState==='withdrawn'?tr('Registracija atšaukta'):tr('Laukiama koordinatoriaus patvirtinimo');
      $('pendingDescription').textContent=regState==='rejected'
        ?tr('Koordinatorius atmetė registraciją. Jei tai klaida, kreipkitės info@giriuinspekcija.lt.')
        :regState==='withdrawn'?tr('Jūsų registracija sustabdyta. Norėdami ją atkurti, susisiekite su GI koordinatoriumi.')
        :tr('Paskyra aktyvi. Po patikros koordinatorius suteiks tinkamą vaidmenį.');
      $('withdrawRegistration').hidden=regState!=='active';
      $('teamNav').hidden=!staff();
      $('documentsNav').hidden=!canWriteDocuments();
      $('realCasesNav').hidden=!(await realCases.gate());
      if(currentUser?.id!==actor)return false;
      const moduleLabel=realCases.navigationLabel?.()||tr('Išlaidos');
      $('realCasesNav').querySelector('[data-nav-label]').textContent=moduleLabel;
      $('realCasesNav').setAttribute('aria-label',moduleLabel);
      $('realCasesSection').setAttribute('aria-label',moduleLabel);panelTitles.realCases=moduleLabel;
      if($('realCasesNav').hidden)realCases.clear();
      if(pendingReceiptLink && approved() && !$('realCasesNav').hidden){
        pendingReceiptLink=false;
        openPanel('realCases');
      }else if(pendingContracts&&contractsAllowed()){
        pendingContracts=false;openPanel('documents');
      }else openPanel(activePanel);
      $('activateMaster').hidden = true;
      if(!approved()){
        const candidate=await client.rpc('gi_is_bootstrap_candidate');
        if(!candidate.error && candidate.data===true && regState==='active') $('activateMaster').hidden=false;
      }
      if(!approved()){$('workspace').hidden=true;thread.clear();navigation.clear();resetMapWorkspace();}
      $('staffPanel').hidden = !staff();
      if(pendingVideoLink && staff() && !passwordRecovery){
        pendingVideoLink=false;
        $('openVideoDesk')?.click();
      }
      $('ownAdminProjectField').hidden=!admin();
      if(!admin())$('timeProject').value='';
      $('adminPanel').hidden = !staff();
      $('tasksHeading').textContent = staff() ? tr('Organizacijos užduotys') : tr('Mano užduotys');
      $('taskFilterPanel').hidden = !approved();
      $('taskQuickOwnerWrap').hidden=!staff();
      if(!staff()){clearOwnerLookup();selectedOwnerLabel=null;memberReturn=null;$('returnToMember').hidden=true;}
      $('memberSearchPanel').hidden = !staff();

      if(!approved()) return true;
      void navigation.refresh();
      const pageArgs={
        p_before_created_at:appendTasks && taskCursor ? taskCursor.created_at : null,
        p_before_id:appendTasks && taskCursor ? taskCursor.id : null,
        p_limit:TASK_PAGE_SIZE+1,
        p_filter:taskFilter==='all'?'active':taskFilter
      };
      const {data,error}=(searchText || ownerFilter || dueFilter!=='all')
        ? await client.rpc('gi_search_tasks_page',{...pageArgs,p_search:searchText,
          p_owner:ownerFilter==='mine'?currentUser.id:ownerFilter||null,p_due_filter:dueFilter})
        : await client.rpc('gi_list_tasks_page',pageArgs);
      if(error)throw error;
      const page=(data||[]).slice(0,TASK_PAGE_SIZE);
      hasMoreTasks=(data||[]).length>TASK_PAGE_SIZE;
      tasks=appendTasks?[...tasks,...page]:page;
      taskCursor=page.length?{
        created_at:page[page.length-1].created_at,
        id:page[page.length-1].id
      }:(appendTasks?taskCursor:null);
      $('taskLoadMore').hidden=!hasMoreTasks;
      $('taskPageInfo').textContent=tr('Rodoma: ')+tasks.length+tr(' užduočių');
      // Independent coordinator lists can load concurrently, not one after the other.
      const [inbox,people]=await Promise.all([
        staff()?client.from('gi_tasks')
          .select('id,source_ref,title,details,priority,due_at,created_at')
          .eq('status','proposed').is('archived_at',null).like('source_ref','agent:%')
          .order('created_at',{ascending:false}).limit(30):Promise.resolve({data:[]}),
        staff()?(()=>{
          let query=client.from('gi_profiles')
            .select('id,display_name,role,registration_state,created_at,membership_intent,preferred_activity,region_label,volunteer_rank,can_prepare_documents')
            .order('created_at',{ascending:false}).limit(100);
          if(memberSearchTerm)query=query.ilike('display_name','%'+memberSearchTerm.replace(/[%_]/g,'')+'%');
          return query;
        })():Promise.resolve({data:[]})
      ]);
      if(inbox.error||people.error)throw inbox.error||people.error;
      agentProposals=inbox.data||[];
      members=people.data||[];
      if(staff()){
        const ids=members.map(p=>p.id);
        const lookup=ids.length?await client.rpc('gi_member_emails',{p_ids:ids}):{data:[]};
        if(lookup.error)throw lookup.error;
        memberEmails=Object.fromEntries((lookup.data||[]).map(x=>[x.user_id,x]));
      }else memberEmails={};
      memberAccessStates=null;assignmentAvailability=null;
      if(staff()&&members.length){
        const availability=await client.rpc('gi_assignment_availability',{p_ids:members.map(p=>p.id)});
        if(availability.error)throw availability.error;
        if(!availability.error)assignmentAvailability=Object.fromEntries((availability.data||[]).map(x=>[x.user_id,x.available===true]));
      }
      if(admin()&&members.length){
        const access=await client.rpc('gi_account_access_states',{p_ids:members.map(p=>p.id)});
        if(access.error)throw access.error;
        if(!access.error)memberAccessStates=Object.fromEntries((access.data||[]).map(x=>[x.user_id,x]));
      }
      await loadFeedbackImageCapability(actor);
      if(currentUser?.id!==actor)return false;
      const attachmentField=feedbackAttachmentAvailable?',attachment_path':'';
      const feedbackRevision=++feedbackPageRevision,feedbackPageToLoad=feedbackPage,feedbackRole=profile?.role;
      feedbackPageBusy=false;
      const [feedbackResult,queue,newQueue,reminder]=await Promise.all([
        client.from('gi_feedback').select('id,reporter_id,category,message,created_at'+attachmentField).order('created_at',{ascending:false}).limit(60),
        staff()?client.from('gi_feedback_review').select('id,reports,task_id,resolved_at,resolution,gi_feedback!example_id(category,message'+attachmentField+')').order('last_report_at',{ascending:false}).limit(60):Promise.resolve({data:[]}),
        staff()?loadNewFeedbackPage(feedbackPageToLoad).catch(()=>({error:true})):Promise.resolve({data:[],count:0,page:0}),
        client.rpc('gi_deadline_counts')
      ]);
      if(currentUser?.id!==actor||profile?.role!==feedbackRole||!approved())return false;
      if(feedbackResult.error||queue.error||reminder.error)throw feedbackResult.error||queue.error||reminder.error;
      feedback=feedbackResult.data||[];
      feedbackGroups=queue.data||[];
      if(feedbackRevision===feedbackPageRevision){
        feedbackNewRows=newQueue.error?[]:newQueue.data;
        feedbackNewCount=newQueue.error?null:newQueue.count;
        feedbackPage=newQueue.error?0:newQueue.page;
        navigation.refreshFeedback();
      }
      const counts=reminder.data?.[0]||{};
      $('dueReminder').hidden=!Number(counts.overdue)&&!Number(counts.upcoming);
      $('dueReminderButtons').innerHTML=(Number(counts.overdue)?tr('<button class="outline" data-when="overdue">Pradelstos · ')+Number(counts.overdue)+'</button>':'')
        +(Number(counts.upcoming)?tr('<button class="outline" data-when="week">Artimiausios 7 d. · ')+Number(counts.upcoming)+'</button>':'');
      const ownerSelect=$('taskOwnerFilter');
      ownerSelect.innerHTML=tr('<option value="">Visi vykdytojai</option><option value="mine">Tik mano darbai</option>')
        +members.filter(m=>m.id!==currentUser.id && m.role!=='pending').sort((a,b)=>personName(a).localeCompare(personName(b),'lt')).map(m=>'<option value="'+escapeHTML(m.id)+'">'+escapeHTML(personName(m))+'</option>').join('');
      if(ownerFilter && ![...ownerSelect.options].some(o=>o.value===ownerFilter))
        ownerSelect.add(new Option(selectedOwnerLabel?.id===ownerFilter?selectedOwnerLabel.name:tr('Pasirinktas vykdytojas'),ownerFilter));
      ownerSelect.value=ownerFilter;
      const quickOwner=$('taskQuickOwner');
      quickOwner.innerHTML=ownerSelect.innerHTML;
      quickOwner.add(new Option(tr('Nepaskirta'),'unassigned'),quickOwner.options[2]||null);
      quickOwner.value=ownerFilter||(taskFilter==='unassigned'?'unassigned':'');
      $('taskClearOwner').hidden=!quickOwner.value;
      const logFields='id,task_id,volunteer_id,minutes,note,activity_title,review_status,review_note,created_at,work_date,project_label,general_activity,worker:gi_profiles!volunteer_id(display_name),job:gi_tasks!task_id(title)';
      // Fetch unrelated workspace datasets together. A slow view should not make
      // every other view wait for another network round-trip.
      const [totals,ownLogs,pendingLogs,ownTaskResult,incidentResult,reviewer,docs,defaults]=await Promise.all([
        client.rpc('gi_my_time_totals'),
        client.from('gi_work_logs').select(logFields)
          .eq('volunteer_id',currentUser.id).order('created_at',{ascending:false}).limit(70),
        staff()?client.rpc('gi_review_queue').select(logFields).order('created_at').order('id'):Promise.resolve({data:[]}),
        client.from('gi_tasks').select('id,title,status,updated_at,archived_at')
          .eq('assigned_to',currentUser.id).is('archived_at',null).in('status',['assigned','accepted','in_progress','submitted','returned','approved']).order('updated_at',{ascending:false}).limit(25),
        client.from('gi_incidents').select('id,reporter_id,description,category,event_state,latitude,longitude,extra_points,status,created_at,observed_at')
          .order('created_at',{ascending:false}).limit(100),
        admin()?client.rpc('gi_reviewer_candidate'):Promise.resolve({data:null}),
        canWriteDocuments()?client.from('gi_documents').select('id,title,body,phase,revision,author_id,task_id,case_id')
          .order('updated_at',{ascending:false}).limit(50):Promise.resolve({data:[]}),
        admin()?client.rpc('gi_get_time_project_defaults'):Promise.resolve({data:null})
      ]);
      for(const response of [totals,ownLogs,pendingLogs,ownTaskResult,incidentResult,reviewer,docs])
        if(response.error)throw response.error;
      timeTotals=totals.data?.[0]||{submitted:0,approved:0};
      workLogs=[...(ownLogs.data||[]),...(pendingLogs.data||[])];
      timeOwnTasks=ownTaskResult.data||[];
      incidents=incidentResult.data||[];
      nomination=reviewer.data;
      projectDefaults=admin()&&!defaults.error?Object.fromEntries((defaults.data||[]).map(d=>[d.user_id,d])):null;
      documents=docs.data||[];
      const ids=workLogs.filter(w=>w.review_status==='submitted').map(w=>w.id);
      const [permissions,caseResult]=await Promise.all([
        staff()&&ids.length?client.rpc('gi_reviewable_logs',{p_ids:ids}):Promise.resolve({data:[]}),
        staff()&&incidents.length?client.from('gi_cases').select('id,incident_id').in('incident_id',incidents.map(i=>i.id)):Promise.resolve({data:[]})
      ]);
      if(permissions.error||caseResult.error)throw permissions.error||caseResult.error;
      reviewableLogs=new Set(permissions.data||[]);
      cases=caseResult.data||[];
      $('manualTimeDate').max=window.giDeadlines.inputValue(new Date()).slice(0,10);
      if(!$('manualTimeDate').value)$('manualTimeDate').value=$('manualTimeDate').max;
      renderManualTimeTaskOptions();
      if(!$('incidentObserved').value)$('incidentObserved').value=window.giDeadlines.inputValue(new Date());
      if(currentUser?.id!==actor)return false;
      renderDocuments();
      renderNewTaskAssignees();
      renderIncidentDestination();
      renderMapTaskForm();
      renderAiProposals();
      renderTasks();
      renderWorkLogs();
      renderIncidents();
      renderPendingMembers();
      renderFeedback();
      teamHours.invalidate();
      if(activePanel==='time')void teamHours.open();
      $('workspace').hidden=false;
      if(activePanel==='map')openMapWorkspace();
      restoreWorkspaceUi(uiState);thread.restore();
      if(activePanel==='realCases')await realCases.refresh();
      if(!$('workspaceRetry').hidden)notice('');
      return true;
    } catch(error) {
      if(currentUser?.id!==actor)return false;
      if(expiredSession(error)){endExpiredSession();return false;}
      if(!accessVerified||profile?.role!==previousRole||!approved()){
        $('workspace').hidden=true;
        navigation.clear();closeMapWorkspace();
        savedMapSeq++;incidentLocation.closeView();realCases.clear();$('realCasesNav').hidden=true;
        thread.clear();teamHours.clear();clearFeedbackImage();
      }
      recoverWorkspace(error);
      return false;
    } finally {loading=false;finish();}
  }

  const panelTitles={tasks:tr('Darbai'),time:tr('Valandos'),incidents:tr('Įvykiai'),map:tr('Žemėlapis'),realCases:tr('Išlaidos'),documents:tr('Dokumentai'),team:tr('Komanda'),feedback:tr('Pastabos')};
  // Stable metadata prefix for saved feedback; visible section titles use the chosen language.
  const feedbackSourceTitles={tasks:'Darbai',time:'Valandos',incidents:'Įvykiai',map:'Žemėlapis',realCases:'Išlaidos',documents:'Dokumentai',team:'Komanda',feedback:'Pastabos',card:'Kortelė'};
  let feedbackOrigin='feedback', feedbackVisibleCount=4, feedbackShowResolved=false, feedbackQuickOrigin='tasks';
  function openPanel(name) {
    if(!Object.hasOwn(panelTitles,name))name='tasks';
    if(name==='realCases'&&$('realCasesNav').hidden)name='tasks';
    if(activePanel==='realCases'&&name!=='realCases')realCases.clear();
    if(name==='documents'&&!canWriteDocuments())name='tasks';
    if(name==='team'&&!staff())name='tasks';
    if(activePanel==='map'&&name!=='map')closeMapWorkspace();
    if(activePanel==='tasks'&&name!=='tasks'){memberReturn=null;$('returnToMember').hidden=true;}
    if(activePanel!==name){savedMapSeq++;incidentLocation.stopLive();incidentLocation.closeView();}
    activePanel=name;
    syncContracts();
    if(name!=='map'&&(name!=='incidents'||!staff()||mapInbox.hasLayer()))mapInbox.detach();
    if(name==='incidents')mapInbox.refresh();else mapInbox.clear();
    if(name==='time'&&!loading)void teamHours.open();
    $('quickFeedback').hidden=!approved();
    for(const panel of Object.keys(panelTitles)){
      $(panel+'Section').hidden=panel!==name;
      const button=document.querySelector('[data-nav="'+panel+'"]');
      if(button) {
        if(panel===name)button.setAttribute('aria-current','page');
        else button.removeAttribute('aria-current');
      }
    }
    if(name==='map')openMapWorkspace();
  }
  function renderMapTaskForm(){
    $('mapTaskPanel').hidden=!staff();
    if(!staff()){$('mapTaskResult').replaceChildren();mapTaskRequest=null;}
    const select=$('mapTaskAssignee'),previous=select.value;
    select.innerHTML=incidentPeopleOptions();
    if([...select.options].some(option=>option.value===previous))select.value=previous;
    const assigned=$('mapTaskDestination').value==='assigned';
    $('mapTaskAssigneeWrap').hidden=!assigned;select.required=assigned;
    $('mapTaskSubmit').disabled=!staff()||!mapWorkspacePoints.length||mutationInFlight;
    $('mapWorkspaceSummary').textContent=mapWorkspacePoints.length
      ?tr('Pažymėta apžiūros vietų: ')+mapWorkspacePoints.length+'.'
      :tr('Palieskite vietą informacijai. Apžiūros vietas pažymėkite įjungę „Taškai“.');
  }
  function openMapWorkspace(){
    if($('workspace').hidden||!approved()||incidentLocation.isThreadView())return;
    incidentLocation.openWorkspace($('mapWorkspaceHost'),{
      points:mapWorkspacePoints,
      onChange(points){mapWorkspacePoints=points;renderMapTaskForm();},
      onDone:staff()?(points)=>{
        mapWorkspacePoints=points;renderMapTaskForm();
        if(!points.length){toast(tr('Įjunkite „Taškai“ ir pažymėkite bent vieną apžiūros vietą.'),true);return;}
        $('mapWorkspaceHost').classList.add('map-planning');
        $('mapTaskPanel').open=true;
        $('mapTaskPanel').scrollIntoView({behavior:'smooth',block:'start'});
      }:undefined
    });
    mapInbox.loadSites();
    renderMapTaskForm();
  }
  function closeMapWorkspace(){
    mapInbox.reset();
    if($('mapWorkspaceHost').contains($('incidentMapPanel')))
      mapWorkspacePoints=incidentLocation.closeWorkspace();
  }
  function resetMapWorkspace(){
    closeMapWorkspace();mapWorkspacePoints=[];mapTaskRequest=null;
    $('mapTaskForm').reset();$('mapTaskPanel').open=false;
    $('mapTaskResult').replaceChildren();$('mapWorkspaceHost').classList.remove('map-planning');
    $('mapWorkspaceHost').inert=false;
  }
  $('mapTaskDestination').addEventListener('change',renderMapTaskForm);
  $('savedMapDialog').addEventListener('close',()=>{
    if(activePanel==='map'&&currentUser&&approved())openMapWorkspace();
  });
  $('mapTaskForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!staff()||mutationInFlight||!mapWorkspacePoints.length)return;
    const destination=$('mapTaskDestination').value,volunteer=$('mapTaskAssignee').value;
    if(!['pool','assigned','proposed'].includes(destination))return;
    if(destination==='assigned'&&(!memberAssignable(volunteer)||memberEmails[volunteer]?.verified!==true))
      return toast(tr('Pasirinkite patvirtintą savanorį.'),true);
    if(!mapTaskRequest)mapTaskRequest=crypto.randomUUID();
    const actor=currentUser.id,form=event.currentTarget;
    const payload={p_request:mapTaskRequest,p_title:$('mapTaskTitle').value.trim(),
      p_details:$('mapTaskDetails').value.trim(),p_destination:destination,
      p_volunteer:destination==='assigned'?volunteer:null,p_points:mapWorkspacePoints.map(p=>[...p])};
    const controls=[...form.elements].filter(control=>!control.disabled);
    controls.forEach(control=>control.disabled=true);$('mapWorkspaceHost').inert=true;
    try{
      await run(async()=>{
        const result=await client.rpc('gi_create_map_task',payload);
        if(result.error)return result;
        if(currentUser?.id===actor){
          resetMapWorkspace();
          $('mapTaskResult').innerHTML=tr('Apžiūros užduotis sukurta. ')+thread.link('task',result.data.task_id,tr('Atverti užduotį'));
          if(activePanel==='map')openMapWorkspace();
        }
        return result;
      },destination==='assigned'?tr('Apžiūros užduotis sukurta ir paskirta savanoriui.')
        :destination==='pool'?tr('Apžiūros užduotis sukurta bendrame fonde.'):tr('Apžiūros užduoties pasiūlymas išsaugotas.'));
    }finally{
      controls.forEach(control=>control.disabled=false);$('mapWorkspaceHost').inert=false;
      if(currentUser?.id===actor)renderMapTaskForm();
    }
  });
  $('workspaceNav').addEventListener('click',event=>{
    const button=event.target.closest('[data-nav]');
    if(!button)return;
    if(button.dataset.nav==='feedback')feedbackOrigin=activePanel;
    const previousPanel=activePanel;
    openPanel(button.dataset.nav);
    if(activePanel==='realCases'&&(previousPanel!==activePanel||!realCases.hasDraft?.()))realCases.open();
    if(button.dataset.nav==='feedback')$('feedbackContext').textContent=tr('Pastaba apie: ')+(panelTitles[feedbackOrigin]||tr('Programėlė'));
  });
  function openQuickFeedback(){
    if(!approved()||!currentUser)return;
    feedbackQuickOrigin=$('threadDialog').open?'card':activePanel;
    $('quickFeedbackContext').textContent=tr('Pastaba apie: ')+(feedbackQuickOrigin==='card'?tr('Kortelė'):(panelTitles[feedbackQuickOrigin]||tr('Programėlė')));
    const dialog=$('quickFeedbackDialog');
    if(!dialog.open)dialog.showModal();
    // Prevent iOS Safari from jumping the viewport when its keyboard appears.
    dialog.scrollTop=0;
    $('quickFeedbackClose').focus({preventScroll:true});
  }
  $('quickFeedback').addEventListener('click',openQuickFeedback);
  $('threadQuickFeedback').addEventListener('click',openQuickFeedback);
  $('quickFeedbackClose').addEventListener('click',()=>$('quickFeedbackDialog').close());
  $('feedbackImageClose')?.addEventListener('click',()=>$('feedbackImageDialog').close());
  $('feedbackImageDialog')?.addEventListener('close',()=>{
    if(!$('feedbackImageDialog').open)clearFeedbackImage();
  });
  $('feedbackImagePreview')?.addEventListener('error',()=>{
    $('feedbackImagePreview').hidden=true;
    $('feedbackImageStatus').textContent=tr('Paveikslėlio nepavyko parodyti. Uždarykite ir bandykite dar kartą.');
  });
  async function showFeedbackImage(event){
    const button=event.target.closest('[data-feedback-image]');
    if(!button||!currentUser||!approved()||!feedbackImages)return;
    const owner=currentUser.id,path=button.dataset.feedbackImage;
    clearFeedbackImage();
    const seq=++feedbackImageSeq;
    const isCurrent=()=>currentUser?.id===owner&&approved()&&feedbackImageSeq===seq;
    $('feedbackImageStatus').textContent=tr('Atidaromas paveikslėlis…');
    $('feedbackImageDialog').showModal();
    try{
      const url=await feedbackImages.signedUrl(client,path,{isCurrent});
      if(!isCurrent())return;
      $('feedbackImagePreview').src=url;$('feedbackImagePreview').hidden=false;
      $('feedbackImageStatus').textContent='';
    }catch(error){
      if(isCurrent())$('feedbackImageStatus').textContent=tr('Nepavyko atidaryti paveikslėlio. Patikrinkite ryšį ir bandykite dar kartą.');
    }
  }
  $('feedbackQueue').addEventListener('click',showFeedbackImage);
  $('feedbackList').addEventListener('click',showFeedbackImage);
  for(const formId of ['feedbackForm','quickFeedbackForm']){
    $(formId).addEventListener('change',event=>{
      if(event.target.matches('input[name="screenshot"]'))syncFeedbackImageFields();
    });
    $(formId).addEventListener('click',event=>{
      if(!event.target.closest('[data-feedback-image-clear]')||feedbackSending)return;
      event.preventDefault();
      $(formId).querySelector('input[name="screenshot"]').value='';
      syncFeedbackImageFields();
    });
  }

  function updateNewTaskDestination(){
    const assigned=$('newTaskDestination').value==='assigned';
    $('newTaskAssigneeWrap').hidden=!assigned;
    $('newTaskAssignee').required=assigned;
  }
  function renderNewTaskAssignees(){
    const select=$('newTaskAssignee'),previous=select.value;
    const eligible=members.filter(m=>['volunteer','coordinator','admin'].includes(m.role)
      && memberEmails[m.id]?.verified===true&&memberAssignable(m.id));
    select.innerHTML=tr('<option value="">Pasirinkite savanorį</option>')
      +eligible.map(m=>'<option value="'+escapeHTML(m.id)+'">'
        +escapeHTML(personName(m))+' ('+escapeHTML(memberEmails[m.id]?.email||'')+')</option>').join('');
    if(eligible.some(m=>m.id===previous))select.value=previous;
    updateNewTaskDestination();
  }
  $('newTaskDestination').addEventListener('change',updateNewTaskDestination);

  const clockDuration=minutes=>Math.floor(minutes/60)+tr(' val. ')+(minutes%60)+tr(' min.');
  let manualSearchSeq=0,manualSearchTimer=null,manualSearchRows=null,manualSelectedTask=null;
  function renderManualTimeTaskOptions(){
    const select=$('manualTimeTask'),old=select.value;
    const term=$('manualTimeTaskSearch').value.trim().toLocaleLowerCase('lt-LT');
    const remote=manualSearchRows?.term===term?manualSearchRows.rows:[];
    const chosen=manualSelectedTask?.id===old?[manualSelectedTask]:[];
    const matching=[...new Map([...chosen,...timeOwnTasks,...remote].filter(t=>!taskLocked(t)&&(!term||String(t.title||'').toLocaleLowerCase('lt-LT').includes(term)||t.id===old||remote.some(r=>r.id===t.id))).map(t=>[t.id,t])).values()];
    select.innerHTML=tr('<option value="">Kita savanorystės veikla (be užduoties)</option>')
      +matching.map(t=>'<option value="'+escapeHTML(t.id)+'">'
        +escapeHTML(t.title)+' ('+escapeHTML(statusNames[t.status]||t.status)+')</option>').join('');
    if(matching.some(t=>t.id===old))select.value=old;
    $('manualTimeTaskHint').textContent=term?(matching.length?tr('Rasta užduočių: ')+matching.length:tr('Nerasta. Pakeiskite paiešką.')):(tr('Naujausios užduotys: ')+timeOwnTasks.length+tr(' (iki 25).'));
    updateManualActivityMode();
  }
  function updateManualActivityMode(){
    const independent=!$('manualTimeTask').value;
    $('manualTimeActivityField').hidden=!independent;
    $('manualTimeActivity').required=independent;
    if(!independent)$('manualTimeActivity').value='';
  }
  $('manualTimeTask').addEventListener('change',()=>{
    const id=$('manualTimeTask').value;
    manualSelectedTask=id?[...timeOwnTasks,...(manualSearchRows?.rows||[]),...tasks.filter(t=>t.assigned_to===currentUser?.id),manualSelectedTask].find(t=>t?.id===id)||null:null;
    updateManualActivityMode();
  });
  $('manualTimeTaskSearch').addEventListener('input',()=>{
    const seq=++manualSearchSeq,actor=currentUser?.id,term=$('manualTimeTaskSearch').value.trim().toLocaleLowerCase('lt-LT');
    clearTimeout(manualSearchTimer);manualSearchRows=null;renderManualTimeTaskOptions();
    if(!actor||!term)return;
    $('manualTimeTaskHint').textContent=tr('Ieškoma visose jūsų užduotyse…');
    manualSearchTimer=setTimeout(async()=>{
      try{
        const {data,error}=await client.rpc('gi_search_tasks_page',{p_before_created_at:null,p_before_id:null,p_limit:100,p_filter:'all',p_search:term,p_owner:actor,p_due_filter:'all'});
        if(seq!==manualSearchSeq||currentUser?.id!==actor||$('manualTimeTaskSearch').value.trim().toLocaleLowerCase('lt-LT')!==term)return;
        if(error)throw error;
        manualSearchRows={term,rows:(data||[]).filter(t=>!taskLocked(t)&&t.assigned_to===actor&&['assigned','accepted','in_progress','submitted','returned','approved'].includes(t.status))};
        renderManualTimeTaskOptions();
      }catch{if(seq===manualSearchSeq&&currentUser?.id===actor)$('manualTimeTaskHint').textContent=tr('Paieška nepavyko. Pakeiskite tekstą ir bandykite dar kartą.');}
    },300);
  });
  function updateTimePresetButtons(){
    const total=Number($('manualTimeHours').value)*60+Number($('manualTimeMinutes').value);
    document.querySelectorAll('[data-time-preset]').forEach(button=>
      button.setAttribute('aria-pressed',String(Number(button.dataset.timePreset)===total)));
  }
  $('addHoursQuick').addEventListener('click',()=>{
    openPanel('time');
    const panel=$('timeEntryPanel');
    panel.open=true;
    panel.scrollIntoView({block:'nearest',behavior:'smooth'});
  });
  $('manualTimeForm').addEventListener('click',event=>{
    const button=event.target.closest('[data-time-preset]');
    if(!button)return;
    const value=Number(button.dataset.timePreset);
    if(![15,30,60,90,120,180].includes(value))return;
    $('manualTimeHours').value=String(Math.floor(value/60));
    $('manualTimeMinutes').value=String(value%60);
    updateTimePresetButtons();
  });
  for(const id of ['manualTimeHours','manualTimeMinutes'])
    $(id).addEventListener('input',updateTimePresetButtons);
  // Reporting is local to the authorised staff member's browser. No writes or
  // third-party uploads; exact minutes retained to avoid rounding losses.
  function timeReportCsv(rows){
    const safe=v=>{
      let s=String(v??'');
      if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;
      return '"'+s.replace(/"/g,'""')+'"';
    };
    const header=[tr('Data'),tr('Vykdytojas'),tr('Projektas'),tr('Veikla'),tr('Minutės'),tr('Valandos'),tr('Darbo aprašymas'),tr('Būsena'),tr('Įrašo ID')];
    const data=rows.map(w=>[
      w.work_date,w.worker?.display_name||'',w.general_activity?tr('Bendra savanorystė'):(w.project_label||tr('Nepriskirta')),
      w.activity_title||w.job?.title||'',Number(w.minutes),
      (Number(w.minutes)/60).toFixed(4).replace('.',','),w.note||'',tr('Patvirtinta'),w.id
    ]);
    return '\uFEFF'+[header,...data].map(row=>row.map(safe).join(';')).join('\r\n')+'\r\n';
  }
  function timeReportMatches(w,scope,project){
    if(w.review_status!=='approved')return false;
    if(scope==='general')return w.general_activity===true;
    if(scope==='project')return w.general_activity===false&&!!w.project_label&&
      w.project_label.toLocaleLowerCase('lt').includes(project.toLocaleLowerCase('lt'));
    return scope==='all';
  }
  function renderWorkLogs(){

    const mine=workLogs.filter(w=>w.volunteer_id===currentUser?.id);
    $('myTimeSummary').textContent=tr('Pateikta patvirtinti: ')+clockDuration(Number(timeTotals.submitted))
      +tr(' · Patvirtinta iš viso: ')+clockDuration(Number(timeTotals.approved));
    const entry=w=>{
      const task=timeOwnTasks.find(t=>t.id===w.task_id)||tasks.find(t=>t.id===w.task_id);
      const owner=members.find(p=>p.id===w.volunteer_id);
      const title=w.activity_title||w.job?.title||task?.title||tr('Savanorystės veikla');
      return '<article class="log-card"><div class="log-head"><b>'+escapeHTML(title)+'</b><strong>'+escapeHTML(clockDuration(w.minutes))+'</strong></div>'
        +(w.volunteer_id!==currentUser?.id?tr('<p class="small">Vykdytojas: ')+escapeHTML(w.worker?.display_name||(owner?personName(owner):tr('Savanoris')))+'</p>':'')
        +'<p class="small">'+escapeHTML(w.work_date||window.giDeadlines.inputValue(w.created_at).slice(0,10))
        +(staff()&&w.project_label?' · '+escapeHTML(w.project_label):'')+'</p>'
        +'<p class="small">'
        +escapeHTML({submitted:tr('Pateikta'),approved:tr('Patvirtinta'),returned:tr('Grąžinta taisyti')}[w.review_status]||w.review_status)
        +'</p>'+(w.note?'<p class="small">'+escapeHTML(w.note)+'</p>':'')
        +(w.review_note?tr('<p class="small">Koordinatoriaus pastaba: ')+escapeHTML(w.review_note)+'</p>':'')
        +(w.review_status==='returned'?tr('<p class="small">Patikslinkite pateikdami naują įrašą aukščiau.</p>'):'')
        +(reviewableLogs.has(w.id)
          ?'<div class="actions"><button type="button" data-time-approve="'+escapeHTML(w.id)+tr('">Patvirtinti laiką</button>')
           +'<button type="button" class="outline" data-time-return="'+escapeHTML(w.id)+tr('">Grąžinti taisyti</button>')
           +(admin()&&projectDefaults!==null&&w.volunteer_id!==currentUser?.id?'<button type="button" class="outline" data-time-project="'+escapeHTML(w.id)+tr('">Keisti projektą</button>'):'')+'</div>':'')
        +'</article>';
    };
    $('workLogsList').innerHTML=mine.length?mine.map(entry).join('')
      :tr('<p class="card">Jūsų pateiktų valandų dar nėra. Galite įrašyti ir atskirą savanorystės veiklą.</p>');
    const others=staff()?workLogs.filter(w=>w.volunteer_id!==currentUser?.id&&reviewableLogs.has(w.id)):[];
    $('reviewCount').textContent=others.length>50?'50+':String(others.length);
    $('staffTimePanel').hidden=!staff();
    if(staff()){
      const today=window.giDeadlines.inputValue(new Date()).slice(0,10);
      for(const id of ['timeReportFrom','timeReportTo'])$(id).max=today;
      if(!$('timeReportFrom').value)$('timeReportFrom').value=today.slice(0,7)+'-01';
      if(!$('timeReportTo').value)$('timeReportTo').value=today;
    }
    $('staffTimeLogs').innerHTML=others.length?others.slice(0,50).map(entry).join('')
      :tr('<p class="small">Nėra kitų savanorių valandų, laukiančių patvirtinimo.</p>');
  }
  // Keep the public-map inbox separate from synthetic incident workflows.
  const mapInbox=(()=>{
    let epoch=0,page=0,state='new',urls=[],owner='',busy=false;
    const node=(parent,tag,value,cls='')=>{
      const el=document.createElement(tag);el.className=cls;
      if(value!=null)el.textContent=value;
      parent.append(el);return el
    };
    const btn=(p,label,run)=>{const b=node(p,'button',label,'secondary');b.type='button';b.onclick=run;return b};
    function clear(){
      epoch++;busy=false;
      const holder=$('giMapInbox');if(holder){holder.replaceChildren();holder.hidden=true}
      for(const src of urls)window.URL.revokeObjectURL(src);
      urls=[]
    }
    const names={new:'Nauji',review:'Tikrinami',done:'Peržiūrėti',all:'Visi'};
    function reset(){detach();clear();page=0;state='new';owner=''}
    // Only the aggregate layer is fetched on map entry. Fetch text and attachments on demand.
    let sites=[],toolbar,modal,layerId=0,dialogId=0,layerOwner='',lastLoad=0,loadingSites=false;
    let filter='all',resources=[],timer=0;
    const date=v=>new Date(v).toLocaleString('lt-LT',{timeZone:'Europe/Vilnius',dateStyle:'short',timeStyle:'short'});
    const allowed=()=>!!currentUser&&staff()&&approved()&&['map','incidents'].includes(activePanel);
    function releaseStory(){
      dialogId++;
      for(const src of resources)window.URL.revokeObjectURL(src);
      resources=[];modal?.remove();modal=null
    }
    function detach(){
      layerId++;loadingSites=false;lastLoad=0;sites=[];layerOwner='';filter='all';
      clearInterval(timer);timer=0;
      toolbar?.remove();toolbar=null;incidentLocation.setReportSites?.([],null);releaseStory()
    }
    function startPanel(title){
      releaseStory();
      modal=node(document.body,'dialog',null,'gi-history');
      modal.addEventListener('close',e=>{if(e.target===modal)releaseStory()});
      const head=node(modal,'div',null,'gi-history-head');
      const h=node(head,'h2',title);h.id='giHistoryTitle';modal.setAttribute('aria-labelledby',h.id);
      const close=btn(head,'×',releaseStory);close.setAttribute('aria-label','Uždaryti istoriją');
      const body=node(modal,'div',null,'gi-history-body');
      modal.showModal();return body
    }
    const coords=s=>[+s.latitude,+s.longitude].map(v=>v.toFixed(6)).join(', ');
    function focus(list){
      releaseStory();
      if(activePanel!=='map')openPanel('map');
      filter='all';if(sites.length)drawSites();
      incidentLocation.focusReportSites?.(list);
      $('incidentMap')?.scrollIntoView?.({block:'center'})
    }
    function siteList(list){
      if(!allowed())return;
      if(list.length===1){historyFor(list[0]);return}
      const box=startPanel('Pranešimų vietos · '+list.length);
      const search=node(box,'input');search.type='search';search.placeholder='Leidimo nr. arba koordinatės';search.setAttribute('aria-label',search.placeholder);
      const results=node(box,'div');
      function draw(limit=30){
        results.replaceChildren();
        const matches=list.filter(s=>((s.permit||'')+' '+coords(s)).includes(search.value.trim()));
        if(!matches.length){node(results,'p','Tokių vietų nėra.');return}
        btn(results,'Rodyti žemėlapyje · '+matches.length,()=>focus(matches));
        for(const s of matches.slice(0,limit)){
          const b=btn(results,'',()=>historyFor(s,list));b.className='gi-location';
          node(b,'strong',s.permit?'Leidimas Nr. '+s.permit:'Leidimas nenurodytas');
          node(b,'span',coords(s)+' · '+date(s.latest));
          node(b,'span','Pranešimai '+s.total+' · nauji '+s.fresh+' · nuotr. '+s.photos+' · vaizdo įr. '+s.videos)
        }
        if(matches.length>limit)btn(results,'Daugiau vietų',()=>draw(limit+30))
      }
      search.oninput=()=>draw();draw()
    }
    function drawSites(){
      if(!toolbar||activePanel!=='map'||!allowed())return;
      const list=filter==='all'?sites:filter==='new'?sites.filter(s=>+s.fresh):[];
      incidentLocation.setReportSites?.(list,siteList);
      toolbar.replaceChildren();
      const p=node(toolbar,'select');p.setAttribute('aria-label','Gyventojų pranešimai');
      const total=sites.reduce((n,s)=>n+Number(s.total),0),fresh=sites.reduce((n,s)=>n+Number(s.fresh),0);
      p.add(new Option('Pranešimai · '+total,'all'));p.add(new Option('Tik nauji · '+fresh,'new'));
      p.add(new Option('Slėpti pranešimus','off'));p.value=filter;p.onchange=()=>{filter=p.value;drawSites()};
      if(list.length){
        btn(toolbar,'Vietos · '+list.length,()=>siteList(list));
        const fit=btn(toolbar,'⤢',()=>incidentLocation.focusReportSites(list));fit.title='Aprėpti visas vietas';fit.setAttribute('aria-label',fit.title)
      }
      const reload=btn(toolbar,'↻',()=>loadSites(true));reload.title='Atnaujinti pranešimus';reload.setAttribute('aria-label',reload.title);
      toolbar.title='Skaičius – pranešimai. Oranžinė – nauji, mėlyna – tikrinami, žalia – peržiūrėti.'
    }
    async function loadSites(force=false){
      if(!allowed()||activePanel!=='map'||$('workspace').hidden){if(layerOwner)detach();return}
      if(layerOwner!==currentUser.id){detach();layerOwner=currentUser.id}
      if(!toolbar){
        toolbar=node($('incidentMapPanel'),'div',null,'gi-report-bar');
        $('incidentMapPanel').prepend(toolbar);
        toolbar.textContent='Gaunami pranešimai…';
        timer=setInterval(()=>{if(!document.hidden&&!modal)loadSites(true)},60000)
      }
      if(loadingSites)return;
      if(!force&&Date.now()-lastLoad<45000){drawSites();return}
      const seq=++layerId;loadingSites=true;
      const valid=()=>seq===layerId&&allowed()&&activePanel==='map'&&currentUser.id===layerOwner;
      try{
        const batch=[];let n=0;
        do{
          const {data,error,count}=await client.from('gi_map_sites').select('*',{count:'exact'}).order('latest',{ascending:false}).order('site_id').range(batch.length,batch.length+499);
          if(!valid())return;
          if(error||!data||(!data.length&&count>batch.length))throw Error();
          batch.push(...data);n=count
        }while(batch.length<n)
        sites=Array.from(new Map(batch.map(s=>[s.site_id,s])).values());lastLoad=Date.now();drawSites()
      }catch{
        if(valid()){drawSites();node(toolbar,'small','Atnaujinti nepavyko.')}
      }finally{if(seq===layerId)loadingSites=false}
    }
    function media(card,row,valid,links,preview=false){
      if(row.photo_count){
        const grid=node(card,'div',null,'gi-history-grid');
        const more=btn(card,'Nuotraukos · '+row.photo_count,()=>photos(row.photo_count));let done=0;
        async function photos(to){
          more.disabled=true;more.textContent='Įkeliama…';
          try{
            while(done<to&&valid()){
              const {data,error}=await client.storage.from('gi-map-private').download(row.id+'/'+(done+1)+'.jpg');
              if(!valid())return;if(error||!data)throw Error();
              const src=window.URL.createObjectURL(new Blob([data],{type:'image/jpeg'}));links.push(src);
              const a=node(grid,'a');a.href=src;a.target='_blank';a.rel='noopener noreferrer';
              const img=node(a,'img');img.alt='Nuotrauka '+(++done);img.src=src
            }
            if(done===row.photo_count)more.remove();else more.textContent='Dar nuotraukų · '+(row.photo_count-done)
          }catch{more.textContent='Kartoti nuotraukų įkėlimą'}finally{more.disabled=false}
        }
        if(preview)void photos(1)
      }
      if(row.video_ext){
        const play=btn(card,'▶ Vaizdo įrašas · '+row.video_seconds+' s · '+(+row.video_bytes/1e6).toFixed(1)+' MB',async()=>{
          play.disabled=true;play.textContent='Įkeliamas įrašas…';
          try{
            const {data,error}=await client.storage.from('gi-map-clips').download(row.id+'/clip.'+row.video_ext);
            if(!valid())return;if(error||!data)throw Error();
            const src=window.URL.createObjectURL(new Blob([data],{type:'video/'+row.video_ext}));links.push(src);
            const player=node(card,'video');player.controls=true;player.playsInline=true;player.src=src;
            player.style.cssText='display:block;width:100%;max-height:46dvh;background:#142b22;border-radius:12px';
            const a=node(card,'a','Atsisiųsti įrašą');a.href=src;a.download='GI-'+row.id.slice(0,8)+'.'+row.video_ext;
            play.remove();player.play().catch(()=>{})
          }catch{play.disabled=false;play.textContent='Kartoti vaizdo įkėlimą'}
        })
      }
    }
    async function historyFor(site,list){
      if(!allowed())return;
      const body=startPanel('Vietos istorija'),id=dialogId,actor=currentUser.id;
      const valid=()=>dialogId===id&&allowed()&&actor===currentUser.id;
      if(list?.length>1)btn(body,'‹ Visos vietos',()=>siteList(list));
      const intro=node(body,'div',null,'gi-history-intro');
      const feed=node(body,'div'),note=node(body,'p','Gaunama istorija…','small');
      let offset=0;
      async function next(){
        note.textContent='Gaunama istorija…';
        try{
          const {data,error,count}=await client.from('gi_map_reports')
            .select('id,created_at,description,latitude,longitude,email,permit,photo_count,video_ext,video_bytes,video_seconds,state',{count:'exact'})
            .eq('site_id',site.site_id).order('created_at',{ascending:false}).order('id').range(offset,offset+9);
          if(!valid())return;
          if(error||!data?.length)throw Error();
          for(const row of data){
            if(feed.querySelector('[data-report="'+row.id+'"]'))continue;
            const card=node(feed,'article',null,'gi-event '+row.state);card.dataset.report=row.id;
            const hd=node(card,'div',null,'gi-history-head');node(hd,'b',date(row.created_at));
            const sel=node(hd,'select');sel.setAttribute('aria-label','Pranešimo būsena');
            for(const [code,t] of [['new','Naujas'],['review','Tikrinamas'],['done','Peržiūrėtas']])sel.add(new Option(t,code));
            sel.value=row.state;
            sel.onchange=async()=>{
              sel.disabled=true;
              try{
                const r=await client.from('gi_map_reports').update({state:sel.value}).eq('id',row.id).eq('state',row.state).select('id').single();
                if(!valid())return;if(r.error)throw Error();
                row.state=sel.value;card.className='gi-event '+row.state;
                if(activePanel==='map')void loadSites(true);else refresh(true)
              }catch{if(valid()){sel.value=row.state;node(card,'small','Būsena nepasikeitė. Atverkite istoriją iš naujo.')}}finally{sel.disabled=false}
            };
            node(card,'p',row.description).style.whiteSpace='pre-wrap';
            node(card,'small',row.id.slice(0,8).toUpperCase()+' · '+(row.permit?'Nr. '+row.permit:'Leidimas nenurodytas'));
            const at=btn(card,'Taškas · '+coords(row),()=>focus([row]));at.title='Rodyti tikslų pranešimo tašką';
            if(row.email){const details=node(card,'details');node(details,'summary','Kontaktas atsakymui');node(details,'p',row.email)}
            media(card,row,valid,resources,offset===0&&feed.children.length<=2)
          }
          offset+=data.length;note.textContent='Rodoma '+feed.children.length+' iš '+count;
          if(offset<count)btn(note,'Ankstesni pranešimai',next)
        }catch{if(valid()){note.textContent='Istorijos gauti nepavyko. ';btn(note,'Pakartoti',next)}}
      }
      void next();
      try{
        let record=site;
        if(!site.total){
          const res=await client.from('gi_map_sites').select('*').eq('site_id',site.site_id).single();
          if(!valid())return;if(!res.data)throw Error();record=res.data
        }
        node(intro,'strong',record.permit?'Leidimo Nr. '+record.permit:'Leidimas nenurodytas');
        node(intro,'p','Pranešimai · '+record.total+'   /   Nuotraukos · '+record.photos+'   /   Vaizdo įrašai · '+record.videos);
        node(intro,'small','Vietą sistema parenka pagal atstumą ir leidimą. Paspaudę koordinates matysite tikslų tašką.');
        if(record.permit){
          const {data,error}=await client.from('gi_map_sites').select('*').eq('permit',record.permit).order('latest',{ascending:false});
          if(!valid())return;if(error)throw Error();
          if(data?.length>1)btn(intro,'Visos šio leidimo vietos · '+data.length,()=>siteList(data))
        }
      }catch{if(valid())node(intro,'small','Susijusių vietų patikrinti nepavyko.')}
    }

    function refresh(force=false){
      if(!staff()||!currentUser||activePanel!=='incidents'){clear();return}
      if(owner!==currentUser.id){reset();owner=currentUser.id}
      if(!force&&(busy||$('giMapInbox')?.querySelector('details[open]')))return
      void load()
    }
    async function load(){
      clear();busy=true;
      const seq=epoch,isCurrent=()=>seq===epoch&&staff()&&owner===currentUser?.id;
      const box=$('giMapInbox');if(!box){busy=false;return}box.hidden=false;
      const h=node(box,'h3','Žemėlapio pranešimai');
      node(box,'p','Tik GI administratoriui ir koordinatoriui. Nuotraukas bei kontaktus naudokite tik pranešimui patikrinti.','small');
      const bar=node(box,'div');bar.style.cssText='display:flex;flex-wrap:wrap;gap:8px;align-items:center';
      const pick=node(bar,'select');pick.setAttribute('aria-label','Pranešimų būsena');pick.style.width='auto';
      for(const [code,label] of Object.entries(names))pick.add(new Option(label,code));
      pick.value=state;pick.onchange=()=>{state=pick.value;page=0;refresh(true)};
      btn(bar,'Atnaujinti',()=>refresh(true));
      const note=node(box,'p','Gaunami pranešimai…','small');note.setAttribute('role','status');
      try{
        let q=client.from('gi_map_reports').select('id,site_id,technical,created_at,description,latitude,longitude,email,permit,photo_count,video_ext,video_seconds,video_bytes,state',{count:'exact'});
        if(state!=='all')q=q.eq('state',state);
        const {data,error,count}=await q.order('created_at',{ascending:false}).order('id').range(20*page,20*page+19);
        if(!isCurrent())return;
        if(error)throw error;
        if(!data.length&&page){page--;refresh(true);return}
        h.textContent+=' · '+count;
        note.textContent=data.length?'Atverkite įrašą, kad pamatytumėte vietą, nuotraukas ir kontaktą.':'Šioje grupėje pranešimų nėra.';
        for(const row of data){
          const card=node(box,'details',null,'card');card.style.overflowWrap='anywhere';
          const summary=node(card,'summary');
          node(summary,'b',new Date(row.created_at).toLocaleString('lt-LT',{timeZone:'Europe/Vilnius',dateStyle:'short',timeStyle:'short'})+' · '+names[row.state]);
          node(summary,'div',row.description.slice(0,100)+(row.description.length>100?'…':'')+' · Nuotr. '+row.photo_count+(row.video_ext?' · ▶ '+row.video_seconds+' s':''),'small');
          const msg=node(card,'p',row.description);msg.style.whiteSpace='pre-wrap';
          const coords=[row.latitude,row.longitude].map(v=>Number(v).toFixed(6));
          const link=node(card,'a','Rodyti tašką · '+coords.join(', '));link.href='https://giriuinspekcija.lt/kirtimu-zemelapis/#vieta-'+coords.join('-').replaceAll('.','_');link.target='_blank';link.rel='noopener noreferrer';
          if(row.permit)node(card,'p','Žemėlapyje pasirinktas leidimas Nr. '+row.permit);
          node(card,'p',row.email?'El. paštas atsakymui – '+row.email:'Kontaktas nepaliktas');
          node(card,'p','Pranešimas '+row.id.slice(0,8).toUpperCase(),'small');
          if(!row.technical)btn(card,'Vietos istorija',()=>historyFor(row));
          media(card,row,isCurrent,urls);
          const label=node(card,'label','Pranešimo būsena');
          const sel=node(label,'select');
          for(const [code,text] of Object.entries(names))if(code!=='all')sel.add(new Option(text,code));
          sel.value=row.state;
          sel.onchange=async()=>{
            sel.disabled=true;
            try{
              const r=await client.from('gi_map_reports').update({state:sel.value}).eq('id',row.id).eq('state',row.state).select('id').single();
              if(r.error)throw r.error;if(isCurrent())refresh(true)
            }catch{if(isCurrent()){sel.disabled=false;sel.value=row.state;note.textContent='Būsena nepakeista. Atnaujinkite sąrašą.'}}
          }
        }
        if(page)btn(box,'Ankstesni',()=>{page--;refresh(true)});
        if(count>20*(page+1))btn(box,'Kiti',()=>{page++;refresh(true)})
      }catch{if(isCurrent())note.textContent='Pranešimų gauti nepavyko. Bandykite atnaujinti.'}
      finally{if(seq===epoch)busy=false}
    }
    return {reset,refresh,clear,loadSites,detach,hasLayer:()=>!!layerOwner}
  })();
  function renderIncidents() {
    mapInbox.refresh();
    const expanded=new Set([...$('incidentsList').querySelectorAll('details[data-incident-id][open]')].map(el=>el.dataset.incidentId));
    // Capture at render time, not request start: the user may open a case
    // or type while the asynchronous workspace refresh is in flight.
    const caseDrafts=new Map();
    $('incidentsList').querySelectorAll('form[data-delegate-incident]').forEach(form=>{
      if(form.closest('details')?.open)caseDrafts.set(form.dataset.delegateIncident,{
        person:form.elements.person.value,details:form.elements.details.value,
        focus:form.contains(document.activeElement)?document.activeElement.name:null
      });
    });
    $('incidentsList').innerHTML=incidents.length?incidents.map(v=>{
      const owner=members.find(m=>m.id===v.reporter_id);
      return '<details class="card incident-compact" data-incident-id="'+escapeHTML(v.id)+'"'+(expanded.has(v.id)?' open':'')+'><summary><b>'+escapeHTML(incidentCategoryLabel[v.category]||v.category)+'</b><span class="small">'+escapeHTML(v.status==='draft'?tr('Juodraštis'):tr('Pateikta'))+'</span><span class="incident-preview">'+escapeHTML(v.description||'')+'</span></summary>'
        +(staff()?tr('<p class="small">Pateikė: ')+escapeHTML(owner?personName(owner):v.reporter_id===currentUser?.id?tr('Aš'):tr('Naudotojas'))+'</p>':'')
        +'<p>'+escapeHTML(v.description)+'</p>'
        +(v.latitude!==null&&v.longitude!==null?tr('<p class="small">Išsaugota vieta: ')+escapeHTML(v.latitude)+'; '+escapeHTML(v.longitude)+(v.extra_points?.length?' · '+(1+v.extra_points.length)+tr(' taškai'):'')+'</p><button type="button" class="outline" data-saved-map="'+escapeHTML(v.id)+tr('">Atverti žemėlapį</button>'):'')
        +(v.status==='submitted'?'<p>'+thread.link('incident',v.id,tr('Atverti kortelę ir istoriją'))+'</p>':'')
        +(v.observed_at?'<p class="small">'+escapeHTML(window.giDeadlines.display(v.observed_at))+tr(' (Vilniaus laiku)')+(Date.parse(v.observed_at)>Date.parse(v.created_at)+10*60*1000?tr(' · Įvykio laikas vėlesnis nei registravimo laikas; patikslinkite.'):'')+'</p>':'')
        +'<button class="outline" type="button" data-photos="'+escapeHTML(v.id)+tr('">Nuotraukos</button><div data-gallery></div>')
        +caseActions(v)
        +(v.status==='draft'&&v.reporter_id===currentUser?.id
          ?'<button type="button" class="outline" data-edit-incident="'+escapeHTML(v.id)+tr('">Redaguoti juodraštį</button>'):'')
        +'</details>';
    }).join(''):tr('<p class="card">Pranešimų dar nėra.</p>');
    $('incidentsList').querySelectorAll('form[data-delegate-incident]').forEach(form=>{
      const draft=caseDrafts.get(form.dataset.delegateIncident);if(!draft)return;
      form.closest('details').open=true;
      if([...form.elements.person.options].some(o=>o.value===draft.person))form.elements.person.value=draft.person;
      else if(draft.person){form.elements.person.add(new Option(tr('Vykdytojas nebeprieinamas – pasirinkite iš naujo'),draft.person,true,true));form.elements.person.selectedOptions[0].disabled=true;form.elements.person.setCustomValidity(tr('Pasirinkite prieinamą vykdytoją.'));form.elements.person.addEventListener('change',()=>form.elements.person.setCustomValidity(''),{once:true});}
      form.elements.details.value=draft.details;
      if(draft.focus&&form.elements[draft.focus])form.elements[draft.focus].focus({preventScroll:true});
    });
  }
  function renderPendingMembers() {
    if(!staff())return;
    const others=members.filter(p=>p.id!==currentUser?.id);
    const intentNames={new_candidate:tr('Naujas kandidatas'),existing_volunteer:tr('Jau savanoriauja'),unspecified:tr('Nenurodyta')};
    const activityNames={field:tr('Išvykos / fiksavimas'),advocacy:tr('Advokacija'),gis:'GIS',communications:tr('Komunikacija'),other:tr('Kita')};
    const rankNames={pradedantysis:tr('Pradedantysis'),patyres:tr('Patyręs'),vyriausias:tr('Vyriausias'),regiono_vadas:tr('Regiono vadas')};
    const person=p=>{
      const e=memberEmails[p.id];
      return '<b>'+escapeHTML(personName(p))+'</b>'
        +'<p class="small">'+escapeHTML(e?.email||tr('El. paštas nežinomas'))
        +' · '+escapeHTML(e?.verified?tr('El. paštas patvirtintas'):tr('El. paštas dar nepatvirtintas'))+'</p>'
        +tr('<p class="small">Anketoje: ')+escapeHTML(intentNames[p.membership_intent]||tr('Nenurodyta'))
        +' · '+escapeHTML(activityNames[p.preferred_activity]||tr('Kita'))
        +(p.region_label?' · '+escapeHTML(p.region_label):'')+'</p>';
    };
    const pending=others.filter(p=>p.role==='pending'&&(!p.registration_state||p.registration_state==='active'));
    const stopped=others.filter(p=>p.role==='pending'&&['withdrawn','rejected'].includes(p.registration_state));
    const candidates=others.filter(p=>p.role==='candidate');
    const pendingRows=pending.map(p=>{
      const id=escapeHTML(p.id),existing=p.membership_intent==='existing_volunteer';
      const verified=memberEmails[p.id]?.verified===true;
      return '<article class="card">'+person(p)
        +'<p class="small">'+(verified?tr('Statusas anketoje nėra patikrinimas. Patikrinkite žmogų.')
          :tr('El. paštas nepatvirtintas – savanorio teisių suteikti negalima.'))+'</p>'
        +'<div class="actions">'
        +(verified?'<button type="button" data-approve-'+(existing?'volunteer':'candidate')+'="'+id+'">'
          +(existing?tr('Patvirtinti kaip savanorį'):tr('Priimti kandidatu'))+'</button>'
          +'<button type="button" class="outline" data-approve-'+(existing?'candidate':'volunteer')+'="'+id+'">'
          +(existing?tr('Priimti kandidatu'):tr('Patvirtinti kaip savanorį'))+'</button>':'')
        +'<button type="button" class="outline" data-reject-registration="'+id+tr('">Atmesti registraciją</button>')
        +'</div></article>';
    }).join('');
    const stoppedRows=stopped.map(p=>'<article class="card">'+person(p)
      +tr('<p class="small">Registracija: ')+escapeHTML(p.registration_state==='withdrawn'?tr('atšaukta paties naudotojo'):tr('atmesta koordinatoriaus'))+'</p>'
      +'<button class="outline" type="button" data-restore-registration="'+escapeHTML(p.id)+tr('">Atkurti registracijos prašymą</button>')
      +(admin()&&memberEmails[p.id]?.verified===false
        ?'<button class="outline" type="button" data-purge-invalid="'+escapeHTML(p.id)+tr('">Išvalyti klaidingą adresą</button>'):'')
      +'</article>').join('');
    const memberLink=p=>'<button type="button" class="outline member-work-link" data-member-work="'+escapeHTML(p.id)+tr('">Darbai ir terminai ↗</button>');
    const candidateRows=candidates.map(p=>'<article class="card">'+person(p)
      +tr('<p class="small">Kandidatas – tik specialiai pažymėtos demonstracinės užduotys.</p>')
      +(admin()?'':memberLink(p))
      +'<button type="button" data-promote-candidate="'+escapeHTML(p.id)+tr('">Patvirtinti kaip savanorį</button>')
      +'</article>').join('');
    const projectForm=p=>{
      if(projectDefaults===null)return tr('<p class="small">Projektų nustatymai nepasiekiami.</p>');
      const id=escapeHTML(p.id), d=projectDefaults[p.id],today=window.giDeadlines.inputValue(new Date()).slice(0,10);
      return tr('<details><summary>Numatytasis projektas: ')+escapeHTML(d?d.project_label+(d.ends_on?tr(' iki ')+d.ends_on:''):tr('Bendra veikla'))+'</summary>'
        +'<form data-project-default="'+id+tr('"><label class="field">Projektas<input name="project" required minlength="2" maxlength="120" value="')+escapeHTML(d?.project_label||'')+'" placeholder="ALF"></label>'
        +tr('<label class="field">Nuo<input type="date" name="start" required value="')+escapeHTML(today)+'"></label>'
        +tr('<label class="field">Iki (nebūtina)<input type="date" name="end" value="')+escapeHTML(d?.ends_on||'')+'"></label>'
        +tr('<p class="small">Taikoma naujiems įrašams pagal darbo datą. Ankstesni įrašai nekeičiami.</p><button type="submit">Išsaugoti projektą</button>')
        +(d?'<button type="button" class="outline" data-project-disable="'+id+tr('">Išjungti priskyrimą</button>'):'')+'</form></details>';
    };
    const managed=admin()?others.filter(p=>['candidate','volunteer','coordinator'].includes(p.role)||memberAccessStates?.[p.id]?.suspended).map(p=>{
      const id=escapeHTML(p.id);
      return '<article class="card">'+person(p)
        +tr('<p class="small">Dabartinis vaidmuo: ')+escapeHTML(roleNames[p.role]||p.role)
        +(p.volunteer_rank?' · '+escapeHTML(rankNames[p.volunteer_rank]||p.volunteer_rank):'')+'</p>'
        +memberLink(p)
        +(memberAccessStates?.[p.id]&&p.role!=='admin'&&(memberAccessStates[p.id].suspended||((p.registration_state||'active')==='active'&&['candidate','volunteer','coordinator'].includes(p.role)))
          ?'<div class="actions"><span class="small">'+(memberAccessStates[p.id].suspended?tr('Prieiga sustabdyta'):tr('Prieiga aktyvi'))+'</span><button class="outline" type="button" data-account-access="'+id+'">'+(memberAccessStates[p.id].suspended?tr('Atkurti prieigą'):tr('Sustabdyti prieigą'))+'</button></div>':'')
        +(p.id===nomination?'<button type="button" data-appoint-reviewer="'+id+tr('">Suteikti valandų tvirtinimo teisę</button>'):'')
        +tr('<div class="form-inline"><select aria-label="Keisti vaidmenį" data-role-select="')+id+'">'
        +['pending','candidate','volunteer','coordinator'].map(role=>
          '<option value="'+role+'"'+(p.role===role?' selected':'')+'>'+escapeHTML(roleNames[role]||role)+'</option>').join('')
        +'</select><button type="button" data-change-role="'+id+tr('">Patvirtinti vaidmens pakeitimą</button></div>')
        +(['candidate','volunteer'].includes(p.role)?
          tr('<div class="form-inline"><select aria-label="Savanorio laipsnis" data-rank-select="')+id+'">'
          +Object.keys(rankNames).filter(k=>p.role!=='candidate'||k==='pradedantysis').map(rank=>
            '<option value="'+rank+'"'+(p.volunteer_rank===rank?' selected':'')+'>'+escapeHTML(rankNames[rank])+'</option>').join('')
          +'</select><button class="outline" type="button" data-rank-change="'+id+tr('">Patvirtinti laipsnį</button></div>')
          :'')
        +(p.role==='volunteer'
          ?'<div class="actions"><button type="button" class="outline" data-doc-permission="'+id+'">'
           +(p.can_prepare_documents?tr('Atšaukti raštų rengimo teisę'):tr('Leisti rengti raštų projektus'))+'</button></div>'
          :'')+projectForm(p)+'</article>';
    }).join(''):'';
    $('pendingMembers').innerHTML=tr('<h3>Laukia peržiūros (')+pending.length+')</h3>'
      +(pendingRows||tr('<p class="small">Naujų registracijų nėra.</p>'))
      +tr('<hr><h3>Atšauktos / atmestos (')+stopped.length+')</h3>'
      +(stoppedRows||tr('<p class="small">Nėra atšauktų registracijų.</p>'))
      +tr('<hr><h3>Kandidatai (')+candidates.length+')</h3>'
      +(candidateRows||tr('<p class="small">Patvirtintų kandidatų nėra.</p>'))
      +(admin()?tr('<hr><h3>Vaidmenys ir papildomos teisės</h3>')
        +tr('<p class="small">Laipsnis nesuteikia dokumentų prieigos. Registracijos atmetimas nėra „Supabase“ paskyros ištrynimas.</p>')
        +(managed||tr('<p class="small">Nėra valdomų narių.</p>')):
        tr('<hr><h3>Narių darbai</h3>')+others.filter(p=>['volunteer','coordinator','admin'].includes(p.role)&&p.registration_state==='active')
          .map(p=>'<article class="card"><b>'+escapeHTML(personName(p))+'</b>'+memberLink(p)+'</article>').join(''));
  }
  const feedbackCategoryLabels={klaida:tr('Klaida'),pasiulymas:tr('Pasiūlymas'),klausimas:tr('Klausimas')};
  async function loadNewFeedbackPage(page) {
    const attachmentField=feedbackAttachmentAvailable?',attachment_path':'';
    const result=await client.from('gi_feedback_review')
      .select('id,reports,task_id,resolved_at,resolution,gi_feedback!example_id(category,message'+attachmentField+')',{count:'exact'})
      .is('resolved_at',null).is('task_id',null)
      .order('last_report_at',{ascending:true}).order('id',{ascending:true})
      .range(page*FEEDBACK_PAGE_SIZE,(page+1)*FEEDBACK_PAGE_SIZE-1);
    if(result.error||!Number.isSafeInteger(result.count)||result.count<0||!Array.isArray(result.data))return {error:true};
    const lastPage=Math.max(0,Math.ceil(result.count/FEEDBACK_PAGE_SIZE)-1);
    if(page>lastPage)return loadNewFeedbackPage(0);
    return {data:result.data,count:result.count,page};
  }
  async function openNewFeedbackPage(page) {
    if(!staff()||feedbackPageBusy||page<0||page*FEEDBACK_PAGE_SIZE>=feedbackNewCount)return;
    const actor=currentUser?.id,revision=++feedbackPageRevision;
    feedbackPageBusy=true;
    $('feedbackQueuePrev').disabled=$('feedbackQueueNext').disabled=true;
    try {
      const result=await loadNewFeedbackPage(page);
      if(currentUser?.id!==actor||!staff()||revision!==feedbackPageRevision)return;
      if(result.error){toast(tr('Skaitiklio nepavyko atnaujinti.'),true);return;}
      feedbackNewRows=result.data;feedbackNewCount=result.count;feedbackPage=result.page;
      navigation.refreshFeedback();
    } catch {
      if(currentUser?.id===actor&&staff()&&revision===feedbackPageRevision)
        toast(tr('Skaitiklio nepavyko atnaujinti.'),true);
    } finally {
      if(currentUser?.id===actor&&staff()&&revision===feedbackPageRevision){
        feedbackPageBusy=false;renderFeedback();
      }
    }
  }
  function renderFeedback() {
    clearFeedbackImage();
    // The review list may update while the user is reading or editing a note.
    // Retain expanded rows and unsent task drafts across DOM replacement.
    const expandedQueue=new Set([...$('feedbackQueue').querySelectorAll('details[data-feedback-id][open]')]
      .map(el=>el.dataset.feedbackId));
    const expandedArchive=new Set([...$('feedbackList').querySelectorAll('details[data-feedback-report][open]')]
      .map(el=>el.dataset.feedbackReport));
    const feedbackDrafts=new Map([...$('feedbackQueue').querySelectorAll('form[data-feedback-create]')].map(form=>[
      form.dataset.feedbackCreate,{visible:!form.hidden,title:form.querySelector('[name="title"]')?.value||'',
        note:form.querySelector('[name="note"]')?.value||''}
    ]));
    const activeFeedback=document.activeElement?.closest?.('form[data-feedback-create]');
    const focusedDraft=activeFeedback?{id:activeFeedback.dataset.feedbackCreate,name:document.activeElement.name}:null;
    $('feedbackQueuePanel').hidden=!staff();
    const newIds=new Set(feedbackNewRows.map(g=>g.id));
    const resolved=feedbackGroups.filter(g=>g.resolved_at&&!newIds.has(g.id));
    const linked=feedbackGroups.filter(g=>!g.resolved_at&&g.task_id&&!newIds.has(g.id));
    const groups=[...feedbackNewRows,...linked,...(feedbackShowResolved?resolved:[])];
    $('feedbackQueueCount').textContent=feedbackNewCount>0?'('+feedbackNewCount+tr(' naujos)'):'';
    $('feedbackQueuePrev').hidden=feedbackPage===0;
    $('feedbackQueueNext').hidden=!((feedbackPage+1)*FEEDBACK_PAGE_SIZE<feedbackNewCount);
    $('feedbackQueuePrev').disabled=$('feedbackQueueNext').disabled=feedbackPageBusy;
    $('feedbackResolvedToggle').textContent=feedbackShowResolved?tr('Slėpti išspręstas'):tr('Rodyti išspręstas (')+resolved.length+')';
    $('feedbackQueue').innerHTML=groups.map(g=>{
      const full=String(g.gi_feedback?.message||'');
      const preview=full.length>95?full.slice(0,95)+'…':full;
      return '<details class="feedback-item" data-feedback-id="'+escapeHTML(g.id)+'"><summary><b class="feedback-tag">'+escapeHTML(feedbackCategoryLabels[g.gi_feedback?.category]||g.gi_feedback?.category||tr('Pastaba'))+'</b>'
        +'<span class="feedback-snippet">'+escapeHTML(preview)+'</span>'
        +'<span class="small">×'+Number(g.reports||1)+'</span></summary>'
        +'<p>'+escapeHTML(full)+'</p>'
        +feedbackImageButton(g.gi_feedback?.attachment_path)
        +(g.resolved_at?tr('<p class="small">Sprendimas: ')+escapeHTML(g.resolution||tr('Išspręsta'))+'</p>':'<div class="actions">'
          +(g.task_id?tr('<span class="small">Užduotis ')+escapeHTML(g.task_id.slice(0,8))+'</span>'
            :'<button type="button" class="outline" data-feedback-start="'+escapeHTML(g.id)+tr('">Sukurti užduotį</button>'))
          +'<button type="button" class="outline" data-feedback-resolve="'+escapeHTML(g.id)+tr('">Užrašyti sprendimą</button></div>'))
        +(!g.resolved_at&&!g.task_id?'<form class="feedback-create" data-feedback-create="'+escapeHTML(g.id)+'" hidden>'
          +tr('<label class="field">Užduoties pavadinimas<input name="title" required minlength="3" maxlength="140" placeholder="Ką konkrečiai pataisyti?"></label>')
          +tr('<label class="field">Ką reikės padaryti<textarea name="note" required minlength="5" maxlength="6000" rows="4" placeholder="Aiškus rezultatas ir patikros kriterijus"></textarea></label>')
          +tr('<button type="submit">Įkelti užduotį peržiūrai</button></form>'):'')
        +'</details>';
    }).join('')||(feedbackNewCount===null?'':tr('<p class="small">Šiuo metu neišnagrinėtų pastabų nėra.</p>'));
    $('feedbackTitle').textContent=staff()?tr('Pastabų istorija'):tr('Mano pastabos');
    const shown=feedback.slice(0,feedbackVisibleCount);
    $('feedbackList').innerHTML=shown.length?shown.map(item=>{
      const who=members.find(m=>m.id===item.reporter_id);
      const message=String(item.message||'');
      const preview=message.length>105?message.slice(0,105)+'…':message;
      return '<details class="feedback-item" data-feedback-report="'+escapeHTML(item.id)+'"><summary><b class="feedback-tag">'+escapeHTML(feedbackCategoryLabels[item.category]||item.category)+'</b>'
        +'<span class="feedback-snippet">'+escapeHTML(preview)+'</span>'
        +'<span class="small">'+escapeHTML(new Date(item.created_at).toLocaleDateString(displayLocale(),{timeZone:'Europe/Vilnius'}))+'</span></summary>'
        +'<p>'+escapeHTML(message)+'</p>'
        +feedbackImageButton(item.attachment_path)
        +(staff()?tr('<p class="small">Pateikė: ')+escapeHTML(who?personName(who):tr('Testuotojas'))+'</p>':'')
        +'</details>';
    }).join(''):tr('<p class="small">Pastabų dar nėra.</p>');
    $('feedbackMore').hidden=feedback.length<=feedbackVisibleCount;
    $('feedbackMore').textContent=tr('Rodyti daugiau (')+Math.max(0,feedback.length-feedbackVisibleCount)+')';
    $('feedbackQueue').querySelectorAll('details[data-feedback-id]').forEach(el=>{
      el.open=expandedQueue.has(el.dataset.feedbackId);
      const form=el.querySelector('form[data-feedback-create]');
      const draft=feedbackDrafts.get(el.dataset.feedbackId);
      if(form&&draft){
        form.hidden=!draft.visible;
        form.querySelector('[name="title"]').value=draft.title;
        form.querySelector('[name="note"]').value=draft.note;
      }
    });
    $('feedbackList').querySelectorAll('details[data-feedback-report]').forEach(el=>{
      el.open=expandedArchive.has(el.dataset.feedbackReport);
    });
    if(focusedDraft&&['title','note'].includes(focusedDraft.name)){
      const form=[...$('feedbackQueue').querySelectorAll('form[data-feedback-create]')]
        .find(el=>el.dataset.feedbackCreate===focusedDraft.id);
      form?.querySelector('[name="'+focusedDraft.name+'"]')?.focus({preventScroll:true});
    }
  }
  $('feedbackQueuePrev').addEventListener('click',()=>void openNewFeedbackPage(feedbackPage-1));
  $('feedbackQueueNext').addEventListener('click',()=>void openNewFeedbackPage(feedbackPage+1));
  $('feedbackResolvedToggle').addEventListener('click',()=>{
    if(!staff())return;
    feedbackShowResolved=!feedbackShowResolved;
    renderFeedback();
  });
  $('feedbackMore').addEventListener('click',()=>{
    feedbackVisibleCount+=10;
    renderFeedback();
  });

  function assignmentActions(task,{inbox=false,secondary=false}={}){
    if(!staff()||!['proposed','pool','assigned'].includes(task.status))return '';
    const id=escapeHTML(task.id),key=(inbox?'inbox-':'')+id;
    const selectable=members.filter(m=>(['volunteer','coordinator','admin'].includes(m.role)
      ||(m.role==='candidate'&&task.candidate_safe))&&memberEmails[m.id]?.verified===true&&memberAssignable(m.id));
    const self=staff()&&Boolean(currentUser?.id)&&(memberEmails[currentUser.id]?.verified===true||Boolean(currentUser.email_confirmed_at));
    if(self&&!selectable.some(m=>m.id===currentUser.id))
      selectable.unshift({...profile,id:currentUser.id});
    return '<div class="task-assignment">'
      +(!secondary&&task.status==='proposed'&&self?'<button type="button" data-assign-self="'+id+tr('">Sau</button>'):'')
      +(!secondary&&task.status==='pool'&&!task.assigned_to?'<button type="button" data-step="claim" data-id="'+id+tr('">Prisiimti sau</button>'):'')
      +'<details class="assignment-picker" data-ui-key="assign-'+key+tr('"><summary aria-label="Priskirti savanoriui"><b>Priskirti</b></summary>')
      +tr('<div class="form-inline"><select aria-label="Pasirinkite vykdytoją" data-person="')+id+'">'
      +tr('<option value="">Pasirinkite žmogų</option>')
      +selectable.map(m=>'<option value="'+escapeHTML(m.id)+'"'+(task.assigned_to===m.id?' selected':'')+'>'
        +escapeHTML(personName(m))+(m.id===currentUser?.id?tr(' (aš)'):m.role==='candidate'?tr(' (kandidatas)'):'')+'</option>').join('')
      +'</select><button type="button" data-assign="'+id+tr('">Priskirti</button></div></details>')
      +(task.status==='proposed'?(inbox
        ?tr('<button class="outline" type="button" aria-label="Patvirtinti į fondą" data-ai-approve="')+id+tr('">Į fondą</button>')
        :tr('<button class="outline" type="button" aria-label="Skelbti fonde" data-step="publish" data-id="')+id+tr('">Į fondą</button>')):'')
      +'</div>';
  }
  async function handleStaffAssignment(button,task){
    if(!staff()||mutationInFlight||!task||!['proposed','pool','assigned'].includes(task.status))return;
    const self=Boolean(button.dataset.assignSelf);
    const choice=self?currentUser?.id:button.closest('article')?.querySelector('[data-person]')?.value;
    const target=members.find(m=>m.id===choice)||(choice===currentUser?.id?profile:null);
    const verified=memberEmails[choice]?.verified===true||(choice===currentUser?.id&&Boolean(currentUser.email_confirmed_at));
    if(!target||!verified||(!self&&!memberAssignable(choice))
      ||!(['volunteer','coordinator','admin'].includes(target.role)||(target.role==='candidate'&&task.candidate_safe)))
      return toast(tr('Pasirinkite patvirtintą vykdytoją.'),true);
    if(choice===task.assigned_to)return toast(tr('Vykdytojas jau paskirtas.'));
    if(!self&&!await ask(tr('Priskirti užduotį žmogui „')+personName(target)+'“?'))return;
    const actor=currentUser.id;
    const ok=await run(async()=>{
      if(loading)await refreshFinished;
      if(currentUser?.id!==actor)throw Error(tr('Paskyra pasikeitė.'));
      const result=await client.rpc(task.status==='proposed'?'gi_assign_proposed_task':'gi_assign_task',{p_id:task.id,p_volunteer:choice});
      if(result.error){
        const actual=await client.from('gi_tasks').select('id,assigned_to,status').eq('id',task.id).maybeSingle();
        if(!actual.error&&actual.data?.assigned_to===choice&&actual.data.status==='assigned')return {data:actual.data,error:null};
      }
      return result;
    },self?tr('Užduotis priskirta jums.'):tr('Užduotis priskirta: ')+personName(target));
    if(ok&&self)showTaskToastLink(task.id);
  }
  function buttonsFor(task,{management=true,personal=true}={}){
    const id=escapeHTML(task.id);
    let markup='';
    const staffEditable=staff()&&['proposed','pool','assigned'].includes(task.status);
    if(staffEditable&&management){
      const safeButton=(!task.assigned_to&&['proposed','pool'].includes(task.status))
        ?'<details class="candidate-options" data-ui-key="candidate-'+id+tr('"><summary>Kandidato prieiga</summary>')
          +'<button class="outline" type="button" data-candidate-task="'+id+'">'
          +(task.candidate_safe?tr('Atšaukti kandidato galimybę'):tr('Leisti užduotį kandidatui'))
          +'</button></details>':'';
      markup+=(task.status==='assigned'&&task.assigned_to!==currentUser?.id?'<div class="actions"><button class="outline" type="button" data-step="unassign" data-id="'+id+tr('">Atšaukti paskyrimą</button></div>'):'')+safeButton;
    }
    if(management&&staff() && ['proposed','pool','assigned','accepted','in_progress','returned'].includes(task.status)){
      markup+='<details data-ui-key="due-'+id+'"><summary>'+ (task.due_at?tr('Keisti terminą'):tr('Nustatyti terminą')) +'</summary>'
        +tr('<label class="field">Data ir laikas<input aria-label="Užduoties terminas" type="datetime-local" data-due="')+id+'"'
        +(task.due_at?' value="'+window.giDeadlines.inputValue(task.due_at)+'"':'')+'></label>'
        +'<div class="actions"><button type="button" data-set-due="'+id+tr('">Išsaugoti terminą</button>')
        +(task.due_at?'<button class="outline" type="button" data-clear-due="'+id+tr('">Pašalinti terminą</button>'):'')
        +'</div></details>';
    }
    if(personal&&!staff() && !task.assigned_to && task.status==='pool' &&
      (profile?.role!=='candidate'||task.candidate_safe)){
      markup+='<div class="actions"><button type="button" data-step="claim" data-id="'+id+tr('">Pasiimti užduotį</button></div>');
    }
    if(personal&&task.assigned_to===currentUser?.id){
      if(task.status==='assigned')markup+='<div class="actions">'
        +tr('<button type="button" aria-label="Priimti užduotį" data-step="accept" data-id="')+id+tr('">Priimti</button></div>');
      if(['accepted','returned'].includes(task.status))markup+='<div class="actions">'
        +'<button type="button" data-step="start" data-id="'+id+tr('">Pradėti / tęsti</button></div>');
      if(task.status==='in_progress')markup+='<form data-submit-result="'+id+'">'
        +tr('<label class="field">Atlikto darbo rezultatas<textarea name="result" required minlength="10" maxlength="6000" placeholder="Kas atlikta?"></textarea></label>')
        +tr('<button type="submit">Pateikti rezultatą</button></form>');
    }
    if(management&&task.assigned_to===currentUser?.id&&task.status==='assigned')
      markup+='<div class="actions"><button type="button" class="outline" data-step="decline" data-id="'+id+tr('">Atsisakyti užduoties</button></div>');
    if(personal&&staff()&&task.status==='submitted'&&task.assigned_to!==currentUser?.id){
      markup+=tr('<p class="small">Galite kartu patvirtinti jums leidžiamus laiko įrašus arba atskirai peržiūrėti valandas.</p>')
        +'<div class="actions"><button type="button" data-joint-approve="'+id+'">'
        +tr('Patvirtinti rezultatą ir laiką</button>')
        +'<button type="button" class="outline" data-step="approve" data-id="'+id+tr('">Patvirtinti tik rezultatą</button>')
        +'<button type="button" class="outline" data-step="return" data-id="'+id+tr('">Grąžinti taisyti</button></div>');
    }
    if(personal&&staff()&&task.status==='submitted'&&task.assigned_to===currentUser?.id)
      markup+=tr('<p class="small">Jūsų rezultatą turi patvirtinti kitas koordinatorius.</p>');
    return markup;
  }
  function timeEntry(task){
    if(task.assigned_to!==currentUser?.id ||
       !['assigned','accepted','in_progress','submitted','returned','approved'].includes(task.status))return '';
    return tr('<div class="actions"><button type="button" class="outline" aria-label="Pridėti darbo laiką" data-time-for-task="')+escapeHTML(task.id)+'">'
      +tr('Laikas</button></div>');
  }
  // ChatGPT suggestions remain proposed until staff explicitly publishes them.
  // Escaping is mandatory: proposal bodies originate outside the application.
  function taskDescription(task,prefix='description-'){
    const full=String(task.details||'');
    if(full.length<=110)return '<p class="task-description">'+escapeHTML(full)+'</p>';
    return '<details class="task-description-toggle" data-ui-key="'+prefix+escapeHTML(task.id)+tr('"><summary aria-label="Rodyti visą aprašymą arba suskleisti">')
      +'<span class="description-preview">'+escapeHTML(full.slice(0,105))+'…</span>'
      +'<span class="description-full">'+escapeHTML(full)+'</span></summary></details>';
  }
  function renderAiProposals(){
    if(!staff())return;
    const list=$('aiProposalList');
    $('aiProposalCount').textContent=agentProposals.length
      ?agentProposals.length+(agentProposals.length===30?tr(' pirmųjų'):tr(' laukia')):tr('0 laukia');
    list.innerHTML=agentProposals.length
      ?agentProposals.map(t=>{
        const importance=t.priority==='high'?tr('Svarbi'):t.priority==='low'?tr('Mažesnė'):tr('Įprasta');
        const due=t.due_at?tr('<p class="small"><b>Terminas:</b> ')
          +escapeHTML(window.giDeadlines.display(t.due_at)+tr(' (Vilniaus laiku)'))+'</p>':'';
        const source=String(t.source_ref||'');
        const gmail=/^agent:gmail\/([0-9a-f]{16})$/.exec(source);
        const sourceLink=gmail
          ?'<p class="small"><a href="https://mail.google.com/mail/u/?authuser=giriuinspekcija%40gmail.com#all/'
            +encodeURIComponent(gmail[1])+tr('" target="_blank" rel="noopener noreferrer">Atidaryti šaltinio laišką (tik su GI Gmail prieiga)</a></p>')
          :'';
        return '<article class="task" data-ai-task="'+escapeHTML(t.id)+'">'
          +'<div class="row"><span class="tag proposed">'+(gmail?tr('Iš GI Gmail'):tr('ChatGPT pasiūlymas'))+'</span>'
          +'<span class="small">'+escapeHTML(importance)+'</span></div>'
          +'<h3>'+escapeHTML(t.title)+'</h3>'
          +taskDescription(t,'ai-description-')+sourceLink+due
          +assignmentActions({...t,status:'proposed'},{inbox:true})+'</article>';
      }).join('')
      :tr('<p class="small">Kol kas nėra naujų ChatGPT pasiūlymų. Paprašykite ChatGPT pateikti užduotis GI komandai ir atnaujinkite šį sąrašą.</p>');
  }
  function renderTasks(){
    const list=$('taskList');
    const currentView=taskFilter==='pool'&&!ownerFilter&&!searchText&&dueFilter==='all'?'pool'
      :taskFilter==='all'&&ownerFilter==='mine'&&!searchText&&dueFilter==='all'?'mine'
      :taskFilter==='all'&&!ownerFilter&&!searchText&&dueFilter==='all'?'all':null;
    $('taskQuickViews').querySelectorAll('[data-task-view]').forEach(button=>
      button.setAttribute('aria-pressed',String(button.dataset.taskView===currentView)));
    const mine=tasks.filter(t=>!taskLocked(t)&&t.assigned_to===currentUser?.id);
    const pool=tasks.filter(t=>!taskLocked(t)&&t.status==='pool'&&!t.assigned_to).length;
    const active=mine.filter(t=>['assigned','accepted','in_progress','returned'].includes(t.status)).length;
    const submitted=staff()?tasks.filter(t=>!taskLocked(t)&&t.status==='submitted').length
      :mine.filter(t=>t.status==='submitted').length;
    $('taskSummary').innerHTML=tr('<span><b>Rodomų:</b> ')+tasks.length+'</span>'
      +tr('<span><b>Mano aktyvios:</b> ')+active+'</span>'
      +tr('<span><b>Užduočių fonde:</b> ')+pool+'</span>'
      +tr('<span><b>Rezultatų peržiūra:</b> ')+submitted+'</span>';
    const eligible=new Set(tasks.filter(t=>!t.archived_at).map(t=>t.id));
    for(const id of lifecycleSelected)if(!eligible.has(id))lifecycleSelected.delete(id);
    if(!staff()||taskFilter==='archived'){lifecycleSelecting=false;lifecycleSelected.clear();}
    $('taskArchiveView').setAttribute('aria-pressed',String(taskFilter==='archived'));
    updateLifecycleSelection();
    if(!tasks.length){
      list.innerHTML=tr('<div class="card"><p>Užduočių pagal pasirinktą filtrą nėra.</p></div>');return;
    }
    const order={proposed:0,pool:1,assigned:2,accepted:3,in_progress:4,returned:5,submitted:6,approved:7};
    const sorted=[...tasks].sort((a,b)=>(order[a.status]??9)-(order[b.status]??9));
    list.innerHTML=sorted.map(t=>{
      const owner=members.find(p=>p.id===t.assigned_to);
      let due='';
      if(t.due_at){
        const end=new Date(t.due_at),late=!taskLocked(t)&&end.getTime()<Date.now()&&!['approved','submitted'].includes(t.status);
        due=tr('<p class="small"><b>Terminas:</b> ')+escapeHTML(window.giDeadlines.display(end)+tr(' (Vilniaus laiku)'))
          +(late?tr(' · Terminas praėjęs'):'')+'</p>';
      }
      const compactDescription=taskDescription(t);
      const locked=taskLocked(t), id=escapeHTML(t.id);
      const controls=locked?'':buttonsFor(t,{management:false})+timeEntry(t);
      const management=locked?'':buttonsFor(t,{personal:false});
      const assigned=t.status==='assigned';
      const secondaryAssignment=!locked&&assigned?assignmentActions(t,{secondary:true}):'';
      const lifecycleActions=staff()?(t.archived_at
        ?'<button type="button" class="outline" data-lifecycle="restore" data-lifecycle-id="'+id+tr('">Atkurti</button>')
        :t.status!=='approved'&&t.status!=='cancelled'
          ?'<button type="button" class="outline" data-lifecycle="cancel" data-lifecycle-id="'+id+tr('">Atšaukti užduotį</button>'):''):'';
      const corner=staff()&&!t.archived_at?(lifecycleSelecting
        ?tr('<label class="task-select-label"><input type="checkbox" aria-label="Pasirinkti užduotį archyvavimui" data-select-task="')+id+'"'+(lifecycleSelected.has(t.id)?' checked':'')+'></label>'
        :'<button type="button" class="outline task-archive-x" data-lifecycle="archive" data-lifecycle-id="'+id+tr('" title="Archyvuoti" aria-label="Archyvuoti užduotį">×</button>')):'';
      const created=t.created_at?tr('<p class="task-created small">Sukurta: ')+escapeHTML(window.giDeadlines.display(t.created_at))+'</p>':'';
      return '<article class="task" data-task="'+escapeHTML(t.id)+'">'
        +'<div class="row"><span class="tag '+escapeHTML(t.status)+'">'
          +escapeHTML(t.archived_at?tr('Archyvuota · ')+(statusNames[t.status]||t.status):(statusNames[t.status]||t.status))+'</span>'
        +'<span class="small">'+escapeHTML(t.priority==='high'?tr('Svarbu'):t.priority==='low'?tr('Maža svarba'):tr('Įprasta'))+'</span>'+corner+'</div>'
        +'<h3>'+thread.link('task',t.id,t.title)+'</h3>'+created+compactDescription+due
        +(t.assigned_to===currentUser?.id?tr('<p class="small task-owner"><b>Paskirta man</b></p>')
          :staff()?tr('<p class="small task-owner">Vykdytojas: ')+escapeHTML(owner?personName(owner):t.assigned_to?tr('Priskirtas savanoris'):tr('Nepaskirta'))+'</p>':'')
        +(t.candidate_safe?tr('<p class="small">Kandidatui suteikta prieiga</p>'):'')
        +(t.feedback_text?tr('<p class="alert">Koordinatoriaus pastaba: ')+escapeHTML(t.feedback_text)+'</p>':'')
        +(t.result_text?tr('<p class="small"><b>Rezultatas:</b> ')+escapeHTML(t.result_text)+'</p>':'')
        +(t.case_id?'<p class="small">'+(cases.find(c=>c.id===t.case_id)?thread.link('incident',cases.find(c=>c.id===t.case_id).incident_id,tr('Susietas įvykis')):tr('Susietas atvejis – užduoties kortelėje'))+'</p>':'')
        +'<div class="task-toolbar">'
        +(!locked&&!assigned?assignmentActions(t):'')
        +(controls?'<div class="task-primary-actions">'+controls+'</div>':'')
        +'<details class="task-actions-more task-overflow" data-ui-key="manage-'+escapeHTML(t.id)+tr('"><summary aria-label="Kiti veiksmai ir istorija" title="Kiti veiksmai ir istorija">⋯</summary><div class="task-overflow-content">')
        +secondaryAssignment+management+lifecycleActions
        +'<details class="task-actions-more" data-ui-key="history-'+escapeHTML(t.id)+'">'
        +tr('<summary>Veiksmų istorija</summary>')
        +'<button type="button" class="ghost" data-load-history="'+escapeHTML(t.id)+tr('">Bandyti dar kartą / atnaujinti</button>')
        +'<div data-task-history="'+escapeHTML(t.id)+'" class="small">'
        +(taskHistoryCache.has(t.id)?taskHistoryCache.get(t.id):tr('Atverkite istoriją, jei reikia matyti ankstesnius veiksmus.'))
        +'</div></details></div></details></div></article>';
    }).join('');
  }
  function updateLifecycleSelection(){
    $('taskBulkToggle').hidden=!staff()||taskFilter==='archived'||!tasks.some(t=>!t.archived_at);
    $('taskBulkToggle').textContent=lifecycleSelecting?tr('Baigti atranką'):tr('Atrinkti');
    $('taskBulkArchive').hidden=!staff()||!lifecycleSelecting;
    $('taskBulkArchive').disabled=!lifecycleSelected.size||mutationInFlight;
    $('taskBulkArchive').textContent=tr('Archyvuoti (')+lifecycleSelected.size+')';
  }
  function resetLifecycleSelection(){
    lifecycleSelecting=false;lifecycleSelected.clear();updateLifecycleSelection();
  }
  async function performLifecycle(action,ids){
    if(!staff()||mutationInFlight||!ids.length||ids.length>50)return;
    const actor=currentUser?.id,selected=[...new Set(ids)].sort();
    if(!selected.every(id=>tasks.some(t=>t.id===id)))return;
    const labels={archive:tr('Archyvuoti'),restore:tr('Atkurti'),cancel:tr('Atšaukti užduotį')};
    let reason=action==='archive'?'Pašalinta iš aktyvaus sąrašo':action==='restore'?'Atkurta iš archyvo':null;
    if(action==='cancel'){
      reason=await ask(tr('Kodėl užduoties nebereikia vykdyti? Valandos ir istorija išliks.'),{input:true,action:labels[action]});
      if(!reason||reason.trim().length<3||reason.trim().length>1000)return toast(tr('Įrašykite 3–1000 simbolių priežastį.'),true);
      reason=reason.trim();
    }else if(!await ask(action==='archive'?tr('Archyvuoti ')+selected.length+tr(' užduotį (-is)? Darbo laikas ir istorija išliks. Galėsite atkurti.'):tr('Atkurti pasirinktą užduotį? Atšaukta užduotis liks atšaukta.'),{action:labels[action]}))return;
    if(currentUser?.id!==actor||!staff()||mutationInFlight)return;
    const signature=JSON.stringify([actor,action,selected,reason]);
    if(lifecycleRetry?.signature!==signature)lifecycleRetry={signature,id:crypto.randomUUID()};
    const request=lifecycleRetry.id;
    await run(async()=>{
      const result=await client.rpc('gi_task_lifecycle',{p_ids:selected,p_action:action,p_reason:reason,p_request:request});
      if(!result.error&&currentUser?.id===actor){lifecycleRetry=null;lifecycleSelecting=false;lifecycleSelected.clear();}
      return result;
    },n=>labels[action]+': '+Number(n||0)+tr(' užduočių. Istorija išsaugota.'));
  }
  $('taskBulkToggle').addEventListener('click',()=>{
    if(!staff()||mutationInFlight)return;
    const state=captureWorkspaceUi();lifecycleSelecting=!lifecycleSelecting;lifecycleSelected.clear();renderTasks();restoreWorkspaceUi(state);
  });
  $('taskBulkArchive').addEventListener('click',()=>performLifecycle('archive',[...lifecycleSelected]));
  $('taskList').addEventListener('change',event=>{
    const input=event.target.closest('[data-select-task]');
    if(!input||!staff()||!lifecycleSelecting)return;
    if(input.checked){if(lifecycleSelected.size>=50){input.checked=false;return toast(tr('Vienu metu galima atrinkti iki 50 užduočių.'),true);}lifecycleSelected.add(input.dataset.selectTask);}
    else lifecycleSelected.delete(input.dataset.selectTask);
    updateLifecycleSelection();
  });
  $('taskArchiveView').addEventListener('click',()=>{
    if(loading||mutationInFlight||!approved())return;
    const next=taskFilter==='archived'?'all':'archived';
    resetLifecycleSelection();taskFilter=next;dueFilter='all';taskCursor=null;tasks=[];
    $('taskStatusFilter').value=next;$('taskDueFilter').value='all';
    refreshWorkspace();
  });
  // Prevent duplicate taps and show a persistent, local confirmation even when
  // the updated button disappears after a status transition.
  async function run(call,successMessage=tr('Veiksmas išsaugotas.')) {
    if(mutationInFlight)return false;
    if(navigator.onLine===false){toast(tr('Nėra interneto ryšio. Bandykite prisijungę.'),true);return false;}
    mutationInFlight=true;
    const button=lastControl?.isConnected?lastControl:document.activeElement?.closest('button');
    const clearBusy=busy(button,button?.closest('#incidentForm')?(button.value==='submit'?tr('Pateikiama…'):tr('Saugomas juodraštis…')):tr('Saugoma…'));
    toast(tr('Išsaugoma…'));
    try {
      notice('');
      const result=await call();
      if(result?.error)throw result.error;
      // The server already confirmed the write. A later UI refresh failure must
      // never be reported as a failed write (which invites accidental retries).
      taskHistoryCache.clear();
      const msg=typeof successMessage==='function'?successMessage(result?.data):successMessage;
      let refreshed=false;
      try{
        if(loading)await refreshFinished;
        refreshed=await refreshWorkspace();
      }catch(refreshError){
        if(expiredSession(refreshError))endExpiredSession();
      }
      if(!refreshed){
        toast(msg);
        notice(tr('Veiksmas išsaugotas serveryje, bet ekranas neatsinaujino. Spauskite „Atnaujinti“; to paties veiksmo nekartokite.'),true);
        return true;
      }
      toast(msg);
      return true;
    } catch(error) {
      if(expiredSession(error)){endExpiredSession();return false;}
      const message=tr('Nepavyko atlikti veiksmo: ')+(error?.message||tr('Nežinoma klaida'));
      toast(message,true);
      return false;
    } finally {
      clearBusy();
      mutationInFlight=false;
    }
  }
  function onSignIn(){
    if(signInFlight)return signInFlight;
    signInFlight=loadSignedIn().finally(()=>{signInFlight=null;$('authLoading').hidden=true;});
    return signInFlight;
  }
  async function loadSignedIn() {
    if(!client){notice(tr('Nepavyko įkelti prisijungimo bibliotekos. Patikrinkite ryšį.'),true);return;}
    const {data,error}=await client.auth.getUser();
    if(passwordRecovery)return;
    if(error || !data.user){await googleProviderReady;if(!passwordRecovery)showLoggedOut();return;}
    if(loading)await refreshFinished;
    currentUser=data.user;thread.afterLogin();
    window.giI18n?.markClean($('authForm'));
    updateAccountSwitcher();
    clearSignupWaiting();
    showSignupWaiting();
    // Email-link registrations have no password until verified; Google OAuth does not require one.
    const providers = data.user.app_metadata?.providers || [];
    const googleLogin = providers.includes('google');
    if(!await checkAccessState())return;
    const check=await client.rpc('gi_password_needed');
    if(passwordRecovery||currentUser?.id!==data.user.id)return;
    $('authLoading').hidden=true;
    if(check.error){
      $('appView').hidden=true;
      $('authView').hidden=true;
      recoverWorkspace(check.error);
      return;
    }
    if(check.data===true && !googleLogin){
      $('authView').hidden=true;
      $('appView').hidden=true;
      $('passwordSetupView').hidden=false;
      $('passwordResetView').hidden=true;
      notice(tr('El. paštas patvirtintas. Susikurkite slaptažodį ir tęskite.'));
      return;
    }
    $('passwordSetupView').hidden=true;
    $('passwordResetView').hidden=true;
    $('authView').hidden=true;
    $('appView').hidden=false;
    document.body.classList.add('signed-in');
    await refreshWorkspace();
  }

  async function refreshGoogleProvider() {
    $('googleLoginPanel').hidden=true;
    $('googleSeparator').hidden=true;
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),6000);
    try {
      const res=await fetch(URL+'/auth/v1/settings',{headers:{apikey:KEY},cache:'no-store',signal:controller.signal});
      if(!res.ok)return;
      const settings=await res.json();
      const enabled=settings?.external?.google===true;
      $('googleLoginPanel').hidden=!enabled;
      $('googleSeparator').hidden=!enabled;
    }catch {}finally{clearTimeout(timeout);}
  }
  $('googleLogin').addEventListener('click',async()=>{
    const button=$('googleLogin');
    button.disabled=true;
    try{
      if(!client)throw new Error(tr('Prisijungimas nepasiekiamas.'));
      thread.rememberRoute();
      const {error}=await client.auth.signInWithOAuth({
        provider:'google',options:{
          redirectTo:window.location.origin+window.location.pathname,
          queryParams:{prompt:'select_account'}
        }
      });
      if(error)throw error;
    }catch(error){
      notice(tr('Google prisijungimo klaida: ')+(error?.message||tr('bandykite dar kartą')),true);
      button.disabled=false;
    }
  });
  function selectAuthMode(mode){
    if(!['signup','login'].includes(mode))return;
    authMode=mode;
    const signup=mode==='signup';
    $('authTitle').textContent=signup?tr('Tapkite „Girių inspekcijos“ savanoriu'):tr('Prisijungimas');
    $('fullNameField').hidden=!signup;
    $('fullName').required=signup;
    $('fullName').setCustomValidity('');
    $('signupDetails').hidden=!signup;
    $('emailConfirmField').hidden=!signup;
    $('emailConfirm').required=signup;
    $('emailHelp').hidden=!signup;
    $('authIntro').textContent=signup
      ?tr('Užpildykite anketą, pasirinkite slaptažodį ir patvirtinkite el. paštą.')
      :tr('Prisijunkite su Google paskyra arba el. paštu ir slaptažodžiu.');
    $('membershipIntent').required=signup;
    $('loginPasswordField').hidden=signup;
    $('password').required=!signup;
    $('signupPasswordField').hidden=!signup;
    $('signupPasswordConfirmField').hidden=!signup;
    $('signupPassword').required=signup;
    $('signupPasswordConfirm').required=signup;
    $('authSubmit').hidden=false;
    $('authSubmit').disabled=false;
    $('authSubmit').textContent=signup?tr('Registruotis'):tr('Prisijungti');
    updateOtpButton();
    $('showSignup').className=signup?'':'outline';
    $('showLogin').className=signup?'outline':'';
    $('showSignup').setAttribute('aria-pressed',String(signup));
    $('showLogin').setAttribute('aria-pressed',String(!signup));
    $('forgotPassword').hidden=signup;
    $('password').value='';
    showSignupWaiting();
    notice('');
  }
  selectAuthMode('login');
  const googleProviderReady=refreshGoogleProvider();
  $('showSignup').addEventListener('click',()=>selectAuthMode('signup'));
  $('showLogin').addEventListener('click',()=>selectAuthMode('login'));
  window.setInterval(updateOtpButton,1000);
  window.addEventListener('storage',event=>{
    if(event.key===OTP_COOLDOWN_KEY)updateOtpButton();
  });

  function authError(error){
    switch(error?.code) {
      case 'invalid_credentials':
        return tr('Neteisingas el. paštas arba programėlės slaptažodis. Jei dar neturite paskyros, pasirinkite „Registruotis“.');
      case 'email_not_confirmed':
        return tr('Pirmiausia patvirtinkite paskyrą el. paštu. Patikrinkite ir šlamšto aplanką.');
      case 'email_address_not_authorized':
        return tr('Registracijos laiškų siuntimas šiam adresui dar neįjungtas. GI administratorius turi sukonfigūruoti SMTP arba Google prisijungimą.');
      case 'over_email_send_rate_limit':
        return tr('Pasiektas laiškų siuntimo limitas. Palaukite ir nebandykite pakartotinai kas kelias sekundes. Jei paskyra jau patvirtinta, rinkitės „Jau turiu paskyrą“.');
      case 'over_request_rate_limit':
        return tr('Per daug prisijungimo užklausų. Nebandykite siųsti pakartotinai iškart. Jei jau turite paskyrą, rinkitės „Jau turiu paskyrą“.');
      case 'user_already_exists':
        return tr('Paskyra jau sukurta. Rinkitės „Jau turiu paskyrą“ arba atkurkite slaptažodį.');
      default:
        return error?.message || tr('Nepavyko atlikti veiksmo.');
    }
  }
  function likelyEmailTypo(email) {
    // Catch known typos before the email provider accepts a request.
    // Unknown real domains must stay allowed; existence is proven via confirmation link.
    // Do not silently correct addresses or reject unknown/legitimate mail domains.
    const at=email.lastIndexOf('@');
    if(at<1)return null;
    const domain=email.slice(at+1).toLowerCase();
    const fixes={
      'gmail.con':'gmail.com',
      'gmail.cmo':'gmail.com',
      'gmial.com':'gmail.com',
      'outlook.con':'outlook.com',
      'hotmail.con':'hotmail.com',
      'yahoo.con':'yahoo.com'
    };
    return fixes[domain]?email.slice(0,at+1)+fixes[domain]:null;
  }

  function updateEmailHint() {
    if(authMode!=='signup')return;
    const email=$('email').value.trim().toLowerCase();
    const confirmEmail=$('emailConfirm').value.trim().toLowerCase();
    const typo=likelyEmailTypo(email);
    let msg=tr('Abu el. pašto adresai turi sutapti.');
    if(typo)msg=tr('Gal turėjote omenyje „')+typo+tr('“? Pataisykite prieš registruodamiesi.');
    else if(email && !$('email').checkValidity()) msg=tr('Įveskite taisyklingą el. pašto adresą.');
    else if(confirmEmail && confirmEmail!==email)msg=tr('Adresai nesutampa – patikrinkite abi eilutes.');
    else if(email && confirmEmail && email===confirmEmail)msg=tr('Adresai sutampa. Laišką gausite tik jei pašto dėžutė egzistuoja.');
    $('emailHelp').textContent=msg;
    $('emailHelp').classList.toggle('invalid',!!typo||!!(confirmEmail&&confirmEmail!==email));
  }
  $('email').addEventListener('input',updateEmailHint);
  $('emailConfirm').addEventListener('input',updateEmailHint);

  async function checkSignedInAfterEmail() {
    if(!client)return notice(tr('Prisijungimas nepasiekiamas. Patikrinkite ryšį.'),true);
    const button=$('checkSignupStatus');
    button.disabled=true;
    try {
      const {data,error}=await client.auth.getSession();
      if(error)throw error;
      if(data?.session?.user) {
        await onSignIn();
        return;
      }
      $('signupWaitingStatus').textContent=
        tr('Šioje naršyklėje prisijungimo dar nėra. Atidarykite laiško nuorodą. Jeigu ją atidarėte kitame telefone ar naršyklėje, ten užbaikite slaptažodžio kūrimą, o čia prisijunkite su slaptažodžiu.');
    } catch(error) {
      $('signupWaitingStatus').textContent=tr('Nepavyko patikrinti šio įrenginio prisijungimo: ')+(error?.message||tr('Nežinoma klaida'))+tr('. Bandykite dar kartą.');
    } finally {button.disabled=false;}
  }
  $('checkSignupStatus').addEventListener('click',checkSignedInAfterEmail);
  $('resendSignupEmail').addEventListener('click',async()=>{
    if(otpRequestInFlight||otpRemainingSeconds()>0)return;
    if(!client||!signupWaiting?.email)return;
    otpRequestInFlight=true;
    const until=setOtpCooldown();
    try{
      const {error}=await client.auth.resend({
        type:'signup',email:signupWaiting.email,
        options:{emailRedirectTo:window.location.origin+window.location.pathname}
      });
      if(error)throw error;
      $('signupWaitingStatus').textContent=tr('Patvirtinimo laiškas užsakytas dar kartą. Patikrinkite el. paštą.');
      notice('');
    }catch(error){
      if(!['over_email_send_rate_limit','over_request_rate_limit'].includes(error?.code))
        clearOtpCooldownIfOwned(until);
      notice(authError(error),true);
    }finally{otpRequestInFlight=false;updateOtpButton();}
  });
  $('editSignupEmail').addEventListener('click',()=>{
    const email=signupWaiting?.email||'';
    clearSignupWaiting(); showSignupWaiting();
    $('email').value=email; $('emailConfirm').value='';
    updateEmailHint(); $('email').focus();
    notice(tr('Pataisykite el. paštą ir pakartokite jį antroje eilutėje. Nauja užklausa bus leidžiama pasibaigus siuntimo pertraukai.'));
  });
  $('stopSignup').addEventListener('click',()=>{
    clearSignupWaiting(); $('authForm').reset(); showSignupWaiting(); updateEmailHint();
    notice(tr('Pildymą sustabdėte. Jau išsiųsto laiško tai neatšaukia; paskyra gali likti sistemoje. Jei norite pašalinti paskyrą, rašykite info@giriuinspekcija.lt.'));
  });

  $('editProfileName').addEventListener('click',()=>void openOwnProfileName());
  $('completeProfileName').addEventListener('click',()=>void openOwnProfileName());
  $('profileNameRetry').addEventListener('click',()=>void openOwnProfileName());
  $('profileNameClose').addEventListener('click',()=>{if(!ownProfileNameSaving)$('profileNameDialog').close();});
  $('profileNameDialog').addEventListener('cancel',event=>{if(ownProfileNameSaving)event.preventDefault();});
  for(const id of ['fullName','profileFullName'])$(id).addEventListener('input',()=>$(id).setCustomValidity(''));
  $('profileNameForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!client||!currentUser||ownProfileNameSaving||$('profileNameSave').disabled)return;
    const checked=checkFullNameField($('profileFullName'));
    if(!checked.valid){$('profileNameStatus').textContent=checked.error;return;}
    const actor=currentUser.id,revision=++ownProfileNameRevision;
    ownProfileNameSaving=true;
    $('profileNameClose').disabled=true;$('profileFullName').disabled=true;
    $('profileNameRetry').hidden=true;$('profileNameStatus').textContent=tr('Išsaugoma…');
    const done=busy($('profileNameSave'),tr('Išsaugoma…'));
    try{
      const {data,error}=await client.rpc('gi_update_my_full_name',{p_full_name:checked.value});
      if(actor!==currentUser?.id||revision!==ownProfileNameRevision)return;
      if(error)throw error;
      if(!data||typeof data.full_name!=='string'||data.needs_completion!==false)
        throw Error(tr('Nepavyko patvirtinti išsaugojimo.'));
      ownProfileName=data;ownProfileNameOwner=actor;
      profile={...profile,display_name:data.full_name};
      syncOwnProfileNameControls();$('profileNameDialog').close();
      window.giI18n?.markClean($('profileNameForm'));
      toast(tr('Vardas ir pavardė išsaugoti.'));
      void refreshWorkspace();
    }catch(error){
      if(actor!==currentUser?.id||revision!==ownProfileNameRevision)return;
      if(expiredSession(error)){endExpiredSession();return;}
      $('profileNameStatus').textContent=navigator.onLine===false
        ?tr('Nėra interneto ryšio. Įvesti duomenys liko formoje. Prisijunkite ir bandykite dar kartą.')
        :tr('Nepavyko išsaugoti vardo ir pavardės. Patikrinkite duomenis bei paskyros prieigą ir bandykite dar kartą.');
    }finally{
      if(actor===currentUser?.id&&revision===ownProfileNameRevision){
        ownProfileNameSaving=false;$('profileNameClose').disabled=false;$('profileFullName').disabled=false;done();
      }
    }
  });
  $('authForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!client)return notice(tr('Prisijungimas nepasiekiamas. Patikrinkite ryšį.'),true);
    const signup=authMode==='signup';
    const email=$('email').value.trim().toLowerCase();
    const nameCheck=signup?checkFullNameField($('fullName')):null;
    if(signup&&!nameCheck.valid)return notice(nameCheck.error,true);
    const name=nameCheck?.value||'';
    const password=$('password').value;
    const signupPassword=$('signupPassword').value;
    const signupPasswordConfirm=$('signupPasswordConfirm').value;
    const suggestedEmail=likelyEmailTypo(email);
    if(signup&&suggestedEmail){
      $('email').focus();
      updateEmailHint();
      return notice(tr('Pataisykite el. paštą į „')+suggestedEmail+tr('“ (jei tai jūsų adresas). Laiškas dar nesiųstas.'),true);
    }
    if(signup&&email!==$('emailConfirm').value.trim().toLowerCase()){
      $('emailConfirm').focus();
      updateEmailHint();
      return notice(tr('El. pašto adresai nesutampa. Pakartokite teisingą adresą.'),true);
    }
    if(signup&&signupPassword.length<8)return notice(tr('Slaptažodžiui reikia bent 8 simbolių.'),true);
    if(signup&&signupPassword!==signupPasswordConfirm)return notice(tr('Slaptažodžiai nesutampa.'),true);
    const membershipIntent=$('membershipIntent').value;
    if(signup&&!['new_candidate','existing_volunteer'].includes(membershipIntent))
      return notice(tr('Pasirinkite, ar esate naujas kandidatas, ar jau savanoriaujate.'),true);
    if(signup&&(otpRequestInFlight||otpRemainingSeconds()>0)){
      updateOtpButton();
      return notice(tr('Laiško užklausa jau pateikta arba dar galioja laukimo laikotarpis. Patikrinkite savo paštą.'));
    }
    let reservedUntil=0;
    if(signup){
      otpRequestInFlight=true;
      reservedUntil=setOtpCooldown();
    } else $('authSubmit').disabled=true;
    try{
      if(signup){
        const {data,error}=await client.auth.signUp({
          email,password:signupPassword,
          options:{
            emailRedirectTo:window.location.origin+window.location.pathname,
            data:{
              full_name:name,membership_intent:membershipIntent,
              preferred_activity:$('preferredActivity').value,
              region_label:$('regionLabel').value.trim()
            }
          }
        });
        if(error)throw error;
        $('signupPassword').value='';
        $('signupPasswordConfirm').value='';
        if(data?.session)await onSignIn();
        else {rememberSignupWaiting(email);showSignupWaiting();notice('');}
      }else{
        const result=await client.auth.signInWithPassword({email,password});
        if(result.error)throw result.error;
        if(result.data?.session)await onSignIn();
        else notice(tr('Prisijungimas nepatvirtintas. Patikrinkite el. paštą.'),true);
      }
    }catch(error){
      if(signup&&!['over_email_send_rate_limit','over_request_rate_limit'].includes(error?.code)){
        clearOtpCooldownIfOwned(reservedUntil);
      }
      notice(authError(error),true);
    }finally{
      if(signup)otpRequestInFlight=false;
      if(authMode!=='signup'){
        $('authSubmit').disabled=false;
        $('authSubmit').textContent=tr('Prisijungti');
      }else updateOtpButton();
    }
  });

  $('passwordSetupForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!currentUser||!client)return notice(tr('Pirmiausia patvirtinkite savo el. paštą.'),true);
    const p=$('initialPassword').value,p2=$('initialPasswordConfirm').value;
    if(p.length<8)return notice(tr('Slaptažodis turi būti bent 8 simbolių.'),true);
    if(p!==p2)return notice(tr('Slaptažodžiai nesutampa.'),true);
    const btn=$('passwordSetupForm').querySelector('button[type=submit]');
    btn.disabled=true;
    try{
      const {error}=await client.auth.updateUser({password:p});
      if(error)throw error;
      $('initialPassword').value='';
      $('initialPasswordConfirm').value='';
      await onSignIn();
      notice(tr('Slaptažodis sukurtas. Dabar turite „Girių inspekcija“ paskyrą.'));
    }catch(error){notice(authError(error),true)}
    finally{btn.disabled=false;}
  });

  $('forgotPassword').addEventListener('click',async()=>{
    if(!client)return notice(tr('Prisijungimo biblioteka nepasiekiama.'),true);
    const email = $('email').value.trim();
    if(!email || !$('email').checkValidity())return notice(tr('Įrašykite teisingą el. pašto adresą.'),true);
    const btn=$('forgotPassword');btn.disabled=true;
    try{
      const {error}=await client.auth.resetPasswordForEmail(email,{
        redirectTo:window.location.origin+window.location.pathname
      });
      if(error)throw error;
      notice(tr('Jeigu paskyra egzistuoja ir el. laiškų siuntimas įjungtas, gausite slaptažodžio atkūrimo nuorodą.'));
    }catch(error){notice(authError(error),true)}
    finally{btn.disabled=false;}
  });
  function displayPasswordReset(){
    $('authLoading').hidden=true;
    passwordRecovery=true;
    updateAccountSwitcher();
    $('authView').hidden=true;
    $('appView').hidden=true;
    $('passwordResetView').hidden=false;
    notice(tr('Įveskite naują šios programėlės slaptažodį.'));
  }
  $('passwordResetForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!passwordRecovery || !client)return;
    const newPassword=$('newPassword').value;
    if(newPassword.length<8)return notice(tr('Slaptažodžiui reikia bent 8 simbolių.'),true);
    if(newPassword!==$('newPasswordConfirm').value)return notice(tr('Slaptažodžiai nesutampa.'),true);
    try{
      const {error}=await client.auth.updateUser({password:newPassword});
      if(error)throw error;
      $('passwordResetForm').reset();
      passwordRecovery=false;
      await client.auth.signOut({scope:'local'});
      showLoggedOut();
      selectAuthMode('login');
      notice(tr('Slaptažodis pakeistas. Dabar prisijunkite su naujuoju.'),false);
    }catch(error){notice(authError(error),true)}
  });

  // Switch only this browser's session; leave other devices signed in.
  let switchingAccount=false;
  async function switchAccount() {
    if(switchingAccount)return;
    const button=$('switchAccount');
    switchingAccount=true;
    button.disabled=true;
    $('logout').disabled=true;
    try {
      if(!client)throw new Error(tr('Prisijungimo biblioteka nepasiekiama. Patikrinkite ryšį.'));
      const {data,error}=await client.auth.getSession();
      if(error)throw error;
      if(data?.session){
        const result=await client.auth.signOut({scope:'local'});
        if(result.error)throw result.error;
      }
      passwordRecovery=false;
      clearSignupWaiting();
      $('authForm').reset();
      $('passwordSetupForm').reset();
      $('passwordResetForm').reset();
      showLoggedOut();
      selectAuthMode('login');
      $('email').value='';
      notice(tr('Galite prisijungti kita paskyra.'));
      $('email').focus();
    }catch(error){
      notice(tr('Nepavyko pakeisti paskyros: ')+(error?.message||tr('Nežinoma klaida')),true);
    }finally{
      switchingAccount=false;
      button.disabled=false;
      $('logout').disabled=false;
    }
  }
  $('switchAccount').addEventListener('click',switchAccount);
  $('logout').addEventListener('click',switchAccount);
  $('workspaceRetry').addEventListener('click',async()=>{
    if(!currentUser||loading||signInFlight)return;
    const retry=$('workspaceRetry');retry.disabled=true;
    try{if($('appView').hidden)await onSignIn();else await refreshWorkspace();}
    catch(error){if(currentUser)recoverWorkspace(error);}
    finally{retry.disabled=false;}
  });
  $('refresh').addEventListener('click',async()=>{
    if(loading)return;
    const done=busy($('refresh'),'…');
    try{await refreshWorkspace();}finally{done();}
  });
  $('dueReminderButtons').addEventListener('click',e=>{
    const button=e.target.closest('[data-when]');
    if(!button||loading)return;
    $('taskStatusFilter').value='assigned';$('taskSearch').value='';$('taskDueFilter').value=button.dataset.when;
    $('taskOwnerFilter').value='mine';$('taskSearchForm').requestSubmit();
  });
  $('feedbackQueue').addEventListener('click',async e=>{
    const b=e.target.closest('button');if(!b||!staff()||mutationInFlight)return;
    if(b.dataset.feedbackStart){
      const form=b.closest('details')?.querySelector('[data-feedback-create]');
      if(!form)return;
      form.hidden=!form.hidden;
      if(!form.hidden)form.querySelector('input[name="title"]').focus({preventScroll:true});
      return;
    }
    if(!b.dataset.feedbackResolve)return;
    const note=await ask(tr('Koks šios pastabos sprendimas?'),{input:true,action:tr('Išsaugoti sprendimą')});
    if(!note||note.trim().length<3)return;
    return run(()=>client.rpc('gi_review_feedback_group',{
      p_id:b.dataset.feedbackResolve,p_action:'resolve',p_title:null,p_note:note.trim(),p_priority:'normal'
    }),tr('Sprendimas išsaugotas.'));
  });
  $('feedbackQueue').addEventListener('submit',event=>{
    const form=event.target.closest('[data-feedback-create]');
    if(!form||!staff())return;
    event.preventDefault();
    if(mutationInFlight)return;
    const data=new FormData(form),title=String(data.get('title')||'').trim();
    const note=String(data.get('note')||'').trim();
    if(title.length<3||title.length>140||note.length<5||note.length>6000)
      return toast(tr('Įveskite pavadinimą ir aiškų aprašymą.'),true);
    return run(()=>client.rpc('gi_review_feedback_group',{
      p_id:form.dataset.feedbackCreate,p_action:'task',p_title:title,p_note:note,p_priority:'normal'
    }),tr('Sukurta užduotis koordinatoriaus peržiūrai.'));
  });
  $('taskQuickViews').addEventListener('click',event=>{
    const button=event.target.closest('[data-task-view]');
    if(!button||!approved()||loading)return;
    const view=button.dataset.taskView;
    if(!['mine','pool','all'].includes(view))return;
    resetLifecycleSelection();taskFilter=view==='pool'?'pool':'all';
    ownerFilter=view==='mine'?'mine':'';
    searchText='';dueFilter='all';taskCursor=null;tasks=[];
    $('taskSearchForm').reset();
    $('taskStatusFilter').value=taskFilter;
    $('taskOwnerFilter').value=ownerFilter;
    refreshWorkspace();
  });
  async function chooseTaskOwner(choice,{navigate=false}={}){
    if(!staff()||mutationInFlight)return;
    const actor=currentUser?.id;
    if(loading)await refreshFinished;
    if(currentUser?.id!==actor||!staff())return;
    if(navigate&&activePanel==='team'){
      const source=[...$('pendingMembers').querySelectorAll('[data-member-work]')].find(el=>el.dataset.memberWork===choice);
      memberReturn={actor,id:choice,taskFilter,ownerFilter,searchText,dueFilter,memberSearchTerm,
        top:source?.getBoundingClientRect().top,scroll:window.scrollY};
      $('returnToMember').hidden=false;
    }
    clearOwnerLookup();
    resetLifecycleSelection();
    ownerFilter=choice==='unassigned'?'':choice;
    taskFilter=choice==='unassigned'?'unassigned':'all';
    searchText='';dueFilter='all';taskCursor=null;tasks=[];
    $('taskSearchForm').reset();$('taskOwnerFilter').value=ownerFilter;$('taskStatusFilter').value=taskFilter;
    if(navigate)openPanel('tasks');
    await refreshWorkspace();
    if(navigate)$('tasksHeading').scrollIntoView({block:'start'});
  }
  function clearOwnerLookup(){
    ++ownerLookupRevision;clearTimeout(ownerLookupTimer);
    $('ownerLookup').open=false;$('ownerLookupName').value='';
    $('ownerLookupResults').replaceChildren();$('ownerLookupStatus').textContent='';
  }
  $('ownerLookup').addEventListener('toggle',()=>{
    if(!$('ownerLookup').open)clearOwnerLookup();
  });
  $('ownerLookupName').addEventListener('input',()=>{
    const revision=++ownerLookupRevision,actor=currentUser?.id;
    clearTimeout(ownerLookupTimer);
    const results=$('ownerLookupResults'),status=$('ownerLookupStatus');
    results.replaceChildren();status.textContent='';
    const term=$('ownerLookupName').value.trim().replace(/[\\%_*]/g,'');
    if(!staff()||term.length<2)return;
    status.textContent=tr('Ieškoma…');
    const current=()=>revision===ownerLookupRevision&&actor===currentUser?.id&&staff()&&$('ownerLookup').open;
    ownerLookupTimer=setTimeout(async()=>{
      if(!current())return;
      try{
        const {data,error}=await client.from('gi_profiles').select('id,display_name')
          .neq('role','pending').ilike('display_name','%'+term+'%').order('display_name').order('id').limit(26);
        if(!current())return;
        if(error)throw error;
        for(const member of data.slice(0,25)){
          const button=document.createElement('button');button.type='button';button.className='outline';
          button.textContent=personName(member);
          button.addEventListener('click',()=>{
            if(!current())return;
            selectedOwnerLabel={id:member.id,name:button.textContent};
            chooseTaskOwner(member.id);
          });
          results.append(button);
        }
        status.textContent=data.length>25?tr('Rodomi pirmi 25. Patikslinkite vardą.'):data.length?'':tr('Vykdytojų nerasta.');
      }catch{if(current())status.textContent=tr('Paieška nepavyko. Pakartokite paiešką.');}
    },250);
  });
  $('taskQuickOwner').addEventListener('change',event=>chooseTaskOwner(event.target.value));
  $('taskClearOwner').addEventListener('click',()=>chooseTaskOwner(''));
  $('returnToMember').addEventListener('click',async()=>{
    if(loading)await refreshFinished;
    const saved=memberReturn;
    if(!saved||!staff()||currentUser?.id!==saved.actor)return;
    ({taskFilter,ownerFilter,searchText,dueFilter,memberSearchTerm}=saved);
    taskCursor=null;tasks=[];resetLifecycleSelection();
    $('taskStatusFilter').value=taskFilter;$('taskSearch').value=searchText;
    $('taskDueFilter').value=dueFilter;$('memberSearch').value=memberSearchTerm;
    openPanel('team');
    if(!await refreshWorkspace()||currentUser?.id!==saved.actor||!staff()||activePanel!=='team')return;
    const source=[...$('pendingMembers').querySelectorAll('[data-member-work]')].find(el=>el.dataset.memberWork===saved.id);
    if(source&&Number.isFinite(saved.top)){
      source.focus({preventScroll:true});
      window.scrollBy(0,source.getBoundingClientRect().top-saved.top);
    }else window.scrollTo(0,saved.scroll);
  });
  $('taskSearchForm').addEventListener('submit',event=>{
    event.preventDefault();
    if(!approved()||loading)return;
    resetLifecycleSelection();taskFilter=$('taskStatusFilter').value;
    searchText=$('taskSearch').value.trim();ownerFilter=$('taskOwnerFilter').value;dueFilter=$('taskDueFilter').value;
    taskCursor=null;
    tasks=[];
    refreshWorkspace();
  });
  $('taskLoadMore').addEventListener('click',()=>{
    if(loading||!hasMoreTasks)return;
    refreshWorkspace({appendTasks:true});
  });
  $('memberSearchForm').addEventListener('submit',event=>{
    event.preventDefault();
    if(!staff())return;
    memberSearchTerm=$('memberSearch').value.trim().slice(0,80);
    refreshWorkspace();
  });
  $('clearMemberSearch').addEventListener('click',()=>{
    if(!staff())return;
    memberSearchTerm='';
    $('memberSearch').value='';
    refreshWorkspace();
  });
  $('withdrawRegistration').addEventListener('click',async()=>{
    if(!currentUser||profile?.role!=='pending'||profile?.registration_state!=='active')return;
    if(!await ask(tr('Atšaukti registracijos prašymą? Prieiga nebus suteikta. Paskyros duomenys nebus automatiškai ištrinti.')))return;
    await run(()=>client.rpc('gi_review_registration',{p_user:currentUser.id,p_action:'withdraw'}));
  });
  $('pendingRefresh').addEventListener('click',async()=>{
    await refreshWorkspace();
    if(profile?.role==='pending')notice(tr('Būsena nepasikeitė: laukiate koordinatoriaus patvirtinimo.'));
    else if(profile)notice(tr('Jūsų būsena: ')+(roleNames[profile.role]||profile.role)+'.');
  });
  $('activateMaster').addEventListener('click',async()=>{
    if(!client||!currentUser||profile?.role!=='pending')return;
    if(!await ask(tr('Aktyvuoti šios patvirtintos paskyros pagrindinio administratoriaus teises?')))return;
    await run(()=>client.rpc('gi_claim_first_admin'));
  });

  $('proposalForm').addEventListener('submit',event=>{
    event.preventDefault();
    if(!staff())return;
    const form=event.currentTarget,fd=new FormData(form);
    const destination=String(fd.get('destination')||'pool');
    const assignee=String(fd.get('assignee')||'');
    if(!['pool','assigned','proposed'].includes(destination))
      return toast(tr('Pasirinkite, kur dėti užduotį.'),true);
    const chosen=members.find(m=>m.id===assignee);
    if(destination==='assigned' && (!chosen
       || !['volunteer','coordinator','admin'].includes(chosen.role)
       || memberEmails[assignee]?.verified!==true||!memberAssignable(assignee))){
      $('newTaskAssignee').focus();
      return toast(tr('Pasirinkite patvirtintą savanorį.'),true);
    }
    run(async()=>{
      const deadline=String(fd.get('due')||'');
      if(!proposalRef)proposalRef=crypto.randomUUID();
      const result=await client.rpc('gi_submit_task',{
        p_due:deadline?window.giDeadlines.toInstant(deadline):null,
        p_title:String(fd.get('title')||''),p_details:String(fd.get('details')||''),
        p_priority:String(fd.get('priority')||'normal'),
        p_source_ref:'web-'+proposalRef
      });
      if(result.error)return result;
      const id=result.data;
      if(destination!=='proposed'){
        // Existing RPCs are idempotently resumed on retry if a later step fails.
        // Keep the local source ref and form draft until ALL steps are confirmed.
        const lookup=await client.from('gi_tasks').select('status,assigned_to').eq('id',id).maybeSingle();
        if(lookup.error)return lookup;
        if(!lookup.data)return {error:Error(tr('Užduotis sukurta, bet jos būsenos patikrinti nepavyko. Atnaujinkite sąrašą.'))};
        let status=lookup.data.status;
        if(status==='proposed'){
          const published=await client.rpc('gi_task_action',{p_id:id,p_action:'publish',p_note:null});
          if(published.error)return {error:Error(tr('Užduotis sukurta, bet nepaskelbta: ')+published.error.message+tr('. Galima bandyti dar kartą.'))};
          status='pool';
        }
        if(destination==='pool' && status!=='pool')
          return {error:Error(tr('Užduotis jau turi kitą būseną. Atnaujinkite sąrašą.'))};
        if(destination==='assigned' && !(status==='assigned' && lookup.data.assigned_to===assignee)){
          if(status!=='pool')return {error:Error(tr('Užduotis jau paskirta arba pakeista. Atnaujinkite sąrašą.'))};
          const assigned=await client.rpc('gi_assign_task',{p_id:id,p_volunteer:assignee});
          if(assigned.error)return {error:Error(tr('Užduotis sukurta fonde, bet nepavyko priskirti: ')+assigned.error.message+tr('. Galite bandyti dar kartą.'))};
        }
      }
      form.reset();proposalRef=null;updateNewTaskDestination();
      return result;
    },destination==='assigned'?tr('Užduotis sukurta ir paskirta savanoriui.')
      :destination==='pool'?tr('Užduotis paskelbta bendrame fonde.')
      :tr('Užduoties pasiūlymas išsaugotas.'));
  });
  async function submitFeedback(form,origin,button){
    if(!currentUser||!approved()||feedbackSending)return;
    const data=new FormData(form),raw=String(data.get('message')||'').trim();
    if(raw.length<5)return toast(tr('Aprašykite problemą bent 5 simboliais.'),true);
    const message=origin?'['+origin+'] '+raw:raw;
    if(message.length>1500)return toast(tr('Pastaba per ilga – sutrumpinkite tekstą.'),true);
    const owner=currentUser.id,category=String(data.get('category')||'pasiulymas');
    const epoch=feedbackSubmitEpoch;
    const isCurrent=()=>currentUser?.id===owner&&approved()&&feedbackSubmitEpoch===epoch;
    const selectedImage=form.querySelector('input[name="screenshot"]')?.files?.[0]||null;
    feedbackSending=true;
    const restore=busy(button,tr('Siunčiama…'));
    const controls=[...form.querySelectorAll('input,select,textarea')].filter(el=>!el.disabled);
    controls.forEach(el=>el.disabled=true);
    syncFeedbackImageFields();
    toast(tr('Pastaba siunčiama…'));
    try{
      if(selectedImage&&!feedbackImages)throw Error(tr('Paveikslėlio pridėjimas nepasiekiamas. Atnaujinkite programėlę.'));
      const prepared=selectedImage?await feedbackImages.prepare(selectedImage):null;
      if(!isCurrent())return;
      if(prepared&&!feedbackAttachmentAvailable){
        const status=await feedbackImages.checkAvailability(client,{isCurrent});
        if(!status.available)throw Error(tr('Paveikslėlio pridėjimas šiuo metu nepasiekiamas. Paveikslėlis ir tekstas liko formoje.'));
        feedbackAttachmentAvailable=true;feedbackAttachmentOwner=owner;
      }
      const signature=JSON.stringify([owner,category,message,prepared?.signature||null]);
      if(feedbackRetry?.signature!==signature)feedbackRetry={signature,id:crypto.randomUUID()};
      const id=feedbackRetry.id;
      const attachmentPath=await feedbackImages?.upload(client,{owner,id,prepared,isCurrent})||null;
      if(!isCurrent())return;
      const payload={id,reporter_id:owner,category,message};
      if(attachmentPath)payload.attachment_path=attachmentPath;
      const send=()=>client.from('gi_feedback').insert(payload);
      let result=await send();
      if(!isCurrent())return;
      const transient=r=>[0,502,503,504].includes(r.status)||/failed to fetch|networkerror|load failed|fetch failed|timeout/i.test(r.error?.message||'');
      if(result.error&&transient(result)&&navigator.onLine!==false&&isCurrent()){
        await new Promise(resolve=>setTimeout(resolve,400));
        if(!isCurrent())return;
        result=await send();
        if(!isCurrent())return;
      }
      if(result.error){
        if(result.error.code!=='23505'&&!transient(result))throw result.error;
        const prior=await client.from('gi_feedback').select('id,reporter_id,category,message'+(attachmentPath?',attachment_path':'')).eq('id',id).eq('reporter_id',owner).maybeSingle();
        if(prior.error||prior.data?.id!==id||prior.data.category!==category||prior.data.message!==message
          ||(attachmentPath&&prior.data.attachment_path!==attachmentPath))throw result.error;
      }
      if(!isCurrent())return;
      feedbackRetry=null;
      form.reset();
      if($('quickFeedbackDialog').open)$('quickFeedbackDialog').close();
      feedbackOrigin='feedback';
      toast(tr('Pastaba išsiųsta. Ačiū, kad padedate tobulinti programėlę!'));
      if(activePanel==='feedback'&&!mutationInFlight)await refreshWorkspace();
    }catch(error){
      if(isCurrent())toast(tr('Nepavyko išsiųsti pastabos: ')+(error?.message||tr('Patikrinkite ryšį.'))+tr(' Tekstas išsaugotas formoje.'),true);
    }finally{controls.forEach(el=>el.disabled=false);restore();feedbackSending=false;syncFeedbackImageFields();}
  }
  $('feedbackForm').addEventListener('submit',event=>{
    event.preventDefault();
    submitFeedback(event.currentTarget,
      feedbackOrigin==='feedback'?'':(feedbackSourceTitles[feedbackOrigin]||''),
      event.submitter||event.currentTarget.querySelector('button[type=submit]'));
  });
  $('quickFeedbackForm').addEventListener('submit',event=>{
    event.preventDefault();
    submitFeedback(event.currentTarget,feedbackSourceTitles[feedbackQuickOrigin]||'Programėlė',
      $('quickFeedbackSend'));
  });
  $('aiRefresh').addEventListener('click',async()=>{
    if(!staff()||loading)return;
    const restore=busy($('aiRefresh'),tr('Tikrinama…'));
    try{if(await refreshWorkspace())toast(tr('ChatGPT pasiūlymų sąrašas atnaujintas.'));}
    finally{restore();}
  });
  $('aiProposalList').addEventListener('click',async event=>{
    const button=event.target.closest('[data-ai-approve],[data-assign],[data-assign-self]');
    if(!button||!staff()||mutationInFlight)return;
    const id=button.dataset.aiApprove||button.dataset.assign||button.dataset.assignSelf;
    const task=agentProposals.find(t=>t.id===id);
    if(!task)return;
    if(button.dataset.assign||button.dataset.assignSelf)return handleStaffAssignment(button,{...task,status:'proposed'});
    // The button already states the action; avoid a redundant confirmation.
    await run(()=>client.rpc('gi_task_action',{p_id:task.id,p_action:'publish',p_note:null}),
      tr('ChatGPT pasiūlymas patvirtintas ir perkeltas į užduočių fondą.'));
  });
  // ChatGPT-generated proposals must be reviewed by a coordinator; never assign automatically.
  let reviewedBatch = null;
  async function parseBatchInput() {
    const input=$('batchJson').value.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'').trim();
    if(!input)throw Error(tr('Pirmiausia įklijuokite bent vieną užduotį.'));
    let raw;
    if(/^[{[]/.test(input)){
      try{raw=JSON.parse(input);}catch{throw Error(tr('JSON nepavyko perskaityti. Taip pat galite įklijuoti po vieną užduotį eilutėje.'));}
    }else{
      const lines=input.split(/\r?\n/).map(line=>line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '')).filter(Boolean);
      if(lines.length>20)throw Error(tr('Vienu kartu galima įkelti iki 20 užduočių.'));
      raw=await Promise.all(lines.map(async line=>{
        const parts=line.split(/\s+[–—-]\s+/),title=parts.shift().trim(),details=parts.join(' – ').trim()||title;
        const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(line.normalize('NFC')));
        const key=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
        return {title,details,priority:'normal',source_ref:'paste:'+key};
      }));
    }
    const arr = Array.isArray(raw) ? raw : raw?.tasks;
    if(!Array.isArray(arr) || arr.length < 1 || arr.length > 20) {
      throw Error(tr('JSON turi turėti nuo 1 iki 20 užduočių.'));
    }
    return arr.map((item,index)=>{
      if(!item || typeof item !== 'object' || Array.isArray(item)) throw Error(tr('Netinkama užduotis Nr. ')+(index+1));
      const title = String(item.title??'').trim();
      const details = String(item.details??'').trim();
      const priority = String(item.priority??'normal');
      const source_ref = String(item.source_ref??'').trim();
      if(title.length<3||title.length>140||details.length<5||details.length>6000
        ||!['low','normal','high'].includes(priority)||source_ref.length<3||source_ref.length>160) {
        throw Error(tr('Patikrinkite ')+(index+1)+tr(' eilutę. Pavadinimui reikia 3–140 ženklų, aprašymui 5–6000.'));
      }
      return {title,details,priority,source_ref};
    });
  }
  $('batchJson').addEventListener('input',()=>{
    reviewedBatch=null;$('batchImport').disabled=true;$('batchReview').textContent='';
  });
  $('batchPreview').addEventListener('click',async()=>{
    if(!staff())return;
    try {
      const before=$('batchJson').value,arr=await parseBatchInput();
      if(before!==$('batchJson').value)return;
      const refs=arr.map(t=>t.source_ref);
      if(new Set(refs).size!==refs.length) throw Error(tr('Ta pati užduotis sąraše kartojasi. Pašalinkite pasikartojančią eilutę.'));
      reviewedBatch=arr;
      $('batchReview').innerHTML=tr('<b>Paruošta peržiūrai: ')+arr.length+tr(' užduočių.</b><ol>')
        +arr.map(t=>'<li><b>'+escapeHTML(t.title)+'</b> – '+escapeHTML({high:tr('Svarbi'),normal:tr('Įprasta'),low:tr('Mažesnė')}[t.priority])
          +'<p class="small">'+escapeHTML(t.details.slice(0,200))+'</p></li>').join('')+'</ol>';
      $('batchImport').disabled=false;
    } catch(error) {
      reviewedBatch=null; $('batchImport').disabled=true; $('batchReview').textContent=error.message;
    }
  });
  $('batchImport').addEventListener('click',async()=>{
    if(!staff()||!reviewedBatch?.length)return;
    const copy=reviewedBatch;
    const restore=busy($('batchImport'),tr('Įkeliama…'));
    let imported=0, failures=[];
    for(const t of copy){
      try {
        const result=await client.rpc('gi_create_proposal',{
          p_title:t.title,p_details:t.details,p_priority:t.priority,p_source_ref:t.source_ref
        });
        if(result.error) throw result.error;
        const taskId = result.data;
        if(!taskId) throw Error(tr('Supabase negrąžino užduoties ID.'));
        const existing = await client.from('gi_tasks').select('status').eq('id',taskId).single();
        if(existing.error) throw existing.error;
        if(existing.data.status === 'proposed') {
          const publish = await client.rpc('gi_task_action',{p_id:taskId,p_action:'publish',p_note:null});
          if(publish.error) throw publish.error;
        }
        imported++;
      } catch(err) {failures.push(t.source_ref+': '+(err?.message||String(err)));}
    }
    restore();$('batchImport').disabled=true;
    reviewedBatch=null;
    if(!failures.length){$('batchJson').value='';$('batchReview').textContent='';}
    else $('batchReview').textContent=tr('Klaidos: ')+failures.slice(0,5).join(' | ');
    await refreshWorkspace();
    notice(tr('Patvirtintų siūlomų užduočių: ')+imported+tr(' iš ')+copy.length
      +(failures.length?tr('. Dalis klaidų – žr. importo lauką.'):tr('. Užduotys jau yra fonde.')),!!failures.length);
  });
  $('pendingMembers').addEventListener('submit',async event=>{
    const form=event.target.closest('form[data-project-default]');if(!form)return;
    event.preventDefault();if(!admin()||projectDefaults===null||mutationInFlight)return;
    const f=new FormData(form),p_project=String(f.get('project')||'').trim(),p_start=String(f.get('start')||''),p_end=String(f.get('end')||'')||null;
    if(p_project.length<2||!p_start||(p_end&&p_end<p_start))return toast(tr('Patikrinkite projektą ir datas.'),true);
    return run(()=>client.rpc('gi_set_time_project_default',{p_user:form.dataset.projectDefault,p_project,p_start,p_end}),tr('Projektas priskirtas.'));
  });
  $('pendingMembers').addEventListener('click',async event=>{
    const btn=event.target.closest('button');
    if(!btn || !staff() || mutationInFlight)return;
    if(btn.dataset.accountAccess){
      const id=btn.dataset.accountAccess,state=memberAccessStates?.[id],person=members.find(p=>p.id===id);
      if(!admin()||!state||!person||id===currentUser?.id||person.role==='admin')return;
      const suspend=!state.suspended;
      const action=suspend?tr('Sustabdyti prieigą'):tr('Atkurti prieigą');
      const reason=await ask(personName(person)+': '+(suspend
        ?tr('Sustabdžius prieigą, darbai, valandos ir istorija liks išsaugoti. Nurodykite priežastį.')
        :tr('Atkūrus prieigą, reikės prisijungti iš naujo. Nurodykite priežastį.')),{action,input:true});
      if(reason===null)return;
      const p_reason=String(reason).trim();
      if(p_reason.length<3||p_reason.length>500)return toast(tr('Nurodykite 3–500 simbolių priežastį.'),true);
      if(!admin()||memberAccessStates?.[id]?.suspended!==state.suspended)return toast(tr('Būsena pasikeitė. Atnaujinkite sąrašą.'),true);
      return run(()=>client.rpc('gi_set_account_access',{p_user:id,p_suspend:suspend,p_reason}),
        suspend?tr('Prieiga sustabdyta.'):tr('Prieiga atkurta. Narys turi prisijungti iš naujo.'));
    }
    if(btn.dataset.projectDisable){
      if(!admin()||projectDefaults===null||!await ask(tr('Išjungti automatinį priskyrimą nuo šiandien? Ankstesni įrašai nekeičiami.')))return;
      return run(()=>client.rpc('gi_set_time_project_default',{p_user:btn.dataset.projectDisable,p_project:null,p_start:null,p_end:null}),tr('Priskyrimas išjungtas.'));
    }
    if(btn.dataset.memberWork){
      const target=members.find(m=>m.id===btn.dataset.memberWork&&['candidate','volunteer','coordinator','admin'].includes(m.role));
      if(target)await chooseTaskOwner(target.id,{navigate:true});
      return;
    }
    const id=btn.dataset.approveCandidate||btn.dataset.approveVolunteer
      ||btn.dataset.promoteCandidate||btn.dataset.changeRole
      ||btn.dataset.rankChange||btn.dataset.docPermission||btn.dataset.appointReviewer
      ||btn.dataset.rejectRegistration||btn.dataset.restoreRegistration||btn.dataset.purgeInvalid;
    if(!id || id===currentUser?.id)return;
    const person=members.find(p=>p.id===id);
    const email=memberEmails[id]?.email||'';
    if(btn.dataset.appointReviewer){
      if(id!==nomination || !await ask(tr('Ar patikrinote asmens tapatybę? Suteikti ')+email+tr(' savanorių laiko tvirtinimo teisę?')))return;
      return run(()=>client.rpc('gi_appoint_reviewer',{p_user:id}),tr('Valandų tvirtinimo teisė suteikta.'));
    }
    if(btn.dataset.purgeInvalid){
      if(!admin()||person?.role!=='pending'||memberEmails[id]?.verified!==false
        ||!['rejected','withdrawn'].includes(person.registration_state))return;
      const typed=await ask(tr('Negrįžtamai pašalinti nepatvirtintą registraciją. Patvirtinkite įvesdami tikslų el. paštą: ')+email,{input:true});
      if(typed===null)return;
      if(typed.trim().toLowerCase()!==email.toLowerCase()){
        toast(tr('Adresas nesutampa. Nieko nepašalinta.'),true);return;
      }
      return run(()=>client.rpc('gi_purge_invalid_signup',{p_user:id,p_expected_email:email}),
        tr('Klaidinga nepatvirtinta registracija išvalyta.'));
    }
    if(btn.dataset.rejectRegistration){
      if(!person||person.role!=='pending')return;
      if(!await ask(tr('Atmesti ')+personName(person)+tr(' registracijos prašymą? Tai neatlieka fizinio paskyros ištrynimo.')))return;
      return run(()=>client.rpc('gi_review_registration',{p_user:id,p_action:'reject'}),
        tr('Registracija atmesta: ')+email);
    }
    if(btn.dataset.restoreRegistration){
      if(!person||person.role!=='pending')return;
      if(!await ask(tr('Atkurti ')+personName(person)+tr(' registracijos prašymą peržiūrai?')))return;
      return run(()=>client.rpc('gi_review_registration',{p_user:id,p_action:'restore'}),
        tr('Registracija grąžinta peržiūrai: ')+email);
    }
    if(btn.dataset.approveCandidate) {
      if(!await ask(tr('Patvirtinti šį žmogų kandidatu? Jis matys tik specialiai leistas užduotis.')))return;
      return run(()=>client.rpc('gi_approve_candidate',{p_user:id}),
        tr('Kandidatas priimtas: ')+email);
    }
    if(btn.dataset.approveVolunteer){
      if(!await ask(tr('Patvirtinti, kad šis žmogus yra GI savanoris?')))return;
      return run(()=>client.rpc('gi_approve_volunteer',{p_user:id}),
        tr('Savanoris patvirtintas: ')+email);
    }
    if(btn.dataset.promoteCandidate){
      if(!await ask(tr('Po darbo peržiūros pakelti kandidatą į patvirtintą savanorį?')))return;
      return run(()=>client.rpc('gi_promote_candidate',{p_user:id}),
        tr('Kandidatas patvirtintas savanoriu: ')+email);
    }
    if(!admin())return;
    if(btn.dataset.changeRole){
      const role=[...document.querySelectorAll('[data-role-select]')].find(e=>e.dataset.roleSelect===id)?.value;
      if(!['pending','candidate','volunteer','coordinator'].includes(role))return;
      if(!await ask(tr('Pakeisti šio nario vaidmenį į „')+roleNames[role]+'“?'))return;
      if(role===person?.role)return toast(tr('Jokių pakeitimų: jau pasirinktas vaidmuo „')+roleNames[role]+'“.');
      return run(()=>client.rpc('gi_set_user_role',{p_user:id,p_role:role}),
        tr('Vaidmuo pakeistas į „')+roleNames[role]+'“: '+email);
    }
    if(btn.dataset.rankChange){
      const rank=[...document.querySelectorAll('[data-rank-select]')].find(e=>e.dataset.rankSelect===id)?.value;
      if(!['pradedantysis','patyres','vyriausias','regiono_vadas'].includes(rank))return;
      if(!await ask(tr('Patvirtinti savanorio patirties laipsnį?')))return;
      return run(()=>client.rpc('gi_set_volunteer_rank',{p_user:id,p_rank:rank}));
    }
    if(btn.dataset.docPermission){
      const person=members.find(m=>m.id===id);
      if(!person||person.role!=='volunteer')return;
      const allowed=!person.can_prepare_documents;
      if(!await ask((allowed?tr('Leisti'):tr('Atšaukti'))+tr(' šio savanorio raštų projektų rengimo teisę? DI dar neprijungta.')))return;
      return run(()=>client.rpc('gi_set_document_permission',{p_user:id,p_allowed:allowed}));
    }
  });
  async function loadTaskHistory(id,box,button,{force=false}={}){
    if(!box||!tasks.some(t=>t.id===id))return;
    if(!force && taskHistoryCache.has(id)){
      box.innerHTML=taskHistoryCache.get(id);return;
    }
    if(taskHistoryRequests.has(id))return;
    taskHistoryRequests.add(id);
    if(button)button.disabled=true;
    box.textContent=tr('Įkeliama veiksmų istorija…');
    try{
      const {data,error}=await client.from('gi_task_events')
        .select('action,note,created_at').eq('task_id',id)
        .order('created_at',{ascending:false}).limit(40);
      if(error)throw error;
      const html=(data||[]).length?(data||[]).map(row=>
        '<p><b>'+escapeHTML(taskEventLabels[row.action]||row.action)+'</b> · '
        +escapeHTML(window.giDeadlines.display(row.created_at))
        +(row.note?'<span> – '+escapeHTML(row.note)+'</span>':'')+'</p>'
      ).join(''):tr('<p>Šiai užduočiai įvykių dar neužfiksuota.</p>');
      taskHistoryCache.set(id,html);
      if(box.isConnected)box.innerHTML=html;
    }catch(error){
      if(box.isConnected)box.textContent=tr('Istorijos nepavyko įkelti. Spauskite „Bandyti dar kartą“.');
      toast(tr('Istorijos įkėlimas nepavyko: ')+(error?.message||tr('patikrinkite ryšį')),true);
    }finally{
      taskHistoryRequests.delete(id);
      if(button&&button.isConnected)button.disabled=false;
    }
  }
  // Opening a history section must load events immediately. No second tap.
  // Native toggle does not bubble, therefore the listener uses capture=true.
  $('taskList').addEventListener('toggle',event=>{
    const details=event.target;
    if(!details.matches?.('details.task-actions-more[data-ui-key^="history-"]')||!details.open)return;
    const id=details.closest('[data-task]')?.dataset.task;
    if(id)void loadTaskHistory(id,details.querySelector('[data-task-history]'),
      details.querySelector('[data-load-history]'));
  },true);
  $('taskList').addEventListener('click',async event=>{
    const b=event.target.closest('button');
    if(!b||mutationInFlight)return;
    if(b.dataset.lifecycle)return performLifecycle(b.dataset.lifecycle,[b.dataset.lifecycleId]);
    if(b.dataset.loadHistory){
      const box=b.closest('details')?.querySelector('[data-task-history]');
      await loadTaskHistory(b.dataset.loadHistory,box,b,{force:true});
      return;
    }
    const id=b.dataset.id || b.dataset.assign || b.dataset.assignSelf || b.dataset.candidateTask
      || b.dataset.jointApprove || b.dataset.timeForTask;
    if(b.dataset.timeForTask){
      const task=tasks.find(t=>t.id===id);
      if(task && task.assigned_to===currentUser?.id){
        const select=$('manualTimeTask');
        $('manualTimeTaskSearch').value='';manualSearchSeq++;clearTimeout(manualSearchTimer);manualSearchRows=null;manualSelectedTask=task;renderManualTimeTaskOptions();
        if(![...select.options].some(o=>o.value===id)){
          const extra=document.createElement('option');extra.value=id;extra.textContent=task.title;
          select.add(extra);
        }
        select.value=id;updateManualActivityMode();openPanel('time');$('timeEntryPanel').open=true;
        $('manualTimeForm').scrollIntoView({behavior:'smooth',block:'start'});
      }
      return;
    }
    if(b.dataset.jointApprove && staff()){
      const task=tasks.find(t=>t.id===id);
      if(!task||task.assigned_to===currentUser?.id)return;
      if(!await ask(tr('Patvirtinti rezultatą ir jums leidžiamus šios užduoties laiko įrašus?')))return;
      return run(()=>client.rpc('gi_approve_result_with_time',{p_task_id:id}),
        rows=>tr('Patvirtintas darbo rezultatas ir ')+Number(rows||0)+tr(' laiko įrašų.'));
    }
    if(b.dataset.candidateTask && staff()){
      const task=tasks.find(t=>t.id===id);
      if(!task || task.assigned_to)return;
      const mark=!task.candidate_safe;
      if(mark && !await ask(tr('Ar tai išgalvota, neskelbtina išvykos / mokymo užduotis, saugi kandidatui?')))return;
      return run(()=>client.rpc('gi_set_candidate_task',{
        p_id:id,p_safe:mark,p_kind:mark?'field_visit':(task.task_kind||'other')
      }));
    }
    if((b.dataset.assign||b.dataset.assignSelf)&&staff())return handleStaffAssignment(b,tasks.find(t=>t.id===id));
    if((b.dataset.setDue || b.dataset.clearDue) && staff()){
      const taskId=b.dataset.setDue || b.dataset.clearDue;
      const input=b.closest('details').querySelector('[data-due]');
      let due=null;
      if(b.dataset.setDue){
        try { due=window.giDeadlines.toInstant(input.value); }
        catch(error){input.focus();return toast(error.message,true);}
      }else if(!await ask(tr('Pašalinti šios užduoties terminą?')))return;
      const previous=tasks.find(t=>t.id===taskId)?.due_at||null;
      return run(()=>client.rpc('gi_change_task_due',{p_id:taskId,p_expected:previous,p_due:due}),
        due?tr('Terminas išsaugotas: ')+window.giDeadlines.display(due)+tr(' (Vilniaus laiku).'):tr('Terminas pašalintas.'));
    }
    const action=b.dataset.step;
    if(!action)return;
    let note=null;
    if(action==='return'||action==='decline'){
      note=await ask(action==='return'?tr('Kodėl grąžini užduotį taisyti?'):tr('Kodėl atsisakai užduoties?'),{input:true});
      if(!note||note.trim().length<3)return notice(tr('Įrašykite bent 3 simbolių priežastį.'),true);
    }
    if(action==='approve'&&!await ask(tr('Patvirtinti tik darbo rezultatą? Valandas galėsite peržiūrėti atskirai.')))return;
    if(action==='unassign'&&!await ask(tr('Atšaukti paskyrimą? Užduotis grįš į bendrą fondą.')))return;
    const labels={claim:tr('Užduotis priskirta jums.'),accept:tr('Užduotis priimta.'),start:tr('Užduotis pradėta.'),
      decline:tr('Užduotis grąžinta į bendrą fondą.'),unassign:tr('Paskyrimas atšauktas.'),
      publish:tr('Užduotis paskelbta fonde.'),return:tr('Rezultatas grąžintas taisyti.')};
    run(()=>client.rpc('gi_task_action',{p_id:id,p_action:action,p_note:note}),labels[action]||tr('Užduotis atnaujinta.'))
      .then(ok=>{if(ok&&(action==='claim'||action==='accept'))showTaskToastLink(id);});
  });
  $('taskList').addEventListener('submit',event=>{
    const form=event.target;
    if(form.dataset.submitResult){
      event.preventDefault();
      const note=form.querySelector('[name=result]').value.trim();
      return run(()=>client.rpc('gi_task_action',{p_id:form.dataset.submitResult,p_action:'submit',p_note:note}));
    }
    if(form.dataset.logTime){
      event.preventDefault();
      const fd=new FormData(form);
      const hours=Number(fd.get('hours')),minutes=Number(fd.get('minutes'));
      const total=hours*60+minutes;
      if(!Number.isInteger(hours)||!Number.isInteger(minutes)||hours<0||hours>12
        ||minutes<0||minutes>59||total<1||total>720)
        return notice(tr('Įveskite nuo 1 min. iki 12 val., naudodami valandas ir minutes.'),true);
      return run(()=>client.rpc('gi_log_minutes',{
        p_id:form.dataset.logTime,p_minutes:total,p_note:String(fd.get('note')||'')
      }));
    }
  });
  const handleTimeReviewClick=async(event)=>{
    const b=event.target.closest('button');
    if(!b||!staff())return;
    if(b.dataset.timeProject){
      if(!admin()||projectDefaults===null||mutationInFlight)return;
      const w=workLogs.find(x=>x.id===b.dataset.timeProject);if(!w||w.volunteer_id===currentUser?.id||!reviewableLogs.has(w.id))return;
      const value=await ask(tr('Įrašykite projekto pavadinimą arba BENDRA, jei veikla nesusijusi su projektu.'),{input:true,value:w.project_label||'BENDRA'});
      if(value===null)return;const label=value.trim();if(label.length<2||label.length>120)return toast(tr('Patikrinkite projektą.'),true);
      return run(()=>client.rpc('gi_override_time_project',{p_id:w.id,p_project:label.toUpperCase()==='BENDRA'?null:label}),tr('Projekto priskyrimas pakeistas.'));
    }
    const id=b.dataset.timeApprove||b.dataset.timeReturn;
    if(!id)return;
    const row=workLogs.find(x=>x.id===id);
    if(!row||!reviewableLogs.has(row.id))return;
    const action=b.dataset.timeApprove?'approve':'return';
    let note=null;
    if(action==='return'){
      note=await ask(tr('Kodėl reikia patikslinti darbo laiko įrašą?'),{input:true});
      if(note===null)return;
      if(note.trim().length<3)return notice(tr('Nurodykite priežastį.'),true);
    }
    return run(()=>client.rpc('gi_review_work_log',{p_id:id,p_action:action,p_note:note}),
      action==='approve'?tr('Savanorio darbo laikas patvirtintas.'):tr('Laiko įrašas grąžintas patikslinti.'));
  };
  $('timeReportScope').addEventListener('change',()=>{
    const isProject=$('timeReportScope').value==='project';
    $('timeReportProjectField').hidden=!isProject;
    $('timeReportProject').required=isProject;
  });
  $('timeReportForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!staff()||!currentUser)return;
    const actor=currentUser.id,from=$('timeReportFrom').value,to=$('timeReportTo').value;
    const scope=$('timeReportScope').value,project=$('timeReportProject').value.trim();
    const button=$('timeReportDownload');
    if(button.disabled)return;
    if(!from||!to||from>to||to>$('timeReportTo').max)return toast(tr('Patikrinkite ataskaitos datas.'),true);
    if(scope==='project'&&project.length<2)return toast(tr('Įrašykite projekto pavadinimą arba kodą.'),true);
    button.disabled=true;
    try{
      const rows=[];let after=null;
      // Use a deterministic keyset and a safety cap: never download a partial
      // report silently or reuse the 70-row personal history / pending queue.
      for(;;){
        let query=client.from('gi_work_logs')
          .select('id,work_date,minutes,note,activity_title,project_label,general_activity,review_status,worker:gi_profiles!volunteer_id(display_name),job:gi_tasks!task_id(title)')
          .eq('review_status','approved').gte('work_date',from).lte('work_date',to)
          .order('id').limit(250);
        if(scope==='general')query=query.eq('general_activity',true);
        if(scope==='project')query=query.eq('general_activity',false).not('project_label','is',null);
        if(after)query=query.gt('id',after);
        const {data,error}=await query;
        if(error)throw error;
        if(currentUser?.id!==actor||!staff())return;
        if(!data?.length)break;
        rows.push(...data);
        if(rows.length>10000)throw Error(tr('Pasirinkite trumpesnį laikotarpį.'));
        const next=data[data.length-1].id;
        if(next===after)throw Error(tr('Nepavyko patikimai gauti visų įrašų.'));
        after=next;
        if(data.length<250)break;
      }
      const selected=rows.filter(w=>timeReportMatches(w,scope,project))
        .sort((a,b)=>a.work_date.localeCompare(b.work_date)||a.id.localeCompare(b.id));
      if(!selected.length)return toast(tr('Nėra patvirtintų įrašų pagal pasirinktus kriterijus.'),true);
      if(currentUser?.id!==actor||!staff())return;
      const url=window.URL.createObjectURL(new Blob([timeReportCsv(selected)],{type:'text/csv;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download='GI-patvirtintos-valandos-'+from+'-'+to+'.csv';
      document.body.append(link);link.click();link.remove();setTimeout(()=>window.URL.revokeObjectURL(url),1000);
      toast(tr('Eksportuota ')+selected.length+tr(' patvirtintų įrašų: ')+clockDuration(selected.reduce((s,w)=>s+Number(w.minutes),0))+'.');
    }catch(error){toast(tr('Ataskaita neatsisiųsta. ')+(error?.message||tr('Patikrinkite ryšį.')),true);}
    finally{button.disabled=false;}
  });
  $('workLogsList').addEventListener('click',handleTimeReviewClick);
  $('staffTimeLogs').addEventListener('click',handleTimeReviewClick);
  $('manualTimeForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(mutationInFlight||!currentUser||!approved())return;
    const hours=Number($('manualTimeHours').value),minutes=Number($('manualTimeMinutes').value);
    const total=hours*60+minutes,taskId=$('manualTimeTask').value||null;
    const title=$('manualTimeActivity').value.trim();
    if(!Number.isInteger(hours)||!Number.isInteger(minutes)||hours<0||hours>12
      ||minutes<0||minutes>59||total<1||total>720)
      return toast(tr('Įveskite 1–720 min. valandomis ir minutėmis.'),true);
    if(!taskId&&(title.length<5||title.length>160))
      return toast(tr('Veiklai be užduoties nurodykite bent 5 simbolių pavadinimą.'),true);
    const params={p_task_id:taskId,p_minutes:total,
      p_activity_title:taskId?null:title,p_note:$('manualTimeNote').value.trim(),
      p_date:$('manualTimeDate').value,p_project:admin()?$('timeProject').value.trim()||null:null,
      p_general:!admin()||!$('timeProject').value.trim()};
    const signature=JSON.stringify(params);
    if(timeRequest?.signature!==signature)timeRequest={signature,id:crypto.randomUUID()};
    params.p_request=timeRequest.id;
    const ok=await run(()=>client.rpc('gi_record_dated_time',params),
      tr('Pateikta ')+clockDuration(total)+tr(' patvirtinimui.'));
    if(ok){
      timeRequest=null;manualSearchSeq++;clearTimeout(manualSearchTimer);manualSearchRows=null;manualSelectedTask=null;
      $('manualTimeForm').reset();
      renderManualTimeTaskOptions();
      $('manualTimeDate').value=$('manualTimeDate').max;
      updateManualActivityMode();
      updateTimePresetButtons();
      $('timeEntryPanel').open=false;
      $('timeHistoryPanel').open=true;
    }
  });
  function caseActions(incident){
    if(!staff()||incident.status!=='submitted')return '';
    const item=cases.find(c=>c.incident_id===incident.id);
    return tr('<details><summary>Priskirti susietą užduotį</summary><form data-delegate-incident="')+escapeHTML(incident.id)+'"'
      +(item?' data-case-id="'+escapeHTML(item.id)+'"':'')+tr('><label class="field">Vykdytojas<select name="person">')+incidentPeopleOptions().replace(tr('Pasirinkite savanorį'),tr('Nepaskirta (pasiūlymas)'))+'</select></label>'
      +tr('<label class="field">Papildoma užduotis (nebūtina)<textarea name="details" minlength="5" maxlength="6000" placeholder="Jei tuščia, naudojamas įvykio aprašymas"></textarea></label>')
      +tr('<button>Sukurti užduotį</button></form></details>')
      +(!item?'<button type="button" data-open-case="'+escapeHTML(incident.id)+tr('">Pradėti atvejo patikrą</button>'):'');
  }
  const templates={
    request:'Adresatas\n\nKokios informacijos prašome\n\nPatikrinti faktai ir šaltiniai\n\nKokį atsakymą prašome pateikti',
    observation:'Patikros vieta ir data\n\nKas pastebėta\n\nKokiais įrodymais remiamės\n\nSiūlomas tolesnis veiksmas'
  };
  const docPhases={draft:tr('Juodraštis'),changes:tr('Grąžinta taisyti'),review:tr('Peržiūrima'),ready:tr('Parengta pasirašyti')};
  function renderDocuments(){
    const select=$('documentTask'),previous=select.value;
    const choices=staff()?tasks:timeOwnTasks;
    select.innerHTML=tr('<option value="">Savarankiškas dokumentas</option>')+choices.map(t=>
      '<option value="'+escapeHTML(t.id)+'">'+escapeHTML(t.title)+'</option>').join('');
    if(choices.some(t=>t.id===previous))select.value=previous;
    const caseSelect=$('documentCase'),chosenCase=caseSelect.value;
    $('documentCaseField').hidden=!staff();
    caseSelect.innerHTML=tr('<option value="">Be atskiro atvejo (arba pagal užduotį)</option>')
      +cases.slice(0,100).map(c=>{
        const incident=incidents.find(i=>i.id===c.incident_id);
        const label=incident?.description?.slice(0,75)||tr('Atvejis ')+c.id.slice(0,8);
        return '<option value="'+escapeHTML(c.id)+'">'+escapeHTML(label)+'</option>';
      }).join('');
    if(cases.some(c=>c.id===chosenCase))caseSelect.value=chosenCase;
    $('documentList').innerHTML=documents.map(d=>{
      const own=d.author_id===currentUser.id,editable=own&&['draft','changes'].includes(d.phase);
      const reviewer=staff()&&!own&&d.phase==='review';
      const linked=choices.find(t=>t.id===d.task_id);
      return '<article class="card" data-document="'+escapeHTML(d.id)+'"><h3>'+escapeHTML(d.title)+'</h3>'
        +'<p class="small">'+docPhases[d.phase]+' · '+d.revision+tr(' versija')
        +(linked?' · '+escapeHTML(linked.title):'')
        +(d.case_id?tr(' · Atvejis ')+escapeHTML(d.case_id.slice(0,8)):'')+'</p>'
        +(editable?tr('<label class="field">Dokumento tekstas<textarea data-body maxlength="30000">')+escapeHTML(d.body)+'</textarea></label>'
          +tr('<div class="actions"><button class="outline" data-doc-action="save">Išsaugoti</button>')
          +tr('<button data-doc-action="submit">Pateikti peržiūrai</button></div>')
          :'<p style="white-space:pre-wrap">'+escapeHTML(d.body)+'</p>')
        +(reviewer?tr('<div class="actions"><button data-doc-action="approve">Patvirtinti pasirašymui</button>')
          +tr('<button class="outline" data-doc-action="return">Grąžinti rengėjui</button></div>'):'')
        +tr('<div class="actions"><button class="outline" data-doc-export="docx">Atsisiųsti DOCX</button>')
        +tr('<button class="outline" data-doc-export="print">Spausdinti / PDF</button></div>')
        +tr('<button class="outline" data-doc-history>Versijų istorija</button><div data-history></div></article>');
    }).join('')||tr('<p class="small">Dokumentų dar nėra.</p>');
  }
  $('documentCreate').addEventListener('submit',event=>{
    event.preventDefault();
    const form=event.currentTarget,data=new FormData(form);
    if(!documentRequest)documentRequest=crypto.randomUUID();
    run(async()=>{
      const result=await client.rpc('gi_document_step',{p_id:documentRequest,p_revision:0,p_action:'create',
        p_title:data.get('title'),p_body:templates[data.get('template')],
        p_task:data.get('task')||null,p_case:data.get('case')||null});
      if(!result.error){documentRequest=null;form.reset();}
      return result;
    },tr('Juodraštis sukurtas.'));
  });
  $('documentAiPrompt').addEventListener('click',async()=>{
    const form=$('documentCreate'),data=new FormData(form);
    const title=String(data.get('title')||'').trim()||'Bandomasis GI raštas';
    const template=data.get('template')==='observation'?'Patikros pažyma':'Informacijos prašymas';
    const task=tasks.find(t=>t.id===data.get('task'));
    const caseId=String(data.get('case')||'').trim();
    const prompt=[
      'BANDOMASIS VšĮ „Girių inspekcija“ dokumento rengimas. Naudok tik išgalvotus duomenis.',
      'Rašto rūšis: '+template+'.',
      'Tema: '+title+'.',
      task?'Susieta demonstracinė užduotis: '+task.title+'.':'',
      caseId?'Susietas bandomasis atvejis: '+caseId.slice(0,8)+'.':'',
      'Prieš siūlydamas tekstą pasakyk, kokių faktų, šaltinių ir dokumentų trūksta.',
      'Neišgalvok teisės aktų, dokumentų numerių, koordinačių ar GI pasiekimų.',
      'Vadovaukis tik patikrinta informacija, išskirk nepatikrintus teiginius.',
      'GI rašto šablonas (Google Drive, reikia teisėtos prieigos):',
      'https://docs.google.com/document/d/1UplisHnkyUJ5qVytzW1C4nYxvKg5bXb4FJjHwI1_UUM/edit',
      'Tai tik juodraštis: nieko nepasirašyk ir nesiųsk.'
    ].filter(Boolean).join('\n');
    try{
      if(!navigator.clipboard?.writeText)throw Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(prompt);
      toast(tr('Bandomoji užklausa nukopijuota. Įklijuok ją ChatGPT ir patikrink šaltinius.'));
    }catch{
      await ask(tr('Pažymėkite ir nukopijuokite užklausą.'),{action:tr('Užverti'),input:true,value:prompt});
    }
  });
  $('documentList').addEventListener('input',e=>{if(e.target.matches('[data-body]'))e.target.dataset.dirty='true';});
  $('documentList').addEventListener('click',async event=>{
    const button=event.target.closest('button'),card=button?.closest('[data-document]');
    if(!card)return;
    const doc=documents.find(d=>d.id===card.dataset.document);
    if(!doc)return;
    if(button.dataset.docExport){
      const body=card.querySelector('[data-body]')?.value??doc.body;
      if(button.dataset.docExport==='docx')window.giDocumentExport.docx(doc.title,body);
      else window.giDocumentExport.printDocument(doc.title,body);
      return;
    }
    if(button.hasAttribute('data-doc-history')){
      const box=card.querySelector('[data-history]');
      button.disabled=true;
      try{
        const {data,error}=await client.from('gi_document_versions').select('revision,phase,body,note,recorded_at')
          .eq('document_id',doc.id).order('revision',{ascending:false}).limit(50);
        if(error)throw error;
        box.innerHTML=data.map(v=>'<details><summary>'+v.revision+' · '+docPhases[v.phase]+' · '
          +escapeHTML(window.giDeadlines.display(v.recorded_at))+'</summary>'
          +(v.note?'<p>'+escapeHTML(v.note)+'</p>':'')+'<p style="white-space:pre-wrap">'+escapeHTML(v.body)+'</p></details>').join('');
      }catch(e){toast(tr('Istorija nepasiekiama: ')+e.message,true);}finally{button.disabled=false;}
      return;
    }
    const action=button.dataset.docAction;
    if(!action)return;
    const note=action==='return'?await ask(tr('Ką reikia pataisyti?'),{input:true}):null;
    if(action==='return'&&(!note||note.trim().length<3))return;
    return run(()=>client.rpc('gi_document_step',{p_id:doc.id,p_revision:doc.revision,p_action:action,
      p_body:card.querySelector('[data-body]')?.value??null,p_note:note}),
      {save:tr('Versija išsaugota.'),submit:tr('Dokumentas perduotas peržiūrai.'),return:tr('Grąžinta rengėjui.'),approve:tr('Dokumentas parengtas pasirašyti.')}[action]);
  });
  // The existing event is already the context of a linked task. Keep the
  // server's existing validation and do not require duplicate typing.
  function incidentTaskDetails(custom,description){
    return String(custom||'').trim()||String(description||'').trim()||'Patikrinti susietą įvykį.';
  }
  function incidentPeopleOptions(){
    return tr('<option value="">Pasirinkite savanorį</option>')+members.filter(m=>['volunteer','coordinator','admin'].includes(m.role)&&memberEmails[m.id]?.verified===true&&memberAssignable(m.id))
      .map(m=>'<option value="'+escapeHTML(m.id)+'">'+escapeHTML(personName(m))+'</option>').join('');
  }
  function updateIncidentDestination(){
    const assigned=$('incidentDestination').value==='assigned';
    $('incidentAssigneeWrap').hidden=!assigned;
    $('incidentAssignee').required=assigned;
    $('incidentReviewDetails').required=false;
  }
  function renderIncidentDestination(){
    const select=$('incidentDestination'),previous=select.value,old=$('incidentAssignee').value;
    select.innerHTML=tr('<option value="review">Pateikti koordinatoriams (nepriskirta)</option>')
      +(['volunteer','coordinator','admin'].includes(profile?.role)?tr('<option value="team">Paskelbti komandai</option>'):'')
      +(staff()?tr('<option value="assigned">Priskirti savanoriui</option>'):'');
    if([...select.options].some(o=>o.value===previous))select.value=previous;
    $('incidentAssignee').innerHTML=incidentPeopleOptions();
    if([...$('incidentAssignee').options].some(o=>o.value===old))$('incidentAssignee').value=old;
    updateIncidentDestination();
  }
  $('incidentDestination').addEventListener('change',updateIncidentDestination);
  function resetIncident(){
    $('incidentForm').reset();incidentLocation.reset();$('incidentId').value='';
    $('incidentObserved').value=window.giDeadlines.inputValue(new Date());
    updateIncidentDestination();
  }
  $('incidentClear').addEventListener('click',resetIncident);
  const photos=()=>client.storage.from('gi-pilot-incident-photos');
  async function photoSlots(id){
    const result=await photos().list(id,{limit:10,sortBy:{column:'name',order:'asc'}});
    if(result.error)throw result.error;
    return result.data.map(f=>f.name);
  }
  const assignedSlots=new WeakMap();
  async function uploadPhotos(id,files){
    if(!files.length)return;
    const occupied=new Set(await photoSlots(id));
    let number=0;
    for(const file of files){
      $('incidentProgress').textContent=tr('Įkeliama nuotrauka ')+(++number)+tr(' iš ')+files.length+'…';
      let slot=assignedSlots.get(file);
      if(slot?.id!==id)slot=null;
      if(!slot){
        const name=Array.from({length:10},(_,n)=>String(n+1).padStart(2,'0')).find(n=>!occupied.has(n));
        if(!name)throw Error(tr('Šiam pranešimui jau pridėta 10 vaizdų.'));
        slot={id,name};assignedSlots.set(file,slot);
      }
      const path=id+'/'+slot.name;
      if(occupied.has(slot.name)){
        const saved=await photos().download(path);
        if(saved.error)throw saved.error;
        const digest=async blob=>new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())).join(',');
        if(await digest(saved.data)!==await digest(file)){
          assignedSlots.delete(file);throw Error(tr('Nuotraukos vieta jau užimta. Pakartokite pateikimą.'));
        }
      }else{
        const result=await photos().upload(path,file,{contentType:file.type,upsert:false});
        if(result.error)throw result.error;
      }
      occupied.add(slot.name);
    }
  }
  $('incidentsList').addEventListener('submit',event=>{
    const form=event.target;if(!form.dataset.delegateIncident)return;
    event.preventDefault();
    if(!staff()||mutationInFlight)return;
    const data=new FormData(form),id=form.dataset.delegateIncident,person=String(data.get('person')||'');
    const incident=incidents.find(i=>i.id===id);
    if(!incident)return toast(tr('Įvykis nepasiekiamas. Atnaujinkite sąrašą.'),true);
    const details=incidentTaskDetails(data.get('details'),incident.description);
    const key='delegate:'+id+':'+JSON.stringify([person,details]);
    if(!caseRequest.has(key))caseRequest.set(key,crypto.randomUUID());
    const ref=caseRequest.get(key);
    return run(async()=>{
      let result;
      if(person)result=await client.rpc('gi_delegate_incident',{p_incident:id,p_ref:ref,p_details:details,p_volunteer:person});
      else{
        let caseId=form.dataset.caseId;
        if(!caseId){
          const opened=await client.rpc('gi_open_case',{p_incident:id});
          if(opened.error)return opened;caseId=opened.data;
        }
        result=await client.rpc('gi_case_task',{p_case:caseId,p_ref:ref,p_title:'Patikrinti įvykį',p_details:details});
      }
      if(!result.error){caseRequest.delete(key);form.reset();form.closest('details').open=false;}
      return result;
    },person?tr('Patikra priskirta savanoriui.'):tr('Susietas užduoties pasiūlymas sukurtas.'));
  });
  $('incidentsList').addEventListener('click',async event=>{
    const b=event.target.closest('button');
    if(!b)return;
    if(b.dataset.savedMap){
      const actor=currentUser?.id,seq=++savedMapSeq,id=b.dataset.savedMap;b.disabled=true;
      try{const x=await client.from('gi_incidents').select('latitude,longitude,extra_points').eq('id',id).maybeSingle();
        if(currentUser?.id!==actor||seq!==savedMapSeq||activePanel!=='incidents')return;
        if(x.error||!x.data||x.data.latitude==null||x.data.longitude==null)throw Error('no access');
        if(!incidentLocation.openView([[x.data.latitude,x.data.longitude],...(x.data.extra_points||[])],tr('Įvykio žemėlapis')))throw Error('no points');
      }catch{if(seq===savedMapSeq)toast(tr('Įvykio koordinatės nepasiekiamos.'),true);}finally{b.disabled=false;}return;
    }
    if(b.dataset.openCase)return run(()=>client.rpc('gi_open_case',{p_incident:b.dataset.openCase}),tr('Atvejo patikra pradėta.'));
    if(b.dataset.removePhoto){
      if(!await ask(tr('Pašalinti šią nuotrauką iš juodraščio?')))return;
      return run(()=>photos().remove([b.dataset.removePhoto]),tr('Nuotrauka pašalinta iš juodraščio.'));
    }
    if(b.dataset.photos){
      b.disabled=true;
      try{
        const id=b.dataset.photos,box=b.nextElementSibling,names=await photoSlots(id);
        box.replaceChildren();
        if(!names.length)box.textContent=tr('Nuotraukų nėra.');
        for(const name of names){
          const {data,error}=await photos().createSignedUrl(id+'/'+name,120);
          if(error)throw error;
          const img=document.createElement('img');img.src=data.signedUrl;img.alt=tr('Pranešimo nuotrauka ')+name;
          img.loading='lazy';img.width=160;img.style.maxWidth='100%';box.append(img);
          if(incidents.some(i=>i.id===id && i.reporter_id===currentUser.id && i.status==='draft')){
            const remove=document.createElement('button');remove.type='button';remove.className='outline';
            remove.dataset.removePhoto=id+'/'+name;remove.textContent=tr('Pašalinti nuotrauką ')+name;box.append(remove);
          }
        }
      }catch(e){toast(tr('Nuotraukos nepasiekiamos: ')+e.message,true);}finally{b.disabled=false;}
      return;
    }
    const item=incidents.find(v=>v.id===b.dataset.editIncident);
    if(!item||item.reporter_id!==currentUser?.id||item.status!=='draft')return;
    resetIncident();
    $('incidentId').value=item.id;$('incidentDescription').value=item.description;
    $('incidentCategory').value=item.category;$('incidentEventState').value=item.event_state;
    $('incidentCoords').value=item.latitude===null?'':item.latitude+', '+item.longitude;
    incidentLocation.sync(item.extra_points||[]);
    $('incidentObserved').value=window.giDeadlines.inputValue(item.observed_at||item.created_at);
    $('incidentEditor').open=true;
    $('incidentForm').scrollIntoView({behavior:'smooth',block:'start'});
  });
  $('incidentForm').addEventListener('submit',async event=>{
    event.preventDefault();
    if(mutationInFlight)return;
    const submit=event.submitter?.value==='submit',desc=$('incidentDescription').value.trim();
    const destination=$('incidentDestination').value,assignee=$('incidentAssignee').value,reviewDetails=incidentTaskDetails($('incidentReviewDetails').value,desc);
    incidentLocation.stop();
    const raw=$('incidentCoords').value.trim();
    const coordinates=raw?raw.match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/):null;
    if(raw&&(!coordinates||Math.abs(Number(coordinates[1]))>90||Math.abs(Number(coordinates[2]))>180))
      return toast(tr('Įveskite platumą ir ilgumą, pvz., 55.000, 24.000.'),true);
    const files=Array.from($('incidentPhotos').files);
    if(files.length>10 || files.some(f=>f.size>5*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(f.type)))
      return toast(tr('Pasirinkite iki 10 JPG, PNG arba WebP failų, po 5 MB.'),true);
    let observed;
    try { observed=window.giDeadlines.toInstant($('incidentObserved').value); }
    catch(error){return toast(error.message,true);}
    if(submit && Date.parse(observed)>Date.now()+10*60*1000){
      const actor=currentUser?.id;
      if(!await ask(tr('Pasirinktas įvykio laikas yra ateityje. Ar tikrai norite pateikti pranešimą su šia data?'),{action:tr('Pateikti')})||mutationInFlight||currentUser?.id!==actor)return;
    }
    if(!$('incidentId').value)$('incidentId').value=crypto.randomUUID();
    const payload={p_id:$('incidentId').value,p_description:desc,p_category:$('incidentCategory').value,
      p_event_state:$('incidentEventState').value,p_lat:coordinates?Number(coordinates[1]):null,p_lon:coordinates?Number(coordinates[2]):null};
    const controls=Array.from(event.target.elements).filter(c=>c!==event.submitter&&!c.disabled);
    controls.forEach(c=>c.disabled=true);
    $('incidentProgress').textContent=submit?tr('Pateikiamas pranešimas…'):tr('Saugomas juodraštis…');
    run(async()=>{
      const draft=await client.rpc('gi_incident_points_draft',{...payload,p_extra_points:incidentLocation.getExtra(),p_observed:observed});
      if(draft.error)throw draft.error;
      await uploadPhotos(payload.p_id,files);
      if(submit){
        const sent=destination==='review'?await client.rpc('gi_save_incident',{...payload,p_submit:true}):await client.rpc('gi_finish_incident',{...payload,p_destination:destination,p_volunteer:destination==='assigned'?assignee:null,p_details:destination==='assigned'?reviewDetails:null});
        if(sent.error)throw sent.error;
      }
      resetIncident();
    },submit?(destination==='team'?tr('Įvykis paskelbtas komandai.'):destination==='assigned'?tr('Patikra priskirta savanoriui.'):tr('Pranešimas pateiktas patikrai.')):tr('Juodraštis išsaugotas.')).then(ok=>{controls.forEach(c=>c.disabled=false);$('incidentProgress').textContent='';if(ok)$('incidentEditor').open=false;});
  });
  let lastAutoRefreshAt=Date.now();
  function refreshWhenIdle(){
    // Focus and visibility events often fire together; don't repeat full data loads.
    if(Date.now()-lastAutoRefreshAt<60000 || loading)return;
    // A native date picker can blur the window; replacing its card discards the edit.
    if(mutationInFlight || feedbackSending || (activePanel==='realCases'&&realCases.hasDraft?.()) || document.querySelector('#taskList details[open]') ||
       document.activeElement?.closest('#workspace form,#documentList [data-body]') || document.querySelector('#documentList textarea[data-dirty]'))return;
    lastAutoRefreshAt=Date.now();
    refreshWorkspace();
  }
  if(client){
    client.auth.onAuthStateChange((event,session)=>{
      if(!session || session.user?.id!==currentUser?.id || event==='PASSWORD_RECOVERY'){closeVideoDesk?.();closeVideoDesk=null;}
      if(event==='PASSWORD_RECOVERY')setTimeout(displayPasswordReset,0);
      if(event==='SIGNED_OUT'&&!passwordRecovery)setTimeout(showLoggedOut,0);
      if(event==='SIGNED_IN'&&session?.user&&!currentUser&&!passwordRecovery)setTimeout(onSignIn,0);
    });
    onSignIn().catch(e=>{if(passwordRecovery)return;if(currentUser&&!expiredSession(e)){recoverWorkspace(e);return;}showLoggedOut();notice(tr('Prisijungimo klaida. Bandykite dar kartą.'),true);});
    // Avoid expensive all-table polling at larger volunteer counts.
    // Refresh on return to the app, plus a conservative 3-minute visible-session fallback.
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)return;
      if(currentUser)refreshWhenIdle();
      else if(signupWaiting)checkSignedInAfterEmail();
    });
    window.addEventListener('focus',()=>{
      if(document.hidden)return;
      if(currentUser)refreshWhenIdle();
      else if(signupWaiting)checkSignedInAfterEmail();
    });
    setInterval(()=>{if(currentUser&&!document.hidden)refreshWhenIdle()},180000);
  }else{
    $('authLoading').hidden=true;$('authView').hidden=false;
    notice(tr('Nepavyko įkelti Supabase prisijungimo bibliotekos. Patikrink tinklą.'),true);
  }
})();

