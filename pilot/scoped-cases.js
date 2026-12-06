// II.C: scoped cases workspace; never stores real case content locally.
'use strict';
window.giRealCases = ({client, apiUrl, publishableKey, user, isStaff, volunteers, root, showMap=()=>false, pickMap=()=>false, closeMap=()=>{}, onExpensesChanged=()=>{}}) => {
  // Translate only application-owned UI text; user content and API values are unchanged.
  const tr=(text,params={})=>window.giI18n?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(match,key)=>Object.hasOwn(params,key)?String(params[key]):match);
  const displayLocale=()=>window.giI18n?.locale()||'lt-LT';
  const categories=[['description',tr('Aprašymas / vieta')],['photos',tr('Nuotraukos')],['documents',tr('Dokumentai')],['tasks',tr('Užduotys')],['emails',tr('Laiškai')],['history',tr('Istorija')],['contacts',tr('Kontaktai')]];
  let epoch=0, selected=null, cursor=null, query='', enabled=false, writing=false;
  const node=(tag,text,props={})=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;Object.assign(el,props);return el};
  const button=(text,fn)=>{const el=node('button',text,{type:'button'});el.addEventListener('click',fn);return el};
  const section=(title)=>{const el=node('section',null,{className:'card'});el.append(node('h3',title));return el};
  const message=(parent,text)=>parent.append(node('p',text,{className:'small'}));
  const rpc=async(name,args={})=>{const x=await client.rpc(name,args);if(x.error)throw x.error;return x.data};
  const live=(stamp,uid)=>enabled&&stamp===epoch&&user()?.id===uid;
  const expensesChanged=()=>{try{Promise.resolve(onExpensesChanged()).catch(()=>{});}catch{}};
  const clear=()=>{closeMap();epoch++;selected=null;cursor=null;query='';enabled=false;writing=false;root.replaceChildren()};
  async function gate(){try{return await rpc('gi_real_workspace_enabled')===true}catch{return false}}
  async function expenseGate(){try{return await rpc('gi_real_expense_workspace_enabled')===true}catch{return false}}
  let navLabel=tr('Išlaidos');
  async function available(){
    // An unavailable permission check is not a confirmed removal of access.
    // The app keeps an existing draft until this read succeeds; mutations and
    // opening the module still use the fail-closed gates below.
    const [cases,expenses]=await Promise.all([rpc('gi_real_workspace_enabled'),rpc('gi_real_expense_workspace_enabled')]);
    if(typeof cases!=='boolean'||typeof expenses!=='boolean')throw Error('Expense access check unavailable');
    navLabel=cases?(expenses?tr('Atvejai ir išlaidos'):tr('Atvejai')):tr('Išlaidos');return cases||expenses;
  }
  const sourceURL=x=>{
    const id=encodeURIComponent(x.external_id);
    if(!/^[A-Za-z0-9_-]{5,180}$/.test(x.external_id))return null;
    const bases={gmail_thread:'https://mail.google.com/mail/u/0/#all/',drive_file:'https://drive.google.com/open?id=',drive_folder:'https://drive.google.com/drive/folders/',google_doc:'https://docs.google.com/document/d/',google_sheet:'https://docs.google.com/spreadsheets/d/',google_slides:'https://docs.google.com/presentation/d/'};
    return bases[x.source_kind]?bases[x.source_kind]+id:null;
  };
  // Accept only canonical HTTPS Google URLs or an existing provider ID.
  // Never fetch the URL, copy the original, or change its Google permissions.
  function parseSource(kind,raw){
    const valid=/^[A-Za-z0-9_-]{5,180}$/;
    if(!linkKinds.some(([key])=>key===kind))throw Error('source');
    if(valid.test(raw))return raw;
    const url=new URL(raw);
    if(url.protocol!=='https:'||url.username||url.password||url.port)throw Error('source');
    let id=null;
    if(kind==='gmail_thread'&&url.hostname==='mail.google.com'&&/^\/mail\/(?:u\/\d+\/?)?$/.test(url.pathname)){
      id=url.hash.match(/^#(?:all|inbox|sent|starred|important|drafts|spam|trash)\/([A-Za-z0-9_-]+)$/)?.[1]||null;
    }else if(url.hostname==='drive.google.com'){
      if(kind==='drive_file'){
        id=url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)(?:\/(?:view|edit|preview))?\/?$/)?.[1]||null;
        if(url.pathname==='/open'&&url.searchParams.getAll('id').length===1)id=url.searchParams.get('id');
      }else if(kind==='drive_folder'){
        id=url.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)\/?$/)?.[1]||null;
      }
    }else if(url.hostname==='docs.google.com'){
      const types={google_doc:'document',google_sheet:'spreadsheets',google_slides:'presentation'};
      const match=url.pathname.match(/^\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]+)(?:\/(?:edit|view|preview|present))?\/?$/);
      if(match&&types[kind]===match[1])id=match[2];
    }
    if(!id||!valid.test(id))throw Error('source');
    return id;
  }
  async function table(name,columns,filter){
    let q=client.from(name).select(columns);for(const [key,value] of Object.entries(filter))q=q.eq(key,value);
    const x=await q.limit(100);if(x.error)throw x.error;return x.data||[];
  }

  const statuses=[['new',tr('Naujas')],['reviewing',tr('Tikrinamas')],['active',tr('Vykdomas')],['closed',tr('Užbaigtas')]];
  const linkKinds=[['gmail_thread',tr('Gmail laiškų gija')],['drive_file',tr('Drive failas')],['drive_folder',tr('Drive aplankas')],['google_doc',tr('Google dokumentas')],['google_sheet',tr('Google lentelė')],['google_slides',tr('Google skaidrės')]];
  function uuid(){
    if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();
    const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
    const hex=Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  }
  // Keep one request UUID per form; a retry after an ambiguous network result
  // uses the identical ID. Server-side idempotency and revision guards remain authoritative.
  function mutationForm(parent,label,fields,method,payload,after,stamp,uid,authorScope=null){
    const lockLetterInputs=method==='gi_real_letter_change';
    const canWrite=()=>authorScope ? lockLetterInputs&&!isStaff() : isStaff();
    if(!canWrite())return;
    const requestId=uuid(),details=node('details',null,{className:'card'}),form=node('form');
    details.append(node('summary',label),form);parent.append(details);
    const inputs={};
    for(const f of fields){
      const wrap=node('label',null,{className:'field'});wrap.append(document.createTextNode(f.label));
      const input=node(f.options?'select':(f.multiline?'textarea':'input'));
      input.name=f.key;input.required=f.required!==false;
      if(f.options){input.setAttribute('aria-label',f.label);for(const [value,title] of f.options)input.append(node('option',title,{value}));}
      else if(!f.multiline)input.type=f.type||'text';
      if(f.min)input.minLength=f.min;if(f.max)input.maxLength=f.max;
      if(f.pattern)input.pattern=f.pattern;if(f.value!=null)input.value=f.value;
      if(f.multiline)input.rows=3;
      wrap.append(input);form.append(wrap);inputs[f.key]=input;
      if(f.key==='points')form.append(button(tr('Pasirinkti taškus žemėlapyje / GPS'),()=>{
        if(!live(stamp,uid)||writing||retryArgs)return;
        let points;try{points=parsePoints(input.value);}catch{status.textContent=tr('Pataisykite koordinates prieš atverdami žemėlapį.');return;}
        if(!pickMap(points,result=>{
          if(!live(stamp,uid)||!input.isConnected)return;
          const value=result.map(p=>p.map(n=>Number(n).toFixed(6)).join(', ')).join('\n');
          if(input.value!==value){input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));}
        }))status.textContent=tr('Žemėlapis nepasiekiamas.');
      }));
    }
    const submit=node('button',label,{type:'submit'}),status=node('p','',{role:'status'});form.append(submit,status);
    let retryArgs=null;
    form.addEventListener('submit',async e=>{
      e.preventDefault();
      if(writing||!live(stamp,uid)||!canWrite())return;
      const values=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value.trim()]));
      let args;
      try{args=payload(values,requestId)}catch(error){
        status.textContent=method==='gi_real_add_link'
          ?(error instanceof RangeError?tr('Nuorodos pavadinimą turi sudaryti nuo 1 iki 180 ženklų.'):tr('Įklijuokite pasirinkto Google šaltinio originalią HTTPS nuorodą arba galiojantį ID.'))
          :tr('Patikrinkite įvestus duomenis.');
        return;
      }
      if(retryArgs&&JSON.stringify(retryArgs)!==JSON.stringify(args)){
        status.textContent=tr('Ankstesnio bandymo rezultatas nepatvirtintas. Atkurkite ankstesnes reikšmes ir pakartokite arba patikrinkite atvejį iš naujo.');return;
      }
      writing=true;submit.disabled=true;status.textContent=tr('Išsaugoma…');
      if(lockLetterInputs)for(const input of Object.values(inputs))input.disabled=true;
      let confirmed=false,result;
      try{
        const allowed=await gate();
        if(!live(stamp,uid)||!canWrite())return;
        if(!allowed){status.textContent=tr('Atvejų darbo vieta šiuo metu neaktyvi. Pakeitimai neišsaugoti.');return;}
        if(authorScope){
          if(!['save','submit'].includes(args.p_action)||args.p_scope!==authorScope.p_scope||args.p_target!==authorScope.p_target)return;
          const permitted=await rpc('gi_real_letter_access_state',authorScope).catch(()=>false);
          if(!live(stamp,uid)||!canWrite())return;
          if(permitted!==true){status.textContent=tr('Raštų rengimo leidimas nepatvirtintas. Pakeitimai neišsaugoti.');return;}
        }
        retryArgs=args;result=await rpc(method,args);
        if(lockLetterInputs&&result!==args.p_revision+1)throw Error('unconfirmed');
        if(method==='gi_real_add_response'&&result!==requestId)throw Error('unconfirmed');
        confirmed=true;
        if(live(stamp,uid)){status.textContent=tr('Išsaugota serveryje.');retryArgs=null}
      }catch(error){
        if(live(stamp,uid)){
          if(method==='gi_real_add_response'&&retryArgs&&error?.code==='GI001'){
            retryArgs=null;status.textContent=tr('Šis originalas jau užregistruotas kaip atsakymas šiame objekte.');
          }else status.textContent=lockLetterInputs&&retryArgs
            ?tr('Nepavyko patvirtinti rašto veiksmo. Pakartokite tą patį veiksmą arba iš naujo atverkite kortelę ir patikrinkite naujausią versiją.')
            :tr('Nepavyko patvirtinti išsaugojimo. Patikrinkite ryšį; kartojant naudojamas tas pats užklausos ID.');
        }
      }finally{
        writing=false;
        if(live(stamp,uid)){
          submit.disabled=false;
          if(lockLetterInputs){
            submit.textContent=retryArgs?tr('Pakartoti tą patį veiksmą'):label;
            for(const input of Object.values(inputs))input.disabled=!!retryArgs;
          }
        }
      }
      if(confirmed&&live(stamp,uid))await after(result);
    });
    return inputs;
  }
  function parsePoints(raw){
    const points=raw?raw.split(/\r?\n/).filter(x=>x.trim()).map(x=>{
      const m=x.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/);
      if(!m)throw Error('coordinates');const p=[Number(m[1]),Number(m[2])];if(Math.abs(p[0])>90||Math.abs(p[1])>180)throw Error('coordinates');return p;
    }):[];
    if(points.length>20)throw Error('too many points');
    return points;
  }
  // Basic signature check, not a malware scan or a full format parser.
  // Preserve the original bytes (including EXIF) for evidence.
  function evidenceSignature(bytes,mime){
    const at=(offset,values)=>values.every((v,i)=>bytes[offset+i]===v);
    const ascii=(offset,value)=>at(offset,[...value].map(c=>c.charCodeAt(0)));
    const n=bytes.length;
    if(n<12||n>10485760)return false;
    if(mime==='image/jpeg')return at(0,[255,216,255])&&at(n-2,[255,217]);
    if(mime==='image/png')return n>=45&&at(0,[137,80,78,71,13,10,26,10])&&at(8,[0,0,0,13])&&ascii(12,'IHDR')&&at(n-12,[0,0,0,0])&&ascii(n-8,'IEND');
    if(mime==='image/webp')return n>=16&&ascii(0,'RIFF')&&ascii(8,'WEBP')&&new DataView(bytes.buffer,bytes.byteOffset,n).getUint32(4,true)+8===n;
    if(mime==='application/pdf')return ascii(0,'%PDF-')&&new TextDecoder().decode(bytes.slice(-1024)).trimEnd().endsWith('%%EOF');
    return false;
  }
  async function checkEvidence(file,mime){
    if(!file||file.size<1||file.size>10485760)throw Error(tr('Leidžiami failai iki 10 MB.'));
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!evidenceSignature(bytes,mime))throw Error(tr('Failo turinys neatitinka JPG, PNG, WebP ar PDF formato.'));
    return bytes;
  }
  const evidenceBucket=()=>client.storage.from('gi-real-evidence');
  function evidenceUpload(parent,scope,stamp,uid){
    const details=node('details',null,{className:'card'}),form=node('form'),input=node('input',null,{type:'file',required:true,accept:'image/jpeg,image/png,image/webp,application/pdf'});
    const label=node('label',tr('Originalus failas (iki 10 MB)'));label.append(input);
    const submit=node('button',tr('Įkelti originalą'),{type:'submit'}),status=node('p','',{role:'status'});
    details.append(node('summary',tr('Pridėti failą')),form);form.append(label,submit,status);parent.append(details);
    let retry=null;
    form.addEventListener('submit',async e=>{
      e.preventDefault();if(writing||!live(stamp,uid)||!isStaff())return;
      const file=input.files?.[0];if(!file)return;
      if(retry&&retry.file!==file){status.textContent=tr('Ankstesnis įkėlimas nepatvirtintas. Atverkite kortelę iš naujo ir patikrinkite nebaigtus įkėlimus.');return;}
      writing=true;submit.disabled=true;input.disabled=true;let done=false;
      try{
        const bytes=await checkEvidence(file,file.type);
        if(!live(stamp,uid))return;
        const allowed=await gate();
        if(!live(stamp,uid))return;
        if(!allowed){status.textContent=tr('Atvejų darbo vieta šiuo metu neaktyvi. Failas neįkeltas.');return;}
        retry ||= {file,id:uuid()};
        const name=await rpc('gi_real_reserve_evidence',{p_id:retry.id,p_scope:scope.scope_kind,p_target:scope.id,p_filename:file.name,p_mime:file.type});
        if(!live(stamp,uid))return;
        const uploaded=await evidenceBucket().upload(name,file,{contentType:file.type,upsert:false});
        if(uploaded.error){
          // An earlier attempt may have succeeded before the connection failed.
          const existing=await evidenceBucket().download(name);
          if(existing.error)throw Error(tr('Įkėlimas nepatvirtintas. Pakartokite su tuo pačiu failu.'));
          const actual=new Uint8Array(await existing.data.arrayBuffer());
          if(actual.length!==bytes.length||!actual.every((v,i)=>v===bytes[i]))throw Error(tr('Įkeltas failas nesutampa su pasirinktu originalu.'));
        }
        if(!live(stamp,uid))return;
        if(await rpc('gi_real_finalize_evidence',{p_id:retry.id})!==true)throw Error(tr('Išsaugojimas nepatvirtintas.'));
        retry=null;done=true;
      }catch(e){if(live(stamp,uid))status.textContent=e.message||tr('Nepavyko patvirtinti įkėlimo.');}
      finally{writing=false;if(live(stamp,uid)){submit.disabled=false;input.disabled=false;}}
      if(done&&live(stamp,uid))await detail(scope);
    });
  }
  function renderEvidence(x,el,scope,stamp,uid){
    if(!x.uploaded_at){
      message(el,x.filename+tr(' · nebaigtas įkėlimas'));
      if(isStaff()&&x.added_by===uid){
        const status=node('p','',{role:'status'});
        const recover=button(tr('Patikrinti ir užbaigti įkėlimą'),async()=>{
          if(writing||!live(stamp,uid)||!isStaff())return;
          writing=true;recover.disabled=true;status.textContent=tr('Tikrinamas failo formatas ir bandoma užbaigti įkėlimą…');
          let done=false;
          try{
            if(!await gate())throw Error(tr('Atvejų darbo vieta šiuo metu neaktyvi.'));
            if(!live(stamp,uid)||!isStaff())return;
            const v=await evidenceBucket().download(x.object_name);if(v.error)throw Error(tr('Nepavyko gauti įkelto failo. Patikrinkite ryšį ir bandykite dar kartą.'));
            await checkEvidence(v.data,x.mime_type);
            if(!live(stamp,uid)||!isStaff())return;
            done=await rpc('gi_real_finalize_evidence',{p_id:x.id})===true;
            if(!done)throw Error(tr('Įkėlimo užbaigimas nepatvirtintas. Bandykite dar kartą.'));
          }catch(e){if(live(stamp,uid))status.textContent=e.message||tr('Nepavyko užbaigti įkėlimo.');}
          finally{writing=false;if(live(stamp,uid))recover.disabled=false;}
          if(done&&live(stamp,uid))await detail(scope);
        });
        el.append(recover,status);
      }
      return;
    }
    const status=node('p','',{role:'status'});
    const download=button(x.filename,async()=>{
      if(!live(stamp,uid)||download.disabled)return;
      download.disabled=true;status.textContent=tr('Atsisiunčiama…');
      try{
        const v=await evidenceBucket().download(x.object_name);if(!live(stamp,uid))return;
        if(v.error)throw v.error;
        const url=URL.createObjectURL(v.data),a=node('a',null,{href:url,download:x.filename});a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
        status.textContent='';
      }catch{if(live(stamp,uid))status.textContent=tr('Nepavyko atsisiųsti priedo. Bandykite dar kartą.');}
      finally{if(live(stamp,uid))download.disabled=false;}
    });
    el.append(download,status);
  }

  function renderLink(x,el,scope,stamp,uid){
    const url=sourceURL(x);if(!url)return;
    const row=node('div');
    row.append(node('a',x.title,{href:url,target:'_blank',rel:'noopener noreferrer'}),
      node('span',' · '+(linkKinds.find(([key])=>key===x.source_kind)?.[1]||tr('Originalas')),{className:'small'}));
    if(x.purpose==='response')row.append(node('span',tr(' · Institucijos atsakymas'),{className:'small'}));
    if(isStaff()){
      const status=node('p','',{role:'status'});
      const remove=button(tr('Pašalinti nuorodą'),async()=>{
        if(writing||!live(stamp,uid)||!isStaff()||!window.confirm(tr('Pašalinti šią nuorodą iš kortelės? Google originalas nebus ištrintas.')))return;
        writing=true;remove.disabled=true;let refresh=false;
        try{
          const allowed=await gate();
          if(!live(stamp,uid)||!isStaff())return;
          if(!allowed){status.textContent=tr('Atvejų darbo vieta šiuo metu neaktyvi. Nuoroda nepašalinta.');return;}
          const result=await rpc('gi_real_remove_link',{p_id:x.id});
          if(!live(stamp,uid))return;
          refresh=result===true||result===false;
          if(!refresh)throw Error('unconfirmed');
        }catch{if(live(stamp,uid))status.textContent=tr('Nepavyko patvirtinti nuorodos pašalinimo. Bandykite dar kartą.');}
        finally{writing=false;if(live(stamp,uid))remove.disabled=false;}
        if(refresh&&live(stamp,uid))await detail(scope);
      });
      row.append(remove,status);
    }
    el.append(row);
  }
  function editCase(parent,scope,desc,stamp,uid){
    if(!isStaff())return;
    const isCase=scope.scope_kind==='case',reload=()=>detail(scope);
    evidenceUpload(parent,scope,stamp,uid);
    const textField=(key,label,max,min=1,multiline=false)=>({key,label,max,min,multiline});
    if(isCase&&desc[0]){
      const d=desc[0];
      mutationForm(parent,tr('Keisti atvejo būseną'),[{key:'status',label:tr('Būsena'),options:statuses,value:d.status}],
        'gi_real_set_status',v=>({p_case:scope.id,p_revision:d.revision,p_status:v.status}),reload,stamp,uid);
      mutationForm(parent,tr('Pridėti įvykį'),[textField('description',tr('Įvykio aprašymas'),6000,5,true),{key:'points',label:tr('Koordinatės (platuma, ilguma; po vieną tašką eilutėje)'),max:1400,multiline:true,required:false}],
        'gi_real_add_incident_with_points',(v,id)=>{
          const points=parsePoints(v.points);
          return {p_id:id,p_case:scope.id,p_description:v.description,p_observed:null,p_points:points};
        },reload,stamp,uid);
    }
    mutationForm(parent,tr('Pridėti kontaktą'),[textField('details',tr('Kontaktinė informacija'),2000,1,true)],
      isCase?'gi_real_add_contact':'gi_real_add_incident_contact',
      (v,id)=>({p_id:id,[isCase?'p_case':'p_incident']:scope.id,p_details:v.details}),reload,stamp,uid);
    const people=volunteers();
    if(people.length)mutationForm(parent,tr('Priskirti užduotį'),[
      {key:'assignee',label:tr('Atsakingas savanoris'),options:[['',tr('Pasirinkite savanorį')],...people.map(p=>[p.id,p.display_name||tr('Savanoris')])]},
      textField('title',tr('Užduoties pavadinimas'),180,5),textField('instructions',tr('Užduoties instrukcijos'),4000,5,true),
      {key:'due',label:tr('Terminas (vietos laiku)'),type:'datetime-local',required:false}],
      isCase?'gi_real_grant_work':'gi_real_grant_incident_work',
      (v,id)=>({p_id:id,[isCase?'p_case':'p_incident']:scope.id,p_assignee:v.assignee,p_title:v.title,p_instructions:v.instructions,
        p_due:v.due?new Date(v.due).toISOString():null}),reload,stamp,uid);
    message(parent,tr('Gmail ir Drive originalai atidaromi Google sistemoje; nuoroda nesuteikia papildomų Google prieigos teisių.'));
    mutationForm(parent,tr('Pridėti originalo nuorodą'),[
      {key:'kind',label:tr('Šaltinis'),options:linkKinds},
      textField('title',tr('Nuorodos pavadinimas'),180),
      {key:'external',label:tr('Originali nuoroda arba ID'),max:2048,min:5}],
      'gi_real_add_link',(v,id)=>{
        if(!v.title||v.title.length>180)throw new RangeError('title');
        return {p_id:id,p_scope:scope.scope_kind,p_target:scope.id,p_kind:v.kind,
          p_external:parseSource(v.kind,v.external),p_title:v.title,p_purpose:'reference'};
      },reload,stamp,uid);
  }

  const responseTypes=[['acknowledgement',tr('Gavimo patvirtinimas')],['decision',tr('Sprendimas')],['other',tr('Kitas atsakymas')]];
  function responseForm(box,scope,work,workArgs,stamp,uid){
    if(!isStaff())return;
    const active=()=>live(stamp,uid)&&isStaff();
    const exact=x=>!x.revoked_at&&(scope.scope_kind==='case'
      ?x.case_id===scope.id&&x.incident_id===null:x.incident_id===scope.id);
    const choices=new Map(work.filter(exact).map(x=>[x.id,x.title]));
    const {work:picker}=mutationForm(box,tr('Registruoti atsakymą'),[
      {key:'type',label:tr('Atsakymo tipas'),options:[['',tr('Pasirinkite tipą')],...responseTypes]},
      {key:'sender',label:tr('Siuntėjas'),max:240},
      {key:'received',label:tr('Gavimo data'),type:'date'},
      {key:'kind',label:tr('Šaltinis'),options:linkKinds},
      {key:'title',label:tr('Nuorodos pavadinimas'),max:180},
      {key:'external',label:tr('Originali nuoroda arba ID'),min:5,max:2048},
      {key:'work',label:tr('Susieta užduotis'),options:[['',tr('Be užduoties')],...choices],required:false}
    ],'gi_real_add_response',(v,id)=>{
      if(!responseTypes.some(([key])=>key===v.type)||!v.sender||v.sender.length>240||!v.title||v.title.length>180
        ||!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(v.received)||(v.work&&!choices.has(v.work)))throw Error('response');
      return {p_id:id,p_scope:scope.scope_kind,p_target:scope.id,p_kind:v.kind,
        p_external:parseSource(v.kind,v.external),p_title:v.title,p_type:v.type,p_sender:v.sender,
        p_received:v.received,p_work:v.work||null};
    },()=>detail(scope),stamp,uid);
    if(work.length<workArgs.p_limit)return;
    let after=work.at(-1).id;
    const status=node('p','',{role:'status'});
    const more=button(tr('Įkelti daugiau susiejamų užduočių'),async()=>{
      if(!active()||writing||more.disabled)return;
      more.disabled=true;status.textContent=tr('Įkeliama…');
      try{
        const rows=await rpc('gi_real_scope_work',{...workArgs,p_after:after});
        if(!active())return;
        for(const x of rows)if(exact(x)&&!choices.has(x.id)){
          choices.set(x.id,x.title);picker.append(node('option',x.title,{value:x.id}));
        }
        after=rows.at(-1)?.id??after;more.hidden=rows.length<workArgs.p_limit;
        status.textContent=more.hidden?tr('Daugiau užduočių nėra.'):'';
      }catch{if(active())status.textContent=tr('Nepavyko įkelti užduočių. Bandykite dar kartą.');}
      finally{if(active())more.disabled=false;}
    });
    picker.form.prepend(more,status);
  }

  async function officialLetters(scope,stamp,uid){
    if(!live(stamp,uid)||!isStaff())return;
    const box=section(tr('Oficialūs raštai')),items=node('div'),status=node('p','',{role:'status'});
    root.append(box);
    message(box,tr('Tik darbuotojams. Autorius rengia ir pateikia; kitas darbuotojas peržiūri. Patvirtinimas rašto nepasirašo ir neišsiunčia.'));
    const labels={save:tr('Juodraštis'),submit:tr('Pateikta peržiūrai'),return:tr('Grąžinta taisyti'),approve:tr('Patvirtinta (nepasirašyta)')};
    const scoped={p_scope:scope.scope_kind,p_target:scope.id};
    const active=()=>live(stamp,uid)&&isStaff();
    const reload=()=>detail(scope);
    const fields=(x={})=>[
      {key:'recipient',label:tr('Adresatas'),max:240,value:x.recipient},
      {key:'subject',label:tr('Tema'),max:180,value:x.subject},
      {key:'body',label:tr('Rašto tekstas'),max:12000,multiline:true,value:x.body}
    ];
    function form(parent,label,action,letter,revision,inputs=[]){
      mutationForm(parent,label,inputs,'gi_real_letter_change',(v,id)=>{
        if(action==='approve'&&v.confirm!=='yes')throw Error('approval not confirmed');
        return {...scoped,p_letter:letter,p_request:id,p_revision:revision,p_action:action,
          p_recipient:v.recipient??null,p_subject:v.subject??null,p_body:v.body??null,p_note:v.note??null};
      },reload,stamp,uid);
    }
    function snapshot(parent,x,authorId=x.author_id){
      message(parent,tr('v{revision} · {status} · {date} · Veiksmą atliko: {actor}',{revision:x.revision,status:labels[x.action],date:new Date(x.recorded_at).toLocaleString(displayLocale(),{timeZone:'Europe/Vilnius'}),actor:x.actor_id}));
      message(parent,tr('Adresatas: ')+x.recipient);
      message(parent,tr('Tema: ')+x.subject);
      const body=node('p',x.body);body.style.whiteSpace='pre-wrap';body.style.overflowWrap='anywhere';parent.append(body);
      if(x.note)message(parent,tr('Peržiūros pastaba: ')+x.note);
      const exportStatus=node('p','',{role:'status'});
      const exportVersion=method=>{
        if(!active()||!parent.isConnected)return;
        const title=tr('Rašto projektas – v{revision}',{revision:x.revision});
        const text=[tr('Autorius: ')+authorId,tr('Būsena: ')+labels[x.action],
          tr('Adresatas: ')+x.recipient,tr('Tema: ')+x.subject,'',x.body].join('\n');
        try{
          window.giDocumentExport[method](title,text);
          exportStatus.textContent='';
        }catch{exportStatus.textContent=tr('Nepavyko eksportuoti šios versijos. Bandykite dar kartą.');}
      };
      parent.append(button(tr('Atsisiųsti v{revision} (DOCX)',{revision:x.revision}),()=>exportVersion('docx')),
        button(tr('Spausdinti v{revision}',{revision:x.revision}),()=>exportVersion('printDocument')),exportStatus);
    }
    function render(x){
      const card=node('details',null,{className:'card'});
      card.append(node('summary',x.subject+' · '+labels[x.action]));items.append(card);
      message(card,tr('Autorius: ')+x.author_id);snapshot(card,x);
      if(x.author_id===uid){
        if(x.action==='save'||x.action==='return')form(card,tr('Išsaugoti naują versiją'),'save',x.letter_id,x.revision,fields(x));
        if(x.action==='save')form(card,tr('Pateikti šią išsaugotą versiją peržiūrai'),'submit',x.letter_id,x.revision);
      }else if(x.action==='submit'){
        form(card,tr('Grąžinti taisyti'),'return',x.letter_id,x.revision,[{key:'note',label:tr('Ką reikia pataisyti?'),max:2000,multiline:true}]);
        form(card,tr('Patvirtinti v')+x.revision,'approve',x.letter_id,x.revision,[
          {key:'confirm',label:tr('Peržiūrėtos versijos patvirtinimas'),options:[['',tr('Pasirinkite')],['yes',tr('Patvirtinu šią versiją (be parašo ir siuntimo)')]]}
        ]);
      }
      if(x.revision<2)return;
      const history=node('div'),historyStatus=node('p','',{role:'status'});let before=x.revision;
      const moreHistory=button(tr('Rodyti ankstesnes versijas'),async()=>{
        if(!active()||moreHistory.disabled)return;
        moreHistory.disabled=true;historyStatus.textContent=tr('Įkeliama…');
        try{
          const q=await client.from('gi_real_letter_versions').select('revision,action,recipient,subject,body,note,actor_id,recorded_at')
            .eq('letter_id',x.letter_id).lt('revision',before).order('revision',{ascending:false}).limit(10);
          if(!active())return;
          if(q.error)throw q.error;
          for(const v of q.data){const entry=node('div');snapshot(entry,v,x.author_id);history.append(entry);}
          before=q.data.at(-1)?.revision??before;
          moreHistory.hidden=before===1||q.data.length<10;historyStatus.textContent='';
        }catch{if(active())historyStatus.textContent=tr('Nepavyko įkelti versijų istorijos.');}
        finally{if(active())moreHistory.disabled=false;}
      });
      card.append(history,moreHistory,historyStatus);
    }
    let after=null;
    const more=button(tr('Rodyti daugiau raštų'),()=>load());more.hidden=true;
    async function load(){
      if(!active()||more.disabled)return;
      more.disabled=true;status.textContent=tr('Įkeliama…');
      try{
        const page=await rpc('gi_real_scope_letters',{...scoped,p_after:after});
        if(!active())return;
        if(after===null)form(box,tr('Kurti rašto juodraštį'),'save',uuid(),0,fields());
        for(const x of page)render(x);
        after=page.at(-1)?.letter_id??after;more.hidden=page.length<12;
        status.textContent=page.length?'':(after===null?tr('Raštų šiame objekte nėra.'):tr('Daugiau raštų nėra.'));
      }catch{if(active()){status.textContent=tr('Nepavyko įkelti oficialių raštų.');more.hidden=false;}}
      finally{if(active())more.disabled=false;}
    }
    box.append(items,more,status);await load();
  }

  async function volunteerLetters(scope,stamp,uid){
    const scoped={p_scope:scope.scope_kind,p_target:scope.id};
    const active=()=>live(stamp,uid)&&!isStaff();
    const permitted=()=>rpc('gi_real_letter_access_state',scoped).catch(()=>false);
    if(!active()||await permitted()!==true||!active())return;
    const box=section(tr('Oficialūs raštai')),items=node('div'),status=node('p','',{role:'status'});
    const labels={save:tr('Juodraštis'),submit:tr('Pateikta peržiūrai'),return:tr('Grąžinta taisyti'),approve:tr('Patvirtinta (nepasirašyta)')};
    const fields=(x={})=>[
      {key:'recipient',label:tr('Adresatas'),max:240,value:x.recipient},
      {key:'subject',label:tr('Tema'),max:180,value:x.subject},
      {key:'body',label:tr('Rašto tekstas'),max:12000,multiline:true,value:x.body}
    ];
    const form=(parent,label,action,id,revision,inputs=[])=>mutationForm(parent,label,inputs,
      'gi_real_letter_change',(v,request)=>({...scoped,p_letter:id,p_request:request,p_revision:revision,
        p_action:action,p_recipient:v.recipient??null,p_subject:v.subject??null,p_body:v.body??null,p_note:null}),
      ()=>detail(scope),stamp,uid,scoped);
    let cursor=null,loaded=false;
    const more=button(tr('Rodyti daugiau raštų'),()=>load());more.hidden=true;
    message(box,tr('Čia galite rengti ir pateikti tik savo raštus. Pateikimas peržiūrai rašto neišsiunčia.'));
    box.append(items,more,status);root.append(box);
    async function load(initial=false){
      if(!active()||more.disabled)return;
      more.disabled=true;status.textContent=tr('Įkeliama…');
      try{
        if(!initial){
          const allowed=await permitted();
          if(!active())return;
          if(allowed!==true){box.remove();return;}
        }
        const page=await rpc('gi_real_scope_letters',{...scoped,p_after:cursor});
        if(!active())return;
        if(!Array.isArray(page))throw Error('Invalid letter list');
        if(!loaded){form(box,tr('Kurti rašto juodraštį'),'save',uuid(),0,fields());loaded=true;}
        for(const x of page){
          const inScope=scoped.p_scope==='incident'?x.incident_id===scope.id:x.case_id===scope.id&&x.incident_id===null;
          if(x.author_id!==uid||!inScope||!Object.hasOwn(labels,x.action))continue;
          const card=node('details',null,{className:'card'});items.append(card);
          card.append(node('summary',x.subject+' · '+labels[x.action]));
          message(card,tr('Adresatas: ')+x.recipient);
          const body=node('p',x.body);body.style.whiteSpace='pre-wrap';body.style.overflowWrap='anywhere';card.append(body);
          if(x.note)message(card,tr('Peržiūros pastaba: ')+x.note);
          if(x.action==='save'||x.action==='return')form(card,tr('Išsaugoti naują versiją'),'save',x.letter_id,x.revision,fields(x));
          if(x.action==='save')form(card,tr('Pateikti šią išsaugotą versiją peržiūrai'),'submit',x.letter_id,x.revision);
        }
        cursor=page.at(-1)?.letter_id??cursor;more.hidden=page.length<12;
        status.textContent=items.childElementCount?'':tr('Savo raštų šiame objekte nėra.');
      }catch{if(active()){status.textContent=tr('Nepavyko įkelti oficialių raštų.');more.hidden=false;}}
      finally{if(active())more.disabled=false;}
    }
    await load(true);
  }

  async function sharing(box,scope,stamp,uid){
    if(!isStaff())return;
    const people=volunteers();if(!people.length){message(box,tr('Nėra tinkamų aktyvių savanorių.'));return}
    const select=node('select',null,{ariaLabel:tr('Pasirinkti savanorį')});select.append(node('option',tr('Pasirinkite savanorį'),{value:''}));
    for(const p of people)select.append(node('option',p.display_name||tr('Savanoris'),{value:p.id}));box.append(select);
    const controls=node('div');box.append(controls);let seq=0;
    async function refresh(){
      const n=++seq,target=select.value;controls.replaceChildren();
      if(!target)return;
      const args={p_scope:scope.scope_kind,p_target:scope.id,p_user:target};
      try{
        const [f,p]=await Promise.all([rpc('gi_real_full_access_state',args),rpc('gi_real_partial_access_state',args)]);
        if(!live(stamp,uid)||n!==seq||select.value!==target)return;
        const full=f[0],partial=p[0],name=select.selectedOptions[0]?.textContent||'';
        message(controls,name+' · '+scope.label);
        if(full.inherited_access)message(controls,tr('Visa prieiga paveldėta iš atvejo. Įvykio leidimo atšaukimas jos nepanaikins.'));
        const status=node('p','',{role:'status'}),details=node('details');details.append(node('summary',tr('Pasirinktinė prieiga')));
        const defaults=['description','photos'],initial=partial.direct_categories.length?partial.direct_categories:defaults;
        if(!partial.direct_categories.length)message(details,tr('Siūlomi nustatymai, dar neišsaugoti.'));
        const inputs=categories.map(([key,label])=>{const wrap=node('label');const input=node('input',null,{type:'checkbox',checked:initial.includes(key),value:key});wrap.append(input,document.createTextNode(' '+label));if(partial.inherited_categories.includes(key))wrap.append(document.createTextNode(tr(' (paveldėta)')));details.append(wrap,node('br'));return input});
        async function change(method,payload){
          if(writing||!live(stamp,uid)||!isStaff()||select.value!==target)return;
          const choicesOpen=details.open;
          writing=true;select.disabled=true;for(const btn of controls.querySelectorAll('button'))btn.disabled=true;
          status.textContent=tr('Išsaugoma…');
          try{
            const result=await rpc(method,{...args,...payload});
            if(!live(stamp,uid)||!isStaff())return;
            if(method==='gi_real_set_letter_enabled'&&result!==payload.p_enabled)throw Error('unconfirmed');
            await refresh();
            const updated=controls.querySelector('details');
            if(live(stamp,uid)&&updated){updated.open=choicesOpen;message(controls,tr('Prieiga atnaujinta serverio pusėje.'));}
          }catch{if(live(stamp,uid))status.textContent=tr('Nepavyko patvirtinti pakeitimo. Atnaujinkite ir bandykite dar kartą.')}
          finally{writing=false;if(live(stamp,uid)){select.disabled=false;for(const btn of controls.querySelectorAll('button'))btn.disabled=false}}
        }
        controls.append(button(full.direct_access?tr('Atšaukti visą prieigą'):tr('Suteikti visą prieigą'),()=>change('gi_real_set_full_access',{p_grant:!full.direct_access})));
        message(controls,tr('Visa konkretaus objekto informacija, įskaitant konfidencialius duomenis. Tik skaitymas.'));
        details.append(button(tr('Išsaugoti pasirinktinę prieigą'),()=>change('gi_real_set_partial_access',{p_categories:inputs.filter(x=>x.checked).map(x=>x.value)})),button(tr('Atšaukti pasirinktinę prieigą'),()=>change('gi_real_set_partial_access',{p_categories:[]})));
        controls.append(details,status);
        const letterControls=node('div');controls.insertBefore(letterControls,status);
        const current=()=>live(stamp,uid)&&isStaff()&&n===seq&&select.value===target;
        try{
          const saved=await rpc('gi_real_letter_access_state',args);
          if(!current())return;
          if(typeof saved!=='boolean')throw Error('unconfirmed');
          const toggle=button(saved?tr('Atšaukti raštų rengimo leidimą'):tr('Leisti rengti raštus'),
            ()=>{if(current())void change('gi_real_set_letter_enabled',{p_enabled:!saved});});
          toggle.disabled=writing;
          letterControls.append(toggle);
          message(letterControls,tr('Leidimas galioja tik šiame objekte. Dar reikia dokumentų prieigos arba aktyvios užduoties šiame objekte. Leidimas nesuteikia teisės tvirtinti raštų.'));
        }catch{if(current())message(letterControls,tr('Nepavyko patikrinti raštų rengimo leidimo. Atnaujinkite kortelę.'));}
      }catch{if(live(stamp,uid)&&n===seq)message(controls,tr('Nepavyko patikrinti prieigos. Pakeitimai negalimi.'))}
    }
    select.addEventListener('change',refresh);
  }
  async function detail(scope){
    closeMap();const stamp=++epoch,uid=user()?.id;selected=scope;
    root.replaceChildren(button(tr('← Atvejų sąrašas'),()=>open()),button(tr('Atnaujinti atvejo kortelę'),()=>{
      if(stamp!==epoch||!enabled)return;
      const currentUid=user()?.id;
      if(currentUid!==uid){
        clear();
        if(currentUid)void open();
        return;
      }
      if(live(stamp,uid))void detail(scope);
    }));
    try{
      const allowed=await gate();
      if(!live(stamp,uid))return;
      if(!allowed)throw Error('closed');
      const visible=await rpc('gi_real_scope_list',{p_after:null,p_search:scope.id,p_limit:10});
      if(!live(stamp,uid))return;
      const latest=visible.find(x=>x.scope_kind===scope.scope_kind&&x.id===scope.id);
      if(!latest){await open();return}
      scope=latest;selected=scope;
      const box=section(scope.label);root.append(box);const filter=scope.scope_kind==='case'?{case_id:scope.id}:{incident_id:scope.id};
      const isCase=scope.scope_kind==='case';
      const workArgs={p_scope:scope.scope_kind,p_target:scope.id,p_after:null,p_limit:30};
      const [desc,contacts,links,evidence,work,events]=await Promise.all([
        table(isCase?'gi_real_cases':'gi_real_incidents',isCase?'id,title,summary,status,external_ref,revision':'id,description,observed_at',{id:scope.id}),
        table('gi_real_case_contacts','id,contact_details',filter),
        table('gi_real_links','id,title,source_kind,external_id,removed_at,purpose',filter),
        table('gi_real_evidence','id,filename,mime_type,object_name,added_by,uploaded_at,uploaded_bytes',filter),
        rpc('gi_real_scope_work',workArgs),
        table('gi_real_case_events','event_type,recorded_at',filter)
      ]);
      if(!live(stamp,uid))return;
      if(scope.description_visible){
        const mapButton=button(tr('Atverti žemėlapį'),async()=>{
          mapButton.disabled=true;
          try{
            const rows=[];for(let start=0;start<100;start+=25){
              const x=await client.from('gi_real_incident_locations').select('incident_id,points').eq(isCase?'case_id':'incident_id',scope.id).order('incident_id').range(start,start+24);
              if(x.error)throw x.error;if(!live(stamp,uid))return;rows.push(...(x.data||[]));if((x.data||[]).length<25)break;
            }
            const points=rows.flatMap(row=>row.points||[]);
            if(!points.length){message(box,tr('Prieinamų išsaugotų koordinačių nėra.'));return;}
            if(rows.length===100)message(box,tr('Rodoma iki 100 įvykių; kitus atverkite atskirai.'));
            if(!showMap(points,isCase?tr('Atvejo žemėlapis'):tr('Įvykio žemėlapis')))throw Error('map unavailable');
          }catch{if(live(stamp,uid))message(box,tr('Žemėlapio duomenys nepasiekiami.'));}finally{mapButton.disabled=false;}
        });box.append(mapButton);
      }
      for(const d of desc){message(box,d.summary||d.description);if(isCase)message(box,d.external_ref+' · '+(statuses.find(x=>x[0]===d.status)?.[1]||d.status));}
      if(isCase){
        const children=await table('gi_real_incidents','id,description',{case_id:scope.id});
        if(!live(stamp,uid))return;
        if(children.length){const childBox=section(tr('Susiję įvykiai'));for(const c of children)childBox.append(button(c.description.slice(0,180),()=>detail({scope_kind:'incident',id:c.id})));root.append(childBox);}
      }
      const replies=links.filter(x=>x.purpose==='response'&&!x.removed_at);
      for(const [label,items,render] of [
        [tr('Kontaktai'),contacts,(x,el)=>message(el,x.contact_details)],
        [tr('Dokumentai ir laiškai'),links.filter(x=>x.purpose!=='response'&&!x.removed_at),(x,el)=>renderLink(x,el,scope,stamp,uid)],
        [tr('Priedai'),evidence,(x,el)=>renderEvidence(x,el,scope,stamp,uid)],
        [tr('Istorija'),events,(x,el)=>message(el,x.event_type+' · '+new Date(x.recorded_at).toLocaleString(displayLocale(),{timeZone:'Europe/Vilnius'}))]
      ]){if(items.length){const sub=section(label);for(const x of items)render(x,sub);root.append(sub)}}
      if(replies.length||isStaff()){
        const sub=section(tr('Institucijų atsakymai'));root.append(sub);
        const cards=new Map();
        for(const x of replies){const row=node('div');renderLink(x,row,scope,stamp,uid);sub.append(row);cards.set(x.id,row);}
        responseForm(sub,scope,work,workArgs,stamp,uid);
        if(replies.length)void (async()=>{
          try{
            const details=await rpc('gi_real_response_details',{p_ids:[...cards.keys()]});
            if(!live(stamp,uid))return;
            for(const x of details){
              const card=cards.get(x.link_id);if(!card)continue;
              const type=responseTypes.find(([key])=>key===x.response_type)?.[1]||tr('Atsakymas');
              message(card,tr('{type} · Siuntėjas: {sender} · Gauta: {date}',{type,sender:x.sender,date:x.received_on}));
              if(x.work_title)message(card,tr('Susieta užduotis: ')+x.work_title);
            }
          }catch{if(live(stamp,uid))message(sub,tr('Nepavyko įkelti atsakymų metaduomenų. Atverkite kortelę iš naujo.'));}
        })();
      }
      if(work.length){
        const sub=section(tr('Užduotys')),items=node('div'),status=node('p','',{role:'status'});
        const append=rows=>{for(const x of rows){
          const row=node('div');items.append(row);
          renderWorkSummary(row,x);
          if(!isStaff()||x.revoked_at)continue;
          const revokeStatus=node('p','',{role:'status'});
          const revoke=button(tr('Atšaukti užduotį'),async()=>{
            if(writing||!live(stamp,uid)||!isStaff())return;
            writing=true;revoke.disabled=true;revokeStatus.textContent=tr('Atšaukiama…');
            let reload=false;
            try{
              const allowed=await gate();
              if(!live(stamp,uid)||!isStaff())return;
              if(!allowed){revokeStatus.textContent=tr('Atvejų darbo vieta šiuo metu neaktyvi. Atšaukimas neatliktas.');return;}
              const result=await rpc('gi_real_revoke_work',{p_id:x.id});
              // False can mean a previous attempt already revoked this task.
              reload=result===true||result===false;
              if(!reload)throw Error('unconfirmed');
            }catch{if(live(stamp,uid))revokeStatus.textContent=tr('Nepavyko patvirtinti užduoties atšaukimo. Bandykite dar kartą.');}
            finally{writing=false;if(live(stamp,uid))revoke.disabled=false;}
            if(reload&&live(stamp,uid)&&isStaff())await detail(scope);
          });
          row.append(revoke,revokeStatus);
        }};
        let after=work.at(-1).id;
        const more=button(tr('Rodyti daugiau užduočių'),async()=>{
          if(!live(stamp,uid)||more.disabled||more.hidden)return;
          more.disabled=true;status.textContent=tr('Įkeliama…');
          try{
            const next=await rpc('gi_real_scope_work',{...workArgs,p_after:after});
            if(!live(stamp,uid))return;
            append(next);after=next.at(-1)?.id||after;more.hidden=next.length<workArgs.p_limit;
            status.textContent=next.length?tr('Užduočių sąrašas papildytas.'):tr('Daugiau užduočių nėra.');
          }catch{if(live(stamp,uid))status.textContent=tr('Nepavyko gauti daugiau užduočių. Bandykite dar kartą.');}
          finally{if(live(stamp,uid))more.disabled=false;}
        });
        append(work);more.hidden=work.length<workArgs.p_limit;sub.append(items,more,status);root.append(sub);
      }
      if(isStaff()){
        const access=section(tr('Savanorio prieiga'));root.append(access);await sharing(access,scope,stamp,uid);
        if(!live(stamp,uid)||!isStaff())return;
        const editing=section(tr('Atvejo tvarkymas'));root.append(editing);editCase(editing,scope,desc,stamp,uid);
        if(isCase)void retentionReviews(scope,stamp,uid);
        await officialLetters(scope,stamp,uid);
      }else await volunteerLetters(scope,stamp,uid);

    }catch{if(live(stamp,uid)){selected=null;root.replaceChildren(button(tr('← Atvejų sąrašas'),()=>open()));message(root,tr('Nepavyko patikrinti informacijos prieigos. Atnaujinkite sąrašą.'))}}
  }
  async function retentionReviews(scope,stamp,uid){
    const box=section(tr('Saugojimo peržiūra')),status=node('p',tr('Įkeliama…'),{role:'status'});
    const active=()=>live(stamp,uid)&&isStaff();
    message(box,tr('Paskutinės 20 peržiūrų. Kita peržiūros data yra orientacinė; įrašas nenumato automatinio ištrynimo.'));
    box.append(status);root.append(box);
    mutationForm(box,tr('Įrašyti saugojimo peržiūrą'),[
      {key:'note',label:tr('Saugojimo peržiūros pastaba'),max:2000,multiline:true},
      {key:'next',label:tr('Kita peržiūros data'),type:'date',required:false}
    ],'gi_real_record_retention_review',(v,id)=>{
      if(!v.note||[...v.note].length>2000||(v.next&&!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(v.next)))throw Error('review');
      return {p_case:scope.id,p_request:id,p_note:v.note,p_next_review_on:v.next||null};
    },()=>detail(scope),stamp,uid);
    try{
      const result=await client.from('gi_real_retention_reviews').select('reviewer_id,reviewed_at,note,next_review_on')
        .eq('case_id',scope.id).order('reviewed_at',{ascending:false}).order('request_id',{ascending:false}).limit(20);
      if(!active())return;
      if(result.error)throw result.error;
      status.textContent=result.data.length?'':tr('Peržiūrų dar nėra.');
      for(const x of result.data){
        const row=node('article');box.append(row);
        message(row,new Date(x.reviewed_at).toLocaleString(displayLocale(),{timeZone:'Europe/Vilnius'})+tr(' · Peržiūrėjo: ')+x.reviewer_id);
        const note=node('p',x.note);note.style.whiteSpace='pre-wrap';note.style.overflowWrap='anywhere';row.append(note);
        if(x.next_review_on)message(row,tr('Kita peržiūra: ')+x.next_review_on);
      }
    }catch{if(active())status.textContent=tr('Nepavyko įkelti saugojimo peržiūrų. Atnaujinkite kortelę.');}
  }
  function renderWorkSummary(parent,x){
    message(parent,x.title+' · '+x.instructions+(x.revoked_at?tr(' (atšaukta)'):''));
    if(x.due_at){
      const line=node('p',tr('Terminas: '),{className:'small'});
      line.append(node('time',new Date(x.due_at).toLocaleString(displayLocale(),{timeZone:'Europe/Vilnius'}),{dateTime:x.due_at}));parent.append(line);
    }
  }
  async function personalWork(stamp,uid){
    const box=section(tr('Mano užduotys')),status=node('p',tr('Įkeliama…'),{role:'status'});
    const active=()=>live(stamp,uid)&&!isStaff();
    box.append(status);root.append(box);
    try{
      const rows=await rpc('gi_real_my_work');
      if(!active())return;
      status.textContent=rows.length===100?tr('Rodoma iki 100 užduočių.'):rows.length?'':tr('Priskirtų užduočių nėra.');
      for(const x of rows)renderWorkSummary(box,x);
    }catch{if(active())status.textContent=tr('Nepavyko įkelti priskirtų užduočių. Atnaujinkite darbo vietą.');}
  }
  async function expenseReceipt(file,forceStorage=false){
    const allowed=['image/jpeg','image/png','application/pdf'];
    const declared=file?.type;
    const unknown=declared===''||declared==='application/octet-stream';
    if(!file||(!unknown&&!allowed.includes(declared)))throw Error(tr('Pasirinkite JPG, PNG arba PDF kvitą.'));
    if(file.size<1||file.size>10485760)throw Error(tr('Kvito failas negali būti tuščias arba didesnis nei 10 MiB.'));
    const filename=file.name;
    if(!filename.trim()||[...filename].length>180||/[\x00-\x1f\x7f/\\]/.test(filename))throw Error(tr('Netinkamas kvito failo pavadinimas.'));
    let buffer;
    try{buffer=await file.arrayBuffer();}
    catch{
      // Some mobile/iCloud document providers reject arrayBuffer even after selection.
      // Retry the same original through FileReader without re-encoding or changing its bytes.
      try{buffer=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reader.onabort=()=>reject(Error('file'));reader.readAsArrayBuffer(file);});}
      catch{throw Error(tr('Nepavyko nuskaityti čekio failo. Patikrinkite ryšį arba pasirinkite failą iš naujo.'));}
    }
    const bytes=new Uint8Array(buffer);
    // Some mobile providers omit the MIME type. Use the original bytes, not the extension.
    const mime=unknown?allowed.find(type=>evidenceSignature(bytes,type)):declared;
    if(!mime||(!unknown&&!evidenceSignature(bytes,mime)))throw Error(tr('Failo turinys neatitinka JPG, PNG ar PDF formato.'));
    const metadata={p_mime:mime,p_filename:filename};
    if(forceStorage||file.size>65536){
      if(!crypto.subtle)throw Error(tr('Norint įkelti kvito originalą, reikia saugaus ryšio.'));
      const digest=await crypto.subtle.digest('SHA-256',bytes);
      const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      // Upload the exact bytes just validated and hashed. Reopening an iCloud
      // provider File here can fail on its second read even with a good network.
      const original=new File([bytes],filename,{type:mime,lastModified:file.lastModified});
      return {file:original,metadata:{...metadata,p_size:bytes.length,p_sha256:hash}};
    }
    let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return {metadata:{...metadata,p_receipt_base64:btoa(binary)}};
  }
  async function storeExpenseReceipt(request,active){
    const {args,receipt}=request;
    const {p_project,p_id}=args;
    const path=await rpc('gi_real_reserve_receipt',{p_project,p_id,...receipt.metadata});
    if(!active())return;
    if(typeof path!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(path))throw Error('Invalid reservation');
    const finalize=async()=>{
      if(request.inbox){
        const outcome=await client.functions.invoke('receipt-workspace-inbox',{method:'POST',body:{inboxSubmit:args}});
        if(outcome.error)throw Error('unconfirmed');
        const result=outcome.data;
        if(!result||!['queued','processing','review','posted','declined'].includes(result.state)
          ||typeof result.duplicate!=='boolean'||(!result.duplicate&&result.id!==p_id))throw Error('unconfirmed');
        return result;
      }
      const result=request.workspace
        ?await rpc('gi_real_submit_workspace_receipt',{...args,...request.workspace,p_receipt_base64:null,p_mime:null,p_filename:null})
        :await rpc('gi_real_finalize_receipt',args);
      if(result!==p_id)throw Error('unconfirmed');
      return result;
    };
    if(request.uploadAttempted){
      // A lost upload or finalize response may have followed a successful write.
      // Let SQL check the stored object; pending originals are not readable.
      try{return await finalize();}catch{if(!active())return;}
    }
    request.uploadAttempted=true;
    const mime=receipt.metadata.p_mime,original=receipt.file;
    // Storage wraps Files in multipart bodies; the file part needs the inferred MIME too.
    const upload=original.type===mime?original:new File([original],original.name,{type:mime,lastModified:original.lastModified});
    const result=await client.storage.from('gi-real-receipts').upload(path,upload,
      {contentType:mime,upsert:false});
    if(!active())return;
    if(result.error)throw result.error;
    return finalize();
  }
  function expenseSection(stamp,uid){
    const active=()=>live(stamp,uid),box=section(tr('Išlaidos'));
    const loadStatus=node('p','',{role:'status'}),reload=button(tr('Pakartoti projektų įkėlimą'),load);
    box.hidden=true;box.append(loadStatus,reload);root.prepend(box);
    let inboxEnabled=false;
    async function load(){
      if(!active()||reload.disabled)return;
      reload.disabled=true;
      try{
        const [available,inbox]=await Promise.all([rpc('gi_real_my_expense_projects'),
          rpc('gi_receipt_inbox_enabled')]);
        if(typeof inbox!=='boolean')throw Error('Invalid receipt intake status');
        const projects=available.filter(p=>p.can_submit===true||p.can_review===true);
        if(!active())return;
        if(!projects.length){box.remove();return}
        const submissions=projects.filter(p=>p.can_submit===true);
        inboxEnabled=inbox===true;
        if(submissions.length){
          if(inboxEnabled){
            const routeIds=await rpc('gi_real_workspace_receipt_projects');
            if(!active())return;
            if(!Array.isArray(routeIds))throw Error('Invalid receipt routing');
            const routed=submissions.filter(p=>routeIds.includes(p.project_id));
            if(routed.length)renderInbox(routed);
            else message(box,tr('Kvitų pateikimui dar nesukonfigūruotas jūsų apskaitos aplankas.'));
          }else render(submissions);
        }
        renderLists(projects,submissions.length>0);loadStatus.remove();reload.remove();box.hidden=false;
      }catch{if(active()){loadStatus.textContent=tr('Nepavyko įkelti išlaidų projektų.');box.hidden=false}}
      finally{reload.disabled=false}
    }
    function renderLists(projects,hasIntake){
      const target=window.location?.hash?.slice(1).split('/');
      const linked=target?.length===3 && target[0]==='kvitas' && modernId(target[2]) &&
        projects.some(p=>p.project_id===target[1]);
      const reviewBox=node('details',null,{className:'card expense-review',open:!hasIntake||linked});
      reviewBox.append(node('summary',tr('Istorija ir peržiūra')),node('h3',tr('Išlaidų peržiūra')));
      const picker=node('select'),label=node('label',tr('Rodyti išlaidas'),{className:'field'}),view=node('div');
      picker.setAttribute('aria-label',tr('Rodyti išlaidas'));
      picker.append(node('option',tr('Pasirinkite projektą'),{value:''}));
      for(const p of projects)picker.append(node('option',p.label,{value:p.project_id}));
      const filters=node('div',null,{className:'expense-filters'});
      const approval=node('select'),approvalLabel=node('label',tr('Išlaidų būsena'),{className:'field'});
      approval.setAttribute('aria-label',tr('Išlaidų būsena'));
      for(const [value,title] of [['pending',tr('Nepatvirtintos')],['accepted',tr('Patvirtintos')],['declined',tr('Atmestos')],['all',tr('Visos')]])
        approval.append(node('option',title,{value}));
      if(linked)approval.value='all';
      const author=node('select'),authorLabel=node('label',tr('Savanoris'),{className:'field',hidden:true});
      author.setAttribute('aria-label',tr('Savanoris'));author.append(node('option',tr('Visi pateikėjai'),{value:''}));
      approvalLabel.append(approval);authorLabel.append(author);
      const period=node('select'),periodLabel=node('label',tr('Pateikimo laikotarpis'),{className:'field'});
      period.setAttribute('aria-label',tr('Pateikimo laikotarpis'));
      for(const [value,title] of [['all',tr('Visas laikas')],['week',tr('Ši savaitė')],['month',tr('Šis mėnuo')],['previous',tr('Praėjęs mėnuo')],['custom',tr('Pasirinkti datas')]])
        period.append(node('option',title,{value}));
      const dates=node('div',null,{className:'expense-date-range',hidden:true});
      const from=node('input',null,{type:'date'}),to=node('input',null,{type:'date'});
      for(const [title,input] of [[tr('Pateikta nuo'),from],[tr('Pateikta iki'),to]]){
        const field=node('label',title,{className:'field'});field.append(input);dates.append(field);
      }
      label.append(picker);periodLabel.append(period);filters.append(approvalLabel,authorLabel,label,periodLabel,dates);
      reviewBox.append(filters,view);box.append(reviewBox);
      const states={submitted:tr('Pateikta'),accepted:tr('Priimta'),declined:tr('Atmesta')};
      const deliveryLabels={submitted:tr('Pateikta pristatyti'),processing:tr('Apdorojama'),drive_stored:tr('Originalas išsaugotas Drive'),
        sheets_recorded:tr('Įrašyta Sheets'),retry:tr('Laukiama pakartotinio bandymo'),operator_attention:tr('Reikia administratoriaus pagalbos')};
      // These filters use the submission date in Lithuania, not an inferred receipt date.
      const dayFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Vilnius',year:'numeric',month:'2-digit',day:'2-digit'});
      const dayInLithuania=value=>{
        if(value==null||value==='')return '';
        const date=new Date(value);
        if(!Number.isFinite(+date))return '';
        const parts=dayFormatter.formatToParts(date);
        const part=name=>parts.find(p=>p.type===name)?.value;
        return `${part('year')}-${part('month')}-${part('day')}`;
      };
      const validDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(+new Date(value+'T00:00:00Z'))
        &&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
      const range=()=>{
        const today=dayInLithuania(new Date()),date=new Date(today+'T12:00:00Z');
        if(period.value==='week'){
          date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
          return [date.toISOString().slice(0,10),today];
        }
        if(period.value==='month')return [today.slice(0,7)+'-01',today];
        if(period.value==='previous'){
          date.setUTCDate(0);const last=date.toISOString().slice(0,10);
          return [last.slice(0,7)+'-01',last];
        }
        return period.value==='custom'?[from.value,to.value]:['',''];
      };
      const expanded=new Set(),peopleByProject=new Map();let filterView=()=>{};
      const changeFilter=()=>{dates.hidden=period.value!=='custom';filterView();};
      period.addEventListener('change',changeFilter);from.addEventListener('change',changeFilter);to.addEventListener('change',changeFilter);
      approval.addEventListener('change',changeFilter);author.addEventListener('change',changeFilter);
      picker.addEventListener('change',()=>{author.value='';show();});
      if(linked)picker.value=target[1];
      else if(projects.some(p=>p.is_default===true))picker.value=projects.find(p=>p.is_default===true).project_id;
      else if(projects.length===1)picker.value=projects[0].project_id;
      let opened=false;
      const loadHistory=()=>{
        if(reviewBox.open&&!opened)show();
      };
      reviewBox.addEventListener('toggle',loadHistory);
      loadHistory();
      function show(){
        if(!active()||!reviewBox.open)return;
        opened=true;
        view.replaceChildren();filterView=()=>{};
        const project=projects.find(p=>p.project_id===picker.value);
        if(!project)return;
        const pane=node('div'),items=node('div'),status=node('p','',{role:'status'});
        const current=()=>active()&&pane.isConnected&&picker.value===project.project_id;
        const canReview=project.can_review===true;
        const filtered=()=>period.value!=='all'||approval.value!=='all'||!!author.value;
        const more=button(tr('Rodyti daugiau išlaidų'),()=>void loadPage(filtered()?5:1));more.hidden=true;
        const refresh=button(tr('Atnaujinti sąrašą'),show);
        let after=null,complete=false,loading=false,error='',inboxLoading=inboxEnabled,inboxError='',inboxLimited=false;
        const loaded=new Map(),people=peopleByProject.get(project.project_id)||new Map();
        peopleByProject.set(project.project_id,people);
        authorLabel.hidden=!canReview;author.disabled=!canReview;
        if(!canReview)author.value='';
        const updatePeople=()=>{
          const selectedAuthor=author.value;
          author.replaceChildren(node('option',tr('Visi pateikėjai'),{value:''}));
          for(const [id,name] of [...people].sort((a,b)=>a[1].localeCompare(b[1],displayLocale())))
            author.append(node('option',name,{value:id}));
          author.value=people.has(selectedAuthor)?selectedAuthor:'';
        };
        const addPerson=row=>{
          const id=row.author_id||(row.own_submission===true?uid:null);
          if(!canReview||typeof id!=='string'||!id)return;
          const name=typeof row.submitter_name==='string'&&row.submitter_name.trim()
            ?row.submitter_name.trim():id===uid?tr('Aš'):people.get(id)||tr('Neįvardytas pateikėjas');
          if(people.get(id)!==name){people.set(id,name);updatePeople();}
        };
        if(canReview)for(const person of volunteers()){
          if(person.id&&person.display_name)people.set(person.id,person.display_name);
        }
        updatePeople();
        const approvalState=entry=>entry.kind==='inbox'
          ?entry.row.state==='declined'?'declined':entry.row.approved===true||entry.row.approval_state==='approved'?'accepted':'pending'
          :entry.row.state==='accepted'?'accepted':entry.row.state==='declined'?'declined':'pending';
        const sortRows=()=>{
          const rank={pending:0,accepted:1,declined:2};
          for(const {element} of [...loaded.values()].sort((a,b)=>rank[approvalState(a)]-rank[approvalState(b)]
            ||(b.row.submitted_at||'').localeCompare(a.row.submitted_at||'')||a.row.id.localeCompare(b.row.id)))items.append(element);
        };
        pane.append(refresh,items,more,status);view.append(pane);
        const applyFilter=()=>{
          if(!current())return false;
          const [start,end]=range(),invalid=(start&&!validDay(start))||(end&&!validDay(end))||(start&&end&&start>end);
          let visible=0;
          for(const entry of loaded.values()){
            const {row,element}=entry,day=dayInLithuania(row.submitted_at);
            const person=row.author_id||(row.own_submission===true?uid:null);
            element.hidden=!!invalid||!!((start||end)&&(!day||(start&&day<start)||(end&&day>end)))
              ||(approval.value!=='all'&&approvalState(entry)!==approval.value)
              ||(canReview&&!!author.value&&person!==author.value);
            if(!element.hidden)visible++;
          }
          more.hidden=complete||!!invalid;more.disabled=loading;
          more.textContent=period.value!=='all'?tr('Ieškoti daugiau šiuo laikotarpiu'):filtered()?tr('Ieškoti daugiau pagal filtrus'):tr('Rodyti daugiau išlaidų');
          if(invalid){status.textContent=tr('Patikrinkite laikotarpį: pradžios data turi būti ne vėlesnė už pabaigos datą.');return false;}
          const empty=approval.value==='pending'?tr('Nepatvirtintų išlaidų pagal pasirinktus filtrus nėra. Patvirtintas rasite pasirinkę „Patvirtintos“.'):tr('Išlaidų pagal pasirinktus filtrus nėra.');
          const coverage=complete?(visible?tr('Rodoma išlaidų: {visible}.',{visible}):empty)
            :tr('Rodoma išlaidų: {visible} iš {loaded} įkeltų. Sąrašas dar ne visas – galite įkelti daugiau.',{visible,loaded:loaded.size});
          status.textContent=((loading||inboxLoading)?tr('Įkeliama… '):'')+(error?error+' ':'')+(inboxError?inboxError+' ':'')+coverage;
          if(inboxLimited)status.textContent+=tr(' Apdorojamų kvitų sąrašas sutrumpintas; nepatvirtinti rodomi pirmiausia.');
          return true;
        };
        filterView=()=>{if(applyFilter()&&!complete&&!loading&&filtered())void loadPage(5);};
        if(inboxEnabled)void renderInboxHistory(items,project,current,show,linked&&picker.value===target[1]?target[2]:null,
          (row,element)=>{
            if(loaded.has(row.id)){element.remove();return;}
            loaded.set(row.id,{row,element,kind:'inbox'});addPerson(row);sortRows();applyFilter();
          },result=>{
            inboxLoading=false;inboxError=result.error?tr('Nepavyko įkelti apdorojamų kvitų.'):'';
            inboxLimited=result.limited===true;applyFilter();
          });
        void loadPage(filtered()?5:1);
        async function loadPage(maxPages=1){
          if(!current()||loading||complete)return;
          loading=true;error='';applyFilter();
          try{
            // The existing server cursor is UUID-based, so an empty filtered page
            // never proves that the selected period is empty. Limit each batch.
            for(let page=0;page<maxPages&&!complete;page++){
              const rows=await rpc('gi_real_project_expenses',{p_project:project.project_id,p_id:null,p_after:after});
              if(!current())return;
              if(!Array.isArray(rows))throw Error('Invalid expense page');
              for(const x of rows){
                if(x.project_id===project.project_id&&(canReview||x.author_id===uid)&&loaded.get(x.id)?.kind!=='expense'){
                  loaded.get(x.id)?.element.remove();
                  const element=renderRow(x);loaded.set(x.id,{row:x,element,kind:'expense'});addPerson(x);
                }
              }
              const next=rows.at(-1)?.id??after;
              if(rows.length===25&&(!next||(after&&next<=after)))throw Error('Repeated expense cursor');
              after=next;complete=rows.length<25;
            }
            // Move existing nodes instead of recreating forms: filtering and paging
            // keep disclosure state and unfinished review text intact.
            sortRows();
          }catch{if(current())error=tr('Nepavyko įkelti viso sąrašo. Bandykite dar kartą.');}
          finally{if(current()){loading=false;applyFilter();}}
        }
        function renderRow(x){
          const card=node('details',null,{className:'card expense-item'}),summary=node('summary'),body=node('div',null,{className:'expense-item-body'});
          const state=node('span',null,{className:'expense-item-state'}),receiptStatus=node('p','',{role:'status'});
          const identity=project.project_id+':'+x.id;card.open=expanded.has(identity)||(linked&&target[1]===project.project_id&&target[2]===x.id);
          card.addEventListener('toggle',()=>card.open?expanded.add(identity):expanded.delete(identity));
          const key={p_project:project.project_id,p_id:x.id};
          const reviewNote=node('p',null,{className:'small'});
          const showState=(value,note)=>{state.textContent=states[value]||tr('Nežinoma būsena');reviewNote.textContent=note?tr('Peržiūros pastaba: ')+note:'';reviewNote.hidden=!note;};
          const heading=node('span',null,{className:'expense-item-heading'}),meta=node('span',null,{className:'expense-item-meta'});
          heading.append(node('span',x.purpose||tr('Išlaidos'),{className:'expense-item-purpose'}),node('strong',new Intl.NumberFormat(displayLocale(),{minimumFractionDigits:2,maximumFractionDigits:2}).format(x.amount_eur_cents/100)+' €',{className:'expense-item-amount'}));
          const day=dayInLithuania(x.submitted_at);
          if(canReview&&x.submitter_name)meta.append(node('span',x.submitter_name));
          meta.append(node('span',day?tr('Pateikta ')+day:tr('Pateikimo data nenurodyta')),state);
          if(x.delivery)meta.append(node('span',deliveryLabels[x.delivery.state]||tr('Pristatymo būsena neaiški')));
          summary.append(heading,meta);card.append(summary,body);
          message(body,x.purpose+(x.author_id===uid?tr(' · Mano išlaidos'):''));
          if(x.author_id!==uid&&typeof x.submitter_name==='string'&&x.submitter_name.trim())message(body,tr('Pateikė: ')+x.submitter_name);
          message(body,x.request_compensation?tr('Prašoma kompensacijos'):tr('Kompensacijos neprašoma'));
          showState(x.state,x.review_note);body.append(reviewNote);
          if(x.delivery){
            const d=x.delivery;
            const labels=new Map([
              ['submitted',tr('Pateikta pristatyti')],['processing',tr('Apdorojama')],
              ['drive_stored',tr('Originalas išsaugotas Drive')],['sheets_recorded',tr('Įrašyta Sheets')],
              ['retry',tr('Laukiama pakartotinio bandymo')],['operator_attention',tr('Reikia administratoriaus pagalbos')]
            ]);
            const delivery=node('div');delivery.style.overflowWrap='anywhere';body.append(delivery);
            message(delivery,tr('Kvito pristatymas: ')+(labels.get(d.state)||tr('Nežinoma būsena')));
            const providerId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
            if(providerId(d.drive_file_id)||providerId(d.travel_sheet_id)){
              const links=node('p',null,{className:'actions'});
              if(providerId(d.drive_file_id))links.append(node('a',tr('Čekis „Drive“'),{
                href:'https://drive.google.com/file/d/'+d.drive_file_id+'/view',target:'_blank',rel:'noopener noreferrer'}));
              if(providerId(d.travel_sheet_id))links.append(node('a',d.travel_mode==='monthly_v2'?tr('Bendras kelionių lapas'):tr('Kelionės lapas'),{
                href:'https://docs.google.com/spreadsheets/d/'+d.travel_sheet_id+'/edit',target:'_blank',rel:'noopener noreferrer'}));
              delivery.append(links);
            }
            message(delivery,tr('Kvito ID: ')+x.id);
            if(d.kind==='fuel'&&d.journey_id)message(delivery,tr('Kelionės ID: ')+d.journey_id);
            if(d.state==='retry'||d.state==='operator_attention'){
              if(d.drive_stored_at)message(delivery,tr('Originalas jau išsaugotas Drive.'));
              if(d.state==='retry'&&d.retry_after){
                const line=node('p',tr('Kitas bandymas ne anksčiau kaip: '),{className:'small'});
                line.append(node('time',new Date(d.retry_after).toLocaleString(displayLocale(),{timeZone:'Europe/Vilnius'}),{dateTime:d.retry_after}));
                delivery.append(line);
              }
            }
          }
          message(body,tr('Kvito failas: ')+x.receipt_filename);
          if(x.duplicate_original===true)message(body,tr('Tas pats kvito failas pateiktas daugiau nei kartą to paties asmens šiame projekte.'));
          const receipt=button(tr('Atsisiųsti kvito originalą'),async()=>{
            if(!current()||receipt.disabled)return;
            receipt.disabled=true;receiptStatus.textContent=tr('Gaunamas kvitas…');
            try{
              const rows=await rpc('gi_real_project_expenses',{...key,p_after:null});
              if(!current())return;
              const file=rows.find(r=>r.id===x.id&&r.project_id===key.p_project&&(canReview||r.author_id===uid));
              if(!file?.receipt_filename||!['image/jpeg','image/png','application/pdf'].includes(file.receipt_mime))throw Error('receipt unavailable');
              let original;
              if(file.receipt_storage===true){
                const path=file.receipt_storage_path,size=file.receipt_size;
                if(typeof path!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(path)
                   ||!Number.isInteger(size)||size<1||size>10485760)throw Error('receipt unavailable');
                const result=await client.storage.from('gi-real-receipts').download(path);
                if(!current())return;
                if(result.error||!result.data||result.data.size!==size)throw Error('receipt unavailable');
                original=result.data;
              }else{
                if(!file.receipt_base64)throw Error('receipt unavailable');
                const bytes=Uint8Array.from(atob(file.receipt_base64),c=>c.charCodeAt(0));
                original=new Blob([bytes],{type:file.receipt_mime});
              }
              const url=URL.createObjectURL(original);
              const link=node('a',null,{href:url,download:file.receipt_filename,hidden:true});
              card.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
              receiptStatus.textContent='';
            }catch{if(current())receiptStatus.textContent=tr('Nepavyko gauti kvito originalo. Bandykite dar kartą.');}
            finally{if(current())receipt.disabled=false;}
          });
          body.append(receipt,receiptStatus);items.append(card);
          if(!canReview||(x.author_id===uid&&project.auto_approve_own!==true)||x.state!=='submitted')return card;
          const form=node('form',null,{autocomplete:'off'}),decision=node('select',null,{required:true});
          decision.setAttribute('aria-label',tr('Sprendimas'));
          decision.append(node('option',tr('Pasirinkite sprendimą'),{value:''}),node('option',tr('Priimti'),{value:'accepted'}),node('option',tr('Atmesti'),{value:'declined'}));
          const note=node('textarea',null,{required:true,maxLength:500,rows:3});
          for(const [title,input] of [[tr('Sprendimas'),decision],[tr('Peržiūros pastaba'),note]]){
            const field=node('label',title,{className:'field'});field.append(input);form.append(field);
          }
          const submit=node('button',tr('Įrašyti sprendimą'),{type:'submit'}),reviewStatus=node('p','',{role:'status'});
          const cancel=button(tr('Atšaukti'),()=>{
            if(submit.disabled)return;
            if(retry){refresh.click();return;}
            decision.value='';note.value='';delete form.dataset.expenseReviewDraft;
            reviewStatus.textContent='';card.open=false;summary.focus();
          });
          form.append(submit,cancel,reviewStatus);body.append(form);
          form.addEventListener('input',()=>{form.dataset.expenseReviewDraft='';});
          form.addEventListener('change',()=>{form.dataset.expenseReviewDraft='';});
          let retry=null;
          form.addEventListener('submit',async e=>{
            e.preventDefault();if(!current()||submit.disabled)return;
            const args=retry??{...key,p_decision:decision.value,p_note:note.value.trim()};
            if(!['accepted','declined'].includes(args.p_decision)||!args.p_note){reviewStatus.textContent=tr('Pasirinkite sprendimą ir įrašykite pastabą.');return;}
            submit.disabled=true;decision.disabled=true;note.disabled=true;refresh.disabled=true;
            reviewStatus.textContent=tr('Įrašoma…');retry=args;
            try{
              if(await rpc('gi_real_review_expense',args)!==true)throw Error('unconfirmed');
              if(!current())return;
              x.state=args.p_decision;x.review_note=args.p_note;showState(args.p_decision,args.p_note);form.remove();
              sortRows();applyFilter();expensesChanged();
            }catch{
              if(current()){
                reviewStatus.textContent=tr('Nepavyko patvirtinti sprendimo. Pakartokite tą patį sprendimą arba atnaujinkite sąrašą.');
                submit.textContent=tr('Pakartoti tą patį sprendimą');
              }
            }finally{if(current()){submit.disabled=false;refresh.disabled=false;}}
          });
          return card;
        }
      }
    }
    const modernId=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
    function renderInbox(projects){
      const card=node('div',null,{className:'card expense-intake'}),form=node('form',null,{noValidate:true});
      card.dataset.receiptIntake='';
      const field=(title,input)=>{
        const label=node('label',title,{className:'field'});label.append(input);form.append(label);return input;
      };
      const picker=field(tr('Čekio nuotrauka arba PDF'),node('input',null,{type:'file',accept:'image/jpeg,image/png,application/pdf',required:true}));
      picker.parentElement.className='field expense-receipt-picker';
      const general=projects.find(row=>row.is_default===true)||(projects.length===1?projects[0]:null);
      const namedProjects=projects.filter(row=>row!==general);
      const related=field(tr('Išlaida susijusi su projektu'),node('input',null,{type:'checkbox'}));
      related.parentElement.hidden=!general||namedProjects.length===0;
      const project=field(tr('Projektas'),node('select',null,{required:true}));
      project.append(node('option',tr('Pasirinkite projektą'),{value:''}));
      for(const row of projects)project.append(node('option',row.label,{value:row.project_id}));
      if(general)project.value=general.project_id;
      const kind=field(tr('Išlaidos rūšis'),node('select'));
      kind.setAttribute('aria-label',tr('Išlaidos rūšis'));
      project.setAttribute('aria-label',tr('Projektas'));
      kind.append(node('option',tr('Kita išlaida'),{value:'other'}),node('option',tr('Kuras'),{value:'fuel'}));
      const route=field(tr('Maršrutas'),node('input',null,{maxLength:500,placeholder:tr('Pvz., Vilnius – Ukmergė – Vilnius')}));
      const purpose=field('',node('textarea',null,{maxLength:500,rows:2,required:true}));
      const title=node('span',tr('Pirkimo paskirtis'));purpose.parentElement.prepend(title);
      const compensate=field(tr('Prašau kompensacijos'),node('input',null,{type:'checkbox'}));
      const status=node('p','',{role:'status'});
      const notice=node('p',tr('Pateikdami kvitą sutinkate, kad „OpenAI“ nuskaitytų jo duomenis. Kvitas išsaugomas ir nepavykus nuskaityti.'),{className:'small'});
      const send=node('button',tr('Pateikti kvitą'),{type:'submit',className:'primary'});
      form.append(notice,send,status);card.append(node('h3',tr('Pateikti kvitą')),form);box.append(card);
      let busy=false,retry=null,previousKind='other';
      function syncProject(){
        project.parentElement.hidden=!!general&&!related.checked;
        project.disabled=project.parentElement.hidden;
        if(general&&!related.checked)project.value=general.project_id;
        for(const option of project.options)option.hidden=!!general&&related.checked&&option.value===general.project_id;
      }
      function sync(){
        const fuel=kind.value==='fuel';
        route.disabled=route.parentElement.hidden=!fuel;
        title.textContent=fuel?tr('Kelionės tikslas'):tr('Pirkimo paskirtis');
        purpose.setAttribute('aria-label',title.textContent);
        purpose.placeholder=fuel?tr('Pvz., susitikimas su miško savininku'):tr('Pvz., laidas įrangai');
        syncProject();
      }
      related.addEventListener('change',()=>{
        if(related.checked&&project.value===general?.project_id)project.value='';
        syncProject();
      });
      kind.addEventListener('change',()=>{
        if(kind.value!==previousKind){route.value='';purpose.value='';previousKind=kind.value;}
        sync();
      });
      form.addEventListener('change',()=>{card.dataset.activeDraft='';});
      form.addEventListener('input',()=>{card.dataset.activeDraft='';});
      form.addEventListener('submit',event=>{event.preventDefault();void submit();});
      sync();
      async function submit(){
        if(!active()||busy)return;
        const clean=value=>value.trim()&&[...value.trim()].length<=500&&!/[\x00-\x1f\x7f-\x9f]/.test(value.trim());
        if(!retry){
          if(!picker.files[0]){status.textContent=tr('Įkelkite kvito nuotrauką arba PDF.');return;}
          if(!projects.some(p=>p.project_id===project.value)||(related.checked&&project.value===general?.project_id)){
            status.textContent=tr('Pasirinkite projektą.');return;
          }
          if(!clean(purpose.value)||(kind.value==='fuel'&&!clean(route.value))){
            status.textContent=kind.value==='fuel'?tr('Įrašykite maršrutą ir kelionės tikslą.'):tr('Įrašykite pirkimo paskirtį.');return;
          }
        }
        busy=true;
        const fields=[picker,related,project,kind,route,purpose,compensate,send],file=picker.files[0];
        for(const input of fields)input.disabled=true;
        status.textContent=tr('Saugomas kvitas…');
        try{
          if(!retry){
            let receipt;
            try{receipt=await expenseReceipt(file,true);}
            catch(error){if(active())status.textContent=error.message||tr('Nepavyko paruošti kvito.');return;}
            if(user()?.id!==uid)return;
            retry={inbox:true,receipt,args:{p_project:project.value,p_id:uuid(),p_purpose:purpose.value.trim(),
              p_route:kind.value==='fuel'?route.value.trim():null,p_compensation:compensate.checked,p_allow_scan:true}};
          }
          if(user()?.id!==uid)return;
          const result=await storeExpenseReceipt(retry,()=>user()?.id===uid);
          if(!active())return;
          retry=null;form.reset();related.checked=false;previousKind='other';route.value='';purpose.value='';sync();
          delete card.dataset.activeDraft;expensesChanged();
          status.textContent=result.state==='declined'?tr('Šis kvitas jau buvo atmestas. Priežastį rasite istorijoje.')
            :result.duplicate?tr('Šis kvitas jau pateiktas. Dublikato nekūrėme.')
            :result.approved===true?tr('Kvitas išsaugotas ir automatiškai patvirtintas. Duomenys tvarkomi apskaitai.')
            :result.state==='posted'?tr('Kvitas jau įrašytas apskaitai.')
            :tr('Kvitas išsaugotas ir perduotas apdoroti. Jį patvirtins vadovas.');
        }catch{
          if(active())status.textContent=tr('Pateikimo nepavyko patvirtinti. Pakartokite tą patį pateikimą.');
        }finally{
          busy=false;
          if(active()){
            for(const input of fields)input.disabled=!!retry;
            send.disabled=false;send.textContent=retry?tr('Pakartoti tą patį pateikimą'):tr('Pateikti kvitą');
            if(!retry)sync();
          }
        }
      }
    }
    async function renderInboxHistory(parent,project,current,refresh,targetId,onRow,onDone){
      try{
        const rows=await rpc('gi_receipt_inbox_list',{p_project:project.project_id});
        if(!current())return;
        if(!Array.isArray(rows))throw Error('Invalid receipt queue');
        for(const row of rows){
          if(!modernId(row.id))continue;
          const card=node('details',null,{className:'card expense-item'});
          const label=row.state==='declined'?tr('Atmesta'):row.approved===true
            ?(row.state==='review'?tr('Patvirtinta · reikia papildyti duomenis'):tr('Patvirtinta · apdorojama'))
            :(row.state==='review'?tr('Laukia patvirtinimo'):tr('Apdorojama · laukia patvirtinimo'));
          const who=project.can_review&&row.submitter_name?' · '+row.submitter_name:'';
          card.append(node('summary',(row.purpose||tr('Kvitas'))+who+' · '+label));parent.append(card);
          onRow(row,card);
          if(row.id===targetId){card.open=true;card.scrollIntoView?.({block:'start'});}
          if(row.own_submission!==true&&typeof row.submitter_name==='string'&&row.submitter_name.trim())message(card,tr('Pateikė: ')+row.submitter_name);
          if(row.route)message(card,tr('Maršrutas: ')+row.route);
          if(row.compensation)message(card,tr('Prašoma kompensacijos'));
          if(row.state==='declined'&&row.decline_note)message(card,tr('Atmetimo priežastis: ')+row.decline_note);
          if(!project.can_review||row.state!=='review'||!modernId(row.path))continue;
          const info=node('p','',{role:'status'});
          const download=button(tr('Atsisiųsti kvitą peržiūrai'),async()=>{
            if(!current()||download.disabled)return;
            download.disabled=true;
            try{
              const {data,error}=await client.auth.getSession();
              if(!current())return;
              if(error||data?.session?.user?.id!==user()?.id||!data?.session?.access_token)throw Error();
              // The inbox policy allows the authenticated exact-object route.
              const response=await fetch(apiUrl+'/storage/v1/object/authenticated/gi-real-receipts/'+row.path,{
                headers:{apikey:publishableKey,Authorization:'Bearer '+data.session.access_token},
                cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});
              if(!response.ok)throw Error();
              const original=await response.blob();
              if(!current())return;
              const url=URL.createObjectURL(original);
              const link=node('a',null,{href:url,download:'kvito-originalas',hidden:true});card.append(link);link.click();link.remove();
              setTimeout(()=>URL.revokeObjectURL(url),1000);
            }catch{if(current())info.textContent=tr('Nepavyko gauti kvito.');}
            finally{if(current())download.disabled=false;}
          });
          card.append(download,info);
          const reasons={
            unreadable:tr('Ankstesnis nuskaitymas nepavyko. Tikslesnė priežastis neišsaugota.'),
            scan_service:tr('Nuskaitymo paslauga neatsakė arba grąžino klaidą.'),
            scan_response:tr('Paslauga negrąžino tinkamo nuskaitymo rezultato.'),
            scan_size:tr('Failas viršija automatinio nuskaitymo dydžio ribą.'),
            missing_date:tr('Kvito data nenuskaityta.'),missing_amount:tr('Kvito suma nenuskaityta.'),
            missing_litres:tr('Kuro kiekis litrais nenuskaitytas.'),scan_uncertain:tr('Nuskaityti duomenys nepatikimi.'),
            validation_failed:tr('Nuskaityti duomenys neatitiko apskaitos taisyklių.'),
            classification:tr('Nepatvirtinta kvito rūšis.'),scan_limit:tr('Automatinio nuskaitymo limitas pasiektas. Kvitas išsaugotas.'),
            not_scanned:tr('Kvitas pateiktas be automatinio nuskaitymo.'),configuration:tr('Reikia patikrinti apdorojimo konfigūraciją.'),
            interrupted:tr('Automatinis apdorojimas nutrūko.')
          };
          if(Object.hasOwn(reasons,row.reason))message(card,reasons[row.reason]);
          if(row.can_confirm!==true)continue;
          let decisionPending=false;
          const rejection=node('details'),rejectForm=node('form'),rejectTitle=node('summary',tr('Atmesti kvitą'));
          const rejectNote=node('textarea',null,{required:true,maxLength:500,rows:2});
          const rejectLabel=node('label',tr('Atmetimo priežastis'),{className:'field'});rejectLabel.append(rejectNote);
          const reject=node('button',tr('Atmesti kvitą'),{type:'submit'}),rejectStatus=node('p','',{role:'status'});
          const cancelRejection=button(tr('Atšaukti'),()=>{
            if(reject.disabled)return;
            if(rejectArgs){refresh();return;}
            rejectNote.value='';rejectStatus.textContent='';delete rejectForm.dataset.expenseReviewDraft;
            rejection.open=false;rejectTitle.focus();
          });
          rejectForm.append(rejectLabel,reject,cancelRejection,rejectStatus);rejection.append(rejectTitle,rejectForm);card.append(rejection);
          rejectNote.addEventListener('input',()=>{rejectForm.dataset.expenseReviewDraft='';});
          let rejectArgs=null;
          rejectForm.addEventListener('submit',async event=>{
            event.preventDefault();if(!current()||reject.disabled||decisionPending)return;
            const note=rejectNote.value.trim();
            if(!rejectArgs&&(!note||[...note].length>500)){rejectStatus.textContent=tr('Trumpai parašykite atmetimo priežastį.');return;}
            rejectArgs??={p_project:project.project_id,p_id:row.id,p_note:note};
            decisionPending=true;reject.disabled=true;rejectNote.disabled=true;cancelRejection.disabled=true;
            rejectStatus.textContent=tr('Atmetama…');
            try{
              if(await rpc('gi_receipt_inbox_decline',rejectArgs)!==true)throw Error('unconfirmed');
              if(current()){expensesChanged();refresh();}
            }catch{
              if(current()){
                rejectStatus.textContent=tr('Atmetimo nepavyko patvirtinti. Pakartokite arba atnaujinkite sąrašą.');
                reject.textContent=tr('Pakartoti atmetimą');
              }
            }finally{decisionPending=false;if(current()){reject.disabled=false;cancelRejection.disabled=false;}}
          });
          if(row.reason==='file_mismatch'){
            message(card,tr('Originalo vientisumas nepatvirtintas; neregistruokite kaip išlaidos.'));continue;
          }
          if(row.verified!==true){
            const again=button(tr('Pakartoti originalo patikrą'),async()=>{
              if(!current()||again.disabled)return;
              again.disabled=true;
              try{
                if(await rpc('gi_receipt_inbox_verify_again',{p_project:project.project_id,p_id:row.id})!==true)throw Error();
                if(current()){expensesChanged();refresh();}
              }catch{if(current())info.textContent=tr('Originalo pakartotinė patikra nepradėta.');}
              finally{if(current())again.disabled=false;}
            });
            card.append(again);continue;
          }
          const form=node('form',null,{noValidate:true});
          const field=(text,input)=>{const label=node('label',text,{className:'field'});label.append(input);form.append(label);return input;};
          const date=field(tr('Data iš kvito'),node('input',null,{type:'date'}));
          const amount=field(tr('Suma iš kvito (EUR)'),node('input',null,{inputMode:'decimal'}));
          const litres=row.route?field(tr('Litrai iš kvito'),node('input',null,{inputMode:'decimal',placeholder:tr('Neprivaloma')})):null;
          if(row.suggestion&&!['scan_uncertain','classification','validation_failed','scan_response'].includes(row.reason)){
            message(card,tr('Sutikrinkite pasiūlytus duomenis su kvito originalu ir papildykite trūkstamus laukus.'));
            if(row.suggestion.date)date.value=row.suggestion.date;
            if(Number.isInteger(row.suggestion.cents))amount.value=(row.suggestion.cents/100).toFixed(2).replace('.',',');
            if(litres&&Number.isFinite(row.suggestion.litres))litres.value=String(row.suggestion.litres).replace('.',',');
          }
          const submit=node('button',row.approved===true?tr('Išsaugoti kvito duomenis'):tr('Patvirtinti kvito duomenis'),{type:'submit'});
          const initial=[date.value,amount.value,litres?.value];
          const cancel=button(tr('Atšaukti'),()=>{
            if(submit.disabled)return;
            date.value=initial[0];amount.value=initial[1];if(litres)litres.value=initial[2];
            delete form.dataset.expenseReviewDraft;
            info.textContent='';card.open=false;card.querySelector('summary')?.focus();
          });
          form.append(submit,cancel);card.append(form);
          for(const event of ['change','input'])form.addEventListener(event,()=>{form.dataset.expenseReviewDraft='';});
          form.addEventListener('submit',async e=>{
            e.preventDefault();if(!current()||submit.disabled||decisionPending)return;
            const m=amount.value.trim().match(/^(\d{1,6})(?:[.,](\d{1,2}))?$/);
            const cents=m?Number(m[1])*100+Number((m[2]||'').padEnd(2,'0')):0;
            const l=litres?.value.trim()?( /^\d{1,4}(?:[.,]\d{1,3})?$/.test(litres.value.trim())?Number(litres.value.replace(',','.')):0):null;
            if(!date.value||cents<1||cents>10000000||(l!==null&&!(l>0))){
              info.textContent=tr('Sutikrinkite datą ir sumą. Litrus įrašykite tik jei jie nurodyti kvite.');return;
            }
            decisionPending=true;submit.disabled=true;
            try{
              const response=await client.functions.invoke('receipt-workspace-inbox',{method:'POST',body:{inboxReview:{
                p_project:project.project_id,p_id:row.id,p_date:date.value,p_cents:cents,p_litres:l}}});
              if(response.error)throw Error();
              const result=response.data?.status;
              if(!current())return;
              if(result==='posted'){expensesChanged();refresh();return;}
              info.textContent=result==='configuration'?tr('Trūksta patvirtinto apskaitos arba automobilio susiejimo.')
                :result==='duplicate'?tr('Šis kvitas jau yra apskaitoje.'):tr('Įrašyti nepavyko. Sutikrinkite originalą.');
            }catch{if(current())info.textContent=tr('Nepavyko patvirtinti. Patikrinkite peržiūros teises ir kvito būseną.');}
            finally{decisionPending=false;if(current())submit.disabled=false;}
          });
        }
        if(current())onDone({limited:rows.length>=50});
      }catch{if(current())onDone({error:true});}
    }
    function render(projects){
      const details=node('div',null,{className:'card expense-intake'}),form=node('form',null,{autocomplete:'off',noValidate:true});
      details.dataset.receiptIntake='';
      const field=(title,input)=>{const label=node('label',title,{className:'field'});label.append(input);form.append(label);return input};
      const picker=field(tr('Čekio nuotrauka arba PDF'),node('input',null,{type:'file',accept:'image/jpeg,image/png,application/pdf',required:true}));
      picker.parentElement.className='field expense-receipt-picker';
      const project=field(tr('Projektas'),node('select',null,{required:true}));
      project.setAttribute('aria-label',tr('Projektas'));
      project.append(node('option',tr('Pasirinkite projektą'),{value:''}));
      for(const p of projects)project.append(node('option',p.label,{value:p.project_id}));
      if(projects.length===1){project.value=projects[0].project_id;project.options[1].defaultSelected=true;}
      const purpose=field('',node('textarea',null,{required:true,maxLength:500,rows:2}));
      const purposeTitle=node('span',tr('Išlaidų paskirtis'));
      purpose.parentElement.prepend(purposeTitle);
      purpose.setAttribute('aria-label',tr('Išlaidų paskirtis'));
      purpose.placeholder=tr('Pvz., laidas įrangai');
      const compensate=field(tr('Prašau kompensacijos'),node('input',null,{type:'checkbox'}));
      const title=tr('Pateikti išlaidas'),submit=node('button',title,{type:'submit',className:'primary'}),status=node('p','',{role:'status'});
      const reviewHint=node('p',tr('Pateikdami patvirtinate kvito duomenis.'),{className:'small'});
      form.append(reviewHint,submit,status);details.append(node('h3',tr('Pateikti kvitą')),form);box.append(details);
      form.addEventListener('input',()=>{details.dataset.activeDraft='';});
      form.addEventListener('change',()=>{details.dataset.activeDraft='';});
      const delivery=node('fieldset',null,{hidden:true}),travel=node('fieldset',null,{hidden:true,disabled:true});
      delivery.append(node('legend',tr('Išlaidų rūšis')));
      travel.append(node('legend',tr('Kelionė')));
      form.insertBefore(delivery,purpose.parentElement);
      const receiptData=node('details',null,{className:'expense-receipt-data',open:true});
      const dataSummary=node('summary',tr('Kvito duomenys'));
      receiptData.append(dataSummary);
      form.insertBefore(receiptData,compensate.parentElement);
      const routingStatus=node('p','',{className:'small',hidden:true});
      form.insertBefore(routingStatus,reviewHint);
      const deliveryField=(parent,title,input)=>{
        const label=node('label',title,{className:'field'});
        if(input.tagName==='SELECT')input.setAttribute('aria-label',title);
        label.append(input);parent.append(label);return input;
      };
      const kind=deliveryField(delivery,tr('Kvito kategorija'),node('select'));
      kind.append(node('option',tr('Ne kuro išlaidos'),{value:'non_fuel'}),node('option',tr('Kuro išlaidos'),{value:'fuel'}));
      delivery.append(travel);
      const route=deliveryField(travel,tr('Maršrutas'),node('input',null,{maxLength:500,placeholder:tr('Pvz., Vilnius – Ukmergė – Vilnius')}));
      const travelData=node('div');
      travel.append(travelData);
      const day=deliveryField(travelData,tr('Kelionės data'),node('input',null,{type:'date'}));
      const origin=deliveryField(travelData,tr('Išvykimo vieta'),node('input',null,{maxLength:160}));
      const destination=deliveryField(travelData,tr('Atvykimo vieta'),node('input',null,{maxLength:160}));
      const distance=deliveryField(travelData,tr('Atstumas (km)'),node('input',null,{inputMode:'decimal'}));
      const extra=node('details');
      extra.append(node('summary',tr('Papildomi kelionės duomenys')),origin.parentElement,destination.parentElement,distance.parentElement);
      message(extra,tr('Abi vietos pakeičia trumpą maršrutą. Kilometrai neprivalomi.'));
      travelData.append(extra);
      const receiptDay=deliveryField(receiptData,tr('Kvito data'),node('input',null,{type:'date'}));
      const amount=deliveryField(receiptData,tr('Suma (EUR)'),node('input',null,{inputMode:'decimal',required:true}));
      const litres=deliveryField(receiptData,tr('Kuro kiekis (l)'),node('input',null,{inputMode:'decimal'}));
      const vehicle=deliveryField(travelData,tr('Transporto priemonė'),node('select'));
      const vehicleStatus=node('p','',{role:'status'});
      travelData.append(vehicleStatus);
      const scanPrivacy=node('p',tr('Pasirinktas čekis perduodamas „OpenAI“ tik jums sutikus. Įprastai duomenys gali būti saugomi iki 30 dienų piktnaudžiavimo prevencijai; taikomos tiekėjo išimtys. '),{className:'small'});
      scanPrivacy.append(node('a',tr('„OpenAI“ duomenų tvarkymo sąlygos'),{
        href:'https://developers.openai.com/api/docs/guides/your-data',target:'_blank',rel:'noopener noreferrer'
      }));
      const scanBox=node('fieldset',null,{className:'receipt-scan-controls',hidden:true});
      scanBox.append(node('legend',tr('Nuskaitymas (pasirinktinai)')));
      form.insertBefore(scanBox,delivery);
      const scanInfo=node('details');scanInfo.append(node('summary',tr('Apie čekio nuskaitymą')),scanPrivacy);
      const scanResult=node('p','',{role:'status'});
      let scanRevision=0,consented=false,scanPending=false,scanApplied=false,autoPurpose='',autoKind='';
      const autoValues=new Map();
      const setSuggestion=(input,value)=>{
        if(value!=null&&!input.value){
          input.value=String(value);if(input.value)autoValues.set(input,input.value);
        }
      };
      const resetScan=()=>{
        scanRevision++;consented=false;scanPending=false;scanApplied=false;scanResult.textContent='';scan.disabled=false;
        for(const [input,value] of autoValues)if(input.value===value)input.value='';
        autoValues.clear();
        if(autoPurpose&&purpose.value===autoPurpose)purpose.value='';
        autoPurpose='';
        if(autoKind&&kind.value===autoKind){kind.value='non_fuel';syncVehicles();}
        autoKind='';
        suggestReceiptDay();receiptData.open=true;syncCategory();
        if(routed&&!busy)submit.disabled=false;
      };
      async function runScan(attempt){
        const file=picker.files[0],target=project.value,revision=scanRevision;
        if(!active()||!routed?.has(target)||!consented||!file||!file.size||file.size>5*1024*1024){
          scanResult.textContent=tr('Pasirinkite iki 5 MiB čekį arba įveskite duomenis ranka.');return;
        }
        const current=()=>active()&&scanRevision===revision&&consented&&project.value===target&&picker.files[0]===file;
        scan.disabled=true;scanPending=true;submit.disabled=true;scanResult.textContent=tr('Nuskaitoma…');
        try{
          const {data:auth,error:authError}=await client.auth.getSession();
          if(!current())return;
          if(authError||auth?.session?.user?.id!==uid||!auth.session.access_token)throw Error();
          const response=await client.functions.invoke('receipt-scan',{body:file,headers:{
            Authorization:'Bearer '+auth.session.access_token,'Content-Type':file.type,'x-receipt-project':target,'x-receipt-attempt':String(attempt)
          }});
          if(!current())return;
          const values=response.data?.suggestions;
          if(response.error||!values){
            const code=response.error?.context?.status;
            if(attempt===0&&[409,422,503].includes(code)){
              scanResult.textContent=tr('Nuskaitymo pasiūlymų negauta. Galite įvesti duomenis ranka arba panaudoti vieną papildomą piloto bandymą. ');
              const retryScan=button(tr('Pakartoti nuskaitymą vieną kartą'),()=>{
                if(current()&&!scan.disabled){retryScan.remove();void runScan(1);}
              });
              scanResult.append(retryScan);return;
            }
            throw Error();
          }
          if(values.receipt_on)setSuggestion(receiptDay,values.receipt_on);
          if(values.currency==='EUR'&&Number.isSafeInteger(values.amount_eur_cents)&&values.amount_eur_cents>0)
            setSuggestion(amount,(values.amount_eur_cents/100).toFixed(2));
          if(['fuel','non_fuel'].includes(values.category)&&!kindTouched&&kind.value!==values.category){
            kind.value=values.category;autoKind=kind.value;syncVehicles();
          }
          if(kind.value==='fuel'&&values.category==='fuel'&&Number.isFinite(values.fuel_litres)&&values.fuel_litres>0)
            setSuggestion(litres,values.fuel_litres);
          if(kind.value==='non_fuel'&&values.category==='non_fuel'&&!purpose.value.trim()
             &&typeof values.item_summary==='string'&&values.item_summary.trim()&&[...values.item_summary].length<=160
             &&!/[\x00-\x1f\x7f-\x9f]/.test(values.item_summary)){
            purpose.value=autoPurpose=values.item_summary.trim();
          }
          suggestReceiptDay();
          scanApplied=true;updateReceiptSummary();
          const complete=!!(receiptDay.value&&amount.value&&(kind.value!=='fuel'||litres.value));
          receiptData.open=!complete;
          scanResult.textContent=(complete?tr('Duomenys įrašyti. Patikrinkite prieš pateikdami.'):tr('Papildykite trūkstamus kvito duomenis.'))
            +(response.data.manual_fallback?tr(' Dalis duomenų nenustatyta.'):'');
        }catch{if(current())scanResult.textContent=tr('Čekio nuskaityti nepavyko. Duomenis galite įvesti ranka.');}
        finally{if(scanRevision===revision){scanPending=false;submit.disabled=!routed;scan.disabled=scanApplied;}}
      }
      const scan=button(tr('Sutinku siųsti „OpenAI“ ir nuskaityti'),()=>{
        if(!scan.disabled){consented=true;void runScan(0);}
      });
      scanBox.append(scan,scanResult,scanInfo);
      picker.addEventListener('change',resetScan);
      project.addEventListener('change',resetScan);
      form.addEventListener('reset',()=>{kindTouched=false;resetScan();delete details.dataset.activeDraft;});
      let routed=null,vehicleLoad=0,kindTouched=false;
      const vehicleIds=new Set();
      function updateReceiptSummary(){
        const parts=[amount.value&&amount.value+' €',!receiptDay.parentElement.hidden&&receiptDay.value,
          kind.value==='fuel'&&litres.value&&litres.value+' l'].filter(Boolean);
        dataSummary.textContent=parts.length?tr('Kvito duomenys · ')+parts.join(' · '):tr('Kvito duomenys');
      }
      const syncCategory=()=>{
        const isRouted=routed?.has(project.value)===true,fuel=isRouted&&kind.value==='fuel';
        delivery.hidden=!isRouted;
        scanBox.hidden=!isRouted||!picker.files[0]||picker.files[0].size>5*1024*1024;
        travel.disabled=travel.hidden=!fuel;
        travelData.hidden=!fuel;
        litres.disabled=litres.parentElement.hidden=!fuel;
        receiptDay.disabled=receiptDay.parentElement.hidden=!isRouted;
        purposeTitle.textContent=fuel?tr('Kelionės tikslas'):tr('Išlaidų paskirtis');
        purpose.setAttribute('aria-label',purposeTitle.textContent);
        reviewHint.textContent=fuel?tr('Pateikdami patvirtinate kvito ir kelionės duomenis.'):tr('Pateikdami patvirtinate kvito duomenis.');
        purpose.placeholder=fuel?tr('Pvz., susitikimas su miško savininku'):tr('Pvz., laidas įrangai');
        routingStatus.hidden=!project.value||!routed||isRouted;
        routingStatus.textContent=routingStatus.hidden?'':tr('Šiam projektui automatinis perdavimas į buhalterijos aplanką nenustatytas.');
        updateReceiptSummary();
      };
      async function loadVehicles(){
        const seq=++vehicleLoad,target=project.value;
        vehicleIds.clear();vehicle.disabled=true;vehicleStatus.textContent='';
        vehicle.replaceChildren(node('option',tr('Pasirinkite transporto priemonę'),{value:''}));
        if(travel.hidden)return;
        const current=()=>active()&&seq===vehicleLoad&&project.value===target&&!travel.hidden;
        vehicleStatus.textContent=tr('Įkeliamos transporto priemonės…');
        try{
          const rows=await rpc('gi_real_workspace_receipt_vehicles',{p_project:target});
          if(!current())return;
          if(!Array.isArray(rows))throw Error('Invalid vehicle list');
          for(const row of rows){
            if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row?.vehicle_id)
              ||typeof row.label!=='string'||!row.label.trim()||vehicleIds.has(row.vehicle_id))continue;
            vehicleIds.add(row.vehicle_id);vehicle.append(node('option',row.label,{value:row.vehicle_id}));
          }
          vehicle.disabled=!vehicleIds.size;
          if(vehicleIds.size===1)vehicle.value=vehicleIds.values().next().value;
          vehicleStatus.textContent=vehicleIds.size?'':tr('Šiam projektui neturite aktyvios transporto priemonės. Paprašykite administratoriaus patikrinti automobilio ir kelionės lapo susiejimus.');
        }catch{if(current())vehicleStatus.textContent=tr('Nepavyko įkelti transporto priemonių. Pasirinkite kvito kategoriją iš naujo.');}
      }
      const journey=deliveryField(extra,tr('Patvirtinta kelionė'),node('select'));
      const journeyStatus=node('p','',{role:'status'}),journeys=new Map();
      const moreJourneys=button(tr('Rodyti daugiau kelionių'),()=>void loadJourneys(vehicleLoad,project.value));
      journey.parentElement.after(moreJourneys,journeyStatus);
      let linked=null,journeyCursor=null;
      function syncRouteFields(){
        const detailed=!!(origin.value.trim()||destination.value.trim()||distance.value.trim());
        route.disabled=detailed;route.required=!detailed;
      }
      function applyJourney(saved){
        if(saved||linked){
          const t=saved?.travel;
          purpose.value=saved?.purpose??'';
          route.value=t?.route??'';
          day.value=t?.travel_on??'';origin.value=t?.origin??'';destination.value=t?.destination??'';
          distance.value=Number.isInteger(t?.distance_m)?String(t.distance_m/1000):'';
          extra.open=!!saved;
          vehicle.value=saved?.vehicle_id??(vehicleIds.size===1?vehicleIds.values().next().value:'');
        }
        linked=saved;
        for(const input of [purpose,route,day,origin,destination,distance])input.readOnly=!!saved;
        syncRouteFields();
        vehicle.disabled=!!saved||!vehicleIds.size;
      }
      journey.addEventListener('change',()=>applyJourney(journeys.get(journey.value)??null));
      async function loadJourneys(seq,target){
        const current=()=>active()&&seq===vehicleLoad&&project.value===target&&!travel.hidden;
        if(!current()||!vehicleIds.size||moreJourneys.disabled)return;
        moreJourneys.disabled=true;journeyStatus.textContent=tr('Įkeliamos patvirtintos kelionės…');
        try{
          const page=await rpc('gi_real_workspace_receipt_journeys',{p_project:target,
            p_before_day:journeyCursor?.travel.travel_on??null,p_before_id:journeyCursor?.journey_id??null});
          if(!current())return;
          if(!Array.isArray(page))throw Error('Invalid journey list');
          for(const row of page){
            if(!vehicleIds.has(row.vehicle_id)||journeys.has(row.journey_id))continue;
            const t=row.travel;
            journeys.set(row.journey_id,row);
            const vehicleLabel=Array.from(vehicle.options).find(option=>option.value===row.vehicle_id)?.textContent;
            const summary=t.route||`${t.origin} → ${t.destination} · ${row.purpose}`;
            journey.append(node('option',`${t.travel_on} · ${summary} · ${vehicleLabel}`,
              {value:row.journey_id}));
          }
          journeyCursor=page.at(-1)??journeyCursor;
          moreJourneys.hidden=page.length<25;
          journeyStatus.textContent=journeys.size?'':tr('Šiam projektui nėra patvirtintų kelionių.');
        }catch{
          if(current()){
            journeyStatus.textContent=tr('Nepavyko įkelti kelionių. Bandykite dar kartą.');
            moreJourneys.hidden=false;
          }
        }finally{if(current())moreJourneys.disabled=false;}
      }
      const syncVehicles=()=>{
        applyJourney(null);syncCategory();journeys.clear();journeyCursor=null;
        journey.replaceChildren(node('option',tr('Nauja kelionė'),{value:''}));
        moreJourneys.hidden=true;moreJourneys.disabled=false;journeyStatus.textContent='';
        const target=project.value,pending=loadVehicles(),seq=vehicleLoad;
        void pending.then(()=>loadJourneys(seq,target));
      };
      project.addEventListener('change',()=>{
        // A hand-entered trip belongs to the project in which it was entered.
        for(const input of [route,day,origin,destination,distance])input.value='';
        if(kind.value==='fuel')purpose.value='';
        suggestedDay='';extra.open=false;syncVehicles();submit.disabled=!routed;
      });
      let suggestedDay='';
      function suggestReceiptDay(){
        if(linked||kind.value!=='fuel')return;
        if(!day.value||day.value===suggestedDay){
          suggestedDay=receiptDay.value;
          day.value=suggestedDay;
        }
      }
      day.title=tr('Jei kelionės data skyrėsi nuo kvito datos, pataisykite ją.');
      kind.addEventListener('change',()=>{
        kindTouched=true;autoKind='';
        if(autoPurpose&&purpose.value===autoPurpose)purpose.value='';
        autoPurpose='';syncVehicles();suggestReceiptDay();
      });
      day.addEventListener('input',()=>{suggestedDay='';});
      for(const input of [receiptDay,amount,litres])input.addEventListener('input',()=>{
        autoValues.delete(input);suggestReceiptDay();updateReceiptSummary();
      });
      purpose.addEventListener('input',()=>{autoPurpose='';});
      for(const input of [origin,destination,distance])input.addEventListener('input',syncRouteFields);
      form.addEventListener('reset',()=>queueMicrotask(syncVehicles));
      submit.disabled=true;
      const retryRoute=button(tr('Bandyti dar kartą'),()=>void loadReceiptProjects());retryRoute.hidden=true;form.append(retryRoute);
      async function loadReceiptProjects(){
        if(!active()||retryRoute.disabled)return;
        retryRoute.disabled=true;submit.disabled=true;
        try{
          const ids=await rpc('gi_real_workspace_receipt_projects');
          if(!active())return;
          if(!Array.isArray(ids))throw Error('Invalid receipt project list');
          routed=new Set(ids);syncVehicles();submit.disabled=false;retryRoute.hidden=true;status.textContent='';
        }catch{if(active()){status.textContent=tr('Nepavyko patikrinti čekio perdavimo. Pabandykite dar kartą.');retryRoute.hidden=false;}}
        finally{retryRoute.disabled=false;}
      }
      void loadReceiptProjects();
      const inputs=[project,amount,purpose,picker,compensate,delivery,scanBox,receiptDay,litres];
      let busy=false,retry=null;
      form.addEventListener('submit',async e=>{
        e.preventDefault();if(!active()||busy||scanPending||!routed)return;
        const match=amount.value.trim().match(/^(\d{1,6})(?:[.,](\d{1,2}))?$/);
        const cents=match?Number(match[1])*100+Number((match[2]||'').padEnd(2,'0')):0;
        const description=purpose.value.trim(),file=picker.files[0];
        if(!retry&&!file){status.textContent=tr('Įkelkite čekio nuotrauką arba PDF.');return}
        if(!retry&&(cents<1||cents>10000000)){receiptData.open=true;status.textContent=tr('Įveskite nuo 0,01 iki 100 000,00 EUR, ne daugiau kaip du skaitmenis po kablelio.');return}
        if(!retry&&!projects.some(p=>p.project_id===project.value)){status.textContent=tr('Pasirinkite projektą.');return}
        if(!retry&&(!description||[...description].length>500)){status.textContent=kind.value==='fuel'?tr('Trumpai įrašykite kelionės tikslą.'):tr('Trumpai įrašykite, kas pirkta.');return}
        const fields={p_project:project.value,p_amount_eur_cents:cents,p_purpose:description,p_request_compensation:compensate.checked};
        let workspace=null;
        if(!retry&&routed.has(fields.p_project)){
          const isoDay=/^(?!0000)\d{4}-\d{2}-\d{2}$/;
          if(!isoDay.test(receiptDay.value)){
            receiptData.open=true;status.textContent=tr('Įveskite kvito datą.');return;
          }
          const intake={receipt_confirmed:true,receipt_on:receiptDay.value};
          if(kind.value==='fuel'){
            const rawLitres=litres.value.trim();
            const fuelLitres=/^\d{1,4}(?:[.,]\d{1,3})?$/.test(rawLitres)?Number(rawLitres.replace(',','.')):0;
            if(fuelLitres<=0||!vehicleIds.has(vehicle.value)){
              receiptData.open=true;status.textContent=tr('Įveskite teigiamą kuro kiekį (iki trijų skaitmenų po kablelio) ir patikrinkite transporto priemonę.');return;
            }
            const km=distance.value.trim().match(/^(\d{1,4})(?:[.,](\d{1,3}))?$/);
            const meters=km?Number(km[1])*1000+Number((km[2]||'').padEnd(3,'0')):0;
            const start=origin.value.trim(),end=destination.value.trim();
            const detailed=!!(start||end||distance.value.trim());
            const routeText=route.value.trim();
            if(!isoDay.test(day.value)||(detailed&&(!start||!end))
              ||(!detailed&&(!routeText||[...routeText].length>500||/[\x00-\x1f\x7f-\x9f]/.test(routeText)))
              ||(distance.value.trim()&&meters<=0)||[start,end].some(place=>[...place].length>160||/[\x00-\x1f\x7f-\x9f]/.test(place))){
              status.textContent=tr('Patikrinkite kelionės datą ir maršrutą. Jei pildote abi vietas atskirai, atstumas neprivalomas.');return;
            }
            Object.assign(intake,{fuel_litres:fuelLitres,vehicle_id:vehicle.value,
              confirmed:true,travel_on:day.value});
            if(detailed){
              intake.origin=start;intake.destination=end;
              if(meters>0)intake.distance_m=meters;
            }else{
              intake.route=routeText;
            }
            if(linked)intake.journey_id=linked.journey_id;
          }
          workspace={p_expected_user:uid,p_kind:kind.value,p_travel:intake};
        }
        busy=true;submit.disabled=true;for(const input of inputs)input.disabled=true;
        status.textContent=tr('Pateikiama…');
        try{
          let request=retry;
          if(!request){
            let receipt;
            try{receipt=await expenseReceipt(file)}
            catch(error){if(active())status.textContent=error instanceof DOMException||/load failed|failed to fetch|networkerror/i.test(error?.message||'')?tr('Nepavyko nuskaityti čekio. Pasirinkite failą iš naujo arba patikrinkite ryšį.'):error?.message||tr('Nepavyko paruošti čekio.');return}
            request={args:{...fields,p_id:uuid()},receipt,workspace};
          }
          if(!active())return;
          const allowed=await expenseGate();if(!active())return;
          if(!allowed){status.textContent=tr('Darbo vieta šiuo metu neaktyvi. Užklausa nesiųsta.');return}
          retry=request;
          const {args,receipt}=request;
          const id=receipt.file?await storeExpenseReceipt(request,active)
            :await rpc(request.workspace?'gi_real_submit_workspace_receipt':'gi_real_submit_expense_receipt',
              {...args,...receipt.metadata,...request.workspace});
          if(!active())return;
          if(id!==args.p_id)throw Error('unconfirmed');
          if(!active())return;
          retry=null;form.reset();expensesChanged();
          const submitted=tr('Išlaidos pateiktos serveryje. Pateikimo ID: ')+args.p_id
            +(request.workspace?'':tr(' Automatinis perdavimas šiam projektui nenustatytas.'));
          status.textContent=submitted;
          if(request.workspace)void (async()=>{
            // Intake is committed. A failed or interrupted trigger is handled by server recovery.
            try{
              const {data,error}=await client.auth.getSession();
              if(!active())return;
              const session=data?.session;
              if(error||session?.user?.id!==uid||!session.access_token)throw Error('session unavailable');
              const outcome=await client.functions.invoke('receipt-workspace',{
                method:'POST',headers:{Authorization:'Bearer '+session.access_token},
                body:{projectId:args.p_project,receiptId:id}
              });
              const messages={drive_stored:tr('Originalas išsaugotas Drive.'),sheets_recorded:tr('Įrašyta Sheets.'),
                retry:tr('Laukiama pakartotinio pristatymo bandymo.'),
                operator_attention:tr('Pristatymui reikia administratoriaus pagalbos. Nepateikite kvito iš naujo.'),
                not_claimed:tr('Pristatymo būseną tikrinkite išlaidų sąraše.')};
              const result=outcome.data?.status;
              if(outcome.error||!Object.hasOwn(messages,result))throw Error('delivery unconfirmed');
              if(active()&&status.textContent===submitted)status.textContent=submitted+' '+messages[result];
            }catch{
              if(active()&&status.textContent===submitted)
                status.textContent=submitted+tr(' Pristatymas nepatvirtintas. Būseną tikrinkite išlaidų sąraše.');
            }
          })();
        }catch{if(active())status.textContent=tr('Nepavyko patvirtinti pateikimo. Spauskite „Pakartoti tą patį pateikimą“ – išsaugosime tą pačią užklausą, kad nesukurtume dublikato.')}
        finally{
          busy=false;
          if(active()){
            submit.disabled=false;submit.textContent=retry?tr('Pakartoti tą patį pateikimą'):title;
            for(const input of inputs)input.disabled=!!retry;
            if(!retry)syncCategory();
          }
        }
      });
    }
    void load();
  }
  async function open(){
    closeMap();const stamp=++epoch,uid=user()?.id;selected=null;cursor=null;enabled=false;root.replaceChildren();
    const cases=await gate(), expenses=cases||await expenseGate();
    if(!expenses||stamp!==epoch||user()?.id!==uid){if(stamp===epoch&&user()?.id===uid){message(root,tr('Šiuo metu išlaidų ar atvejų modulis nepasiekiamas.'));root.append(button(tr('Bandyti dar kartą'),()=>{if(stamp===epoch&&user()?.id===uid)void open();}));}return}
    enabled=true;
    if(!cases){
      expenseSection(stamp,uid);return;
    }
    const box=section(tr('Atvejai ir įvykiai'));root.append(box);
    box.append(button(tr('Atnaujinti'),()=>{if(live(stamp,uid))void open();}));
    if(!isStaff())void personalWork(stamp,uid);
    expenseSection(stamp,uid);
    if(isStaff())mutationForm(box,tr('Sukurti atvejį'),[
      {key:'ref',label:tr('Registro ID'),min:5,max:120},{key:'title',label:tr('Atvejo pavadinimas'),min:5,max:180},
      {key:'summary',label:tr('Atvejo aprašymas'),min:5,max:6000,multiline:true},
      {key:'sensitivity',label:tr('Jautrumas'),options:[['restricted',tr('Konfidencialus')],['internal',tr('Vidinis')]]}],
      'gi_real_create_case',v=>({p_ref:v.ref,p_title:v.title,p_summary:v.summary,p_sensitivity:v.sensitivity}),
      id=>detail({scope_kind:'case',id}),stamp,uid);
    const form=node('form'),search=node('input',null,{type:'search',placeholder:tr('Pavadinimas arba ID'),value:query,ariaLabel:tr('Ieškoti atvejų')});form.append(search,node('button',tr('Ieškoti'),{type:'submit'}));box.append(form);
    const results=node('div'),more=button(tr('Rodyti daugiau'),()=>load(false)),status=node('p','',{role:'status'});more.hidden=true;box.append(results,more,status);let loading=false,request=0;
    async function load(reset){
      if(!live(stamp,uid)||(!reset&&loading))return;
      const id=++request,current=()=>id===request&&live(stamp,uid);
      loading=true;more.disabled=true;status.textContent='';
      if(reset){query=search.value.trim();cursor=null;more.hidden=true;results.replaceChildren()}
      try{
        const data=await rpc('gi_real_scope_list',{p_after:cursor,p_search:query,p_limit:30});if(!current())return;
        for(const item of data)results.append(button((item.scope_kind==='case'?tr('Atvejis: '):tr('Įvykis: '))+item.label,()=>detail(item)));
        if(!data.length&&reset)status.textContent=tr('Nėra prieinamų atvejų.');
        cursor=data.at(-1)?.cursor_key||cursor;more.hidden=data.length<30;
      }catch{if(current())status.textContent=tr('Nepavyko gauti atvejų sąrašo. Bandykite dar kartą.')}
      finally{if(current()){loading=false;more.disabled=false}}
    }
    form.addEventListener('submit',e=>{e.preventDefault();load(true)});
    await load(true);
  }
  const hasDraft=()=>!!root.querySelector('[data-receipt-intake][data-active-draft],.expense-review[open] [data-expense-review-draft]');
  return {clear,gate:available,open,navigationLabel:()=>navLabel,hasDraft,refresh:()=>hasDraft()?Promise.resolve():selected?detail(selected):open()};
};

