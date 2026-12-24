'use strict';
// GPS button explicitly selects the location; saving still requires submitting the incident.
// Map tiles are requested only on explicit map opening; never automatically on GPS acquisition.
window.giIncidentLocation=function(){
  const tr=(text,params={})=>(globalThis.giI18n||globalThis.window?.giI18n)?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
  const locale=()=>(globalThis.giI18n||globalThis.window?.giI18n)?.locale()||'lt-LT';
  const el=id=>document.getElementById(id), map=el('incidentMap'), tiles=el('mapTiles'), pin=el('mapPin'),
    input=el('incidentCoords'), panel=el('incidentMapPanel'), gps=el('incidentGps'), gpsStatus=el('incidentGpsStatus'),
    status=el('incidentMapStatus'),gpsDot=el('mapGpsDot'),gpsCircle=el('mapGpsCircle'),scene=el('mapScene'),extraLayer=el('mapExtraPins'),pointList=el('incidentPointList');
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  const wrap=(n,m)=>((n%m)+m)%m;
  const maxLat=85.05112878;
  const world=z=>256*2**z;
  function project(lat,lon,z){
    const size=world(z),s=Math.sin(clamp(lat,-maxLat,maxLat)*Math.PI/180);
    return [(lon+180)/360*size,(0.5-Math.log((1+s)/(1-s))/(4*Math.PI))*size];
  }
  function unproject(x,y,z){
    const size=world(z);
    return [Math.atan(Math.sinh(Math.PI*(1-2*clamp(y,0,size)/size)))*180/Math.PI,wrap(x,size)/size*360-180];
  }
  let center=[55.2,24.0],zoom=8,selected=null,generation=0,drag=null;
  let viewer=null,workspace=null;const viewDialog=el('savedMapDialog'),viewHost=el('savedMapHost'),mapHome=panel.parentNode;
  let best=null,watch=null,timer=null,searching=false;
  // A walking position is display-only, separate from an explicitly captured incident point.
  const liveButton=el('mapMyLocation');
  let live=null,showSnapshot=true;
  function paintLocation(fix){
    if(!fix||viewer||panel.hidden){gpsDot.hidden=gpsCircle.hidden=true;return;}
    const [cx,cy]=project(...center,zoom),[px,py]=project(...fix.point,zoom),span=world(zoom);
    const dx=wrap(px-cx+span/2,span)-span/2,dy=py-cy;
    for(const node of [gpsDot,gpsCircle]){
      node.style.left=(map.clientWidth/2+dx)+'px';node.style.top=(map.clientHeight/2+dy)+'px';node.hidden=false;
    }
    const metresPerPixel=40075016.686*Math.cos(clamp(fix.point[0],-maxLat,maxLat)*Math.PI/180)/span;
    gpsCircle.style.width=gpsCircle.style.height=clamp(2*fix.accuracy/metresPerPixel,10,100000)+'px';
    return [dx,dy];
  }
  function stopLive(){
    const session=live;if(!session)return;
    live=null;
    if(session.id!==null)navigator.geolocation?.clearWatch(session.id);
    liveButton.setAttribute('aria-pressed','false');
    liveButton.title=tr('Rodyti mano vietą einant');
    paintLocation(null);
    if(status.textContent===session.message)status.textContent='';
  }
  function toggleLive(){
    if(live){stopLive();return;}
    if(panel.hidden||viewer||document.hidden)return;
    if(!navigator.geolocation){status.textContent=tr('Šiame įrenginyje vietos nustatyti nepavyksta.');return;}
    if(searching)stop();
    const session=live={id:null,fix:null,follow:true,centered:false,message:''};
    showSnapshot=false;paintLocation(null);liveButton.setAttribute('aria-pressed','true');liveButton.title=tr('Išjungti mano vietos rodymą');
    const say=msg=>{session.message=msg;status.textContent=msg;};
    say(tr('Ieškoma dabartinės vietos…'));
    const receive=({coords:{latitude,longitude,accuracy}})=>{
      if(live!==session||document.hidden||panel.hidden)return;
      if(![latitude,longitude,accuracy].every(Number.isFinite)||Math.abs(latitude)>90||Math.abs(longitude)>180||accuracy<0)return;
      session.fix={point:[latitude,longitude],accuracy};
      const [dx,dy]=paintLocation(session.fix);
      if(!drag&&!pinch&&session.follow&&(!session.centered||Math.abs(dx)>map.clientWidth*.38||Math.abs(dy)>map.clientHeight*.38)){
        center=[...session.fix.point];if(!session.centered)zoom=16;session.centered=true;render();
      }
      if(status.textContent===session.message)say(tr('Rodoma dabartinė vieta.'));
    };
    const fail=err=>{
      if(live!==session)return;
      if(err?.code===1){stopLive();status.textContent=tr('Vietos leidimas nesuteiktas. Patikrinkite naršyklės leidimus.');return;}
      session.fix=null;paintLocation(null);say(tr('GPS signalas nepasiekiamas. Laukiama naujos vietos…'));
    };
    try{
      const id=navigator.geolocation.watchPosition(receive,fail,{enableHighAccuracy:true,maximumAge:0,timeout:20000});
      if(live===session)session.id=id;else navigator.geolocation.clearWatch(id);
    }catch{stopLive();status.textContent=tr('Vietos nustatyti nepavyko. Patikrinkite leidimus.');}
  }
  window.addEventListener('pagehide',stopLive);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopLive();});
  const tileNodes=new Map();
  const orthoService='https://www.geoportal.lt/mapproxy/rest/services/nzt_ort10lt_recent_wm/MapServer';
  const orthoMeta='https://www.geoportal.lt/metadata-catalog/catalog/search/resource/details.page?uuid=%7B5E116F93-97ED-4F0C-AE22-8C0C71A51C54%7D';
  let basemap='street',orthoTimer=null,orthoKey='',orthoReady=false,orthoFrame=null,orthoPending=null,orthoView=null,orthoFailed=null;
  let orthoPeriod='recent';
  const geoRoot='https://www.geoportal.lt/mapproxy/rest/services/';
  // Older cycles approved by Geoportal by telephone, as reported by GI on 2026-11-26.
  const archiveRoot='https://www.geoportal.lt/mapproxy/';
  const orthoArchiveDirect='https://www.geoportal.lt/arcgis/rest/services/NZT/';
  // Prefer live-verified endpoints. Each fallback is the same photography cycle.
  const periods={recent:archiveRoot+'nzt_ort10lt_recent_public/MapServer',
    '2024-2026':archiveRoot+'nzt_ort10lt_2024_2026/MapServer',
    '2021-2023':orthoArchiveDirect+'ORT10LT_2021_2023/MapServer',
    '2018-2020':archiveRoot+'nzt_ort10lt_2018_2020/MapServer',
    '2015-2017':archiveRoot+'nzt_ort10lt_2015_2017/MapServer',
    '2012-2013':orthoArchiveDirect+'ORT10LT_2012_2013/MapServer',
    '2009-2010':orthoArchiveDirect+'ORT10LT_2009_2010/MapServer',
    '2005-2006':orthoArchiveDirect+'ORT10LT_2005_2006/MapServer',
    '1995-1999':orthoArchiveDirect+'ORT10LT_1995_2001/MapServer'};
  const orthoAlternates={
    recent:[orthoArchiveDirect+'ORT_recent/MapServer',orthoService],
    '2024-2026':[orthoArchiveDirect+'ORT10LT_2024_2026/MapServer'],
    '2021-2023':[archiveRoot+'nzt_ort10lt_2021_2023/MapServer'],
    '2018-2020':[orthoArchiveDirect+'ORT10LT_2018_2020/MapServer'],
    '2015-2017':[orthoArchiveDirect+'ORT10LT_2015/MapServer'],
    '2012-2013':[archiveRoot+'nzt_ort10lt_2012_2013/MapServer'],
    '2009-2010':[archiveRoot+'nzt_ort10lt_2009_2010/MapServer'],
    '2005-2006':[archiveRoot+'nzt_ort10lt_2005_2006/MapServer'],
    '1995-1999':[archiveRoot+'nzt_ort10lt_1995_2001/MapServer']
  };
  // Exact public sources already verified in GI's 2026-11-22 GIS audit.
  const standQuery=archiveRoot+'vmt_mkd/MapServer/1/query';
  const permitQuery='https://services6.arcgis.com/9d0vtWtIrdsf4pvs/arcgis/rest/services/lkmp_data/FeatureServer/0/query';
  const regionQuery=archiveRoot+'vtpsi_vmt_valst_reiksmes_miskai/MapServer/1/query';
  const districtQuery=archiveRoot+'vtpsi_vmt_valst_reiksmes_miskai/MapServer/2/query';
  const groupQuery=archiveRoot+'vmt_miskai/MapServer/7/query';
  const stateQuery=archiveRoot+'vmt_miskai/MapServer/8/query';
  const kmbQuery=archiveRoot+'vmt_miskai/MapServer/3/query';
  const ebQuery=archiveRoot+'am_bigis_spalvotas/MapServer/2/query';
  const stvkWfsQuery=archiveRoot+'vstt_stk';
  // STVK data published by the State Data Agency; the BAST/PAST layers
  // describe the Natura 2000 boundaries, not the agricultural aid restrictions.
  const stvkRoot='https://osp-sdg.stat.gov.lt/arcgis/rest/services/vstt_stvk/MapServer/';
  const protectionDefs=[
    {kind:'bast',label:tr('Natura 2000 · BAST'),url:stvkRoot+'5/query',fields:'pavadinimas,bast_kodas'},
    {kind:'past',label:tr('Natura 2000 · PAST'),url:stvkRoot+'14/query',fields:'pavadinimas,bast_kodas'},
    // VDA layer 13 currently contains the five national parks only.
    // Regional parks use the official Geoportal WFS with exact point intersection.
    {kind:'park',label:tr('Nacionalinis parkas'),url:stvkRoot+'13/query',fields:'pavadinimas'},
    {kind:'regional_park',label:tr('Regioninis parkas'),url:stvkWfsQuery,format:'wfs',layer:'reg_parkai',fields:'pavadinimas,gkodas,tipas'},
    {kind:'reserve',label:tr('Valstybinis draustinis'),preview:tr('Draustiniai'),url:stvkRoot+'6/query',fields:'pavadinimas'},
    // Separate STVK layers include municipality and conservation-zone areas
    // absent from the VDA state-reserve layers. Attribute contract: STVK specification.
    {kind:'municipal_reserve',label:tr('Savivaldybės draustinis'),preview:tr('Draustiniai'),url:stvkWfsQuery,format:'wfs',layer:'savivaldybiu_draustiniai',fields:'id,pavadinimas,gkodas,reiksme'},
    {kind:'complex_reserve',label:tr('Draustinis saugomoje teritorijoje'),preview:tr('Draustiniai'),url:stvkWfsQuery,format:'wfs',layer:'kpfz_draustiniai',fields:'id,pavadinimas,gkodas,reiksme'},
    {kind:'strict',label:tr('Valstybinis rezervatas'),preview:tr('Rezervatai'),url:stvkRoot+'15/query',fields:'pavadinimas'},
    {kind:'complex_strict',label:tr('Rezervatas saugomoje teritorijoje'),preview:tr('Rezervatai'),url:stvkWfsQuery,format:'wfs',layer:'kpfz_rezervatai',fields:'id,pavadinimas,gkodas,reiksme'},
    {kind:'biosphere_reserve',label:tr('Biosferos rezervatas'),url:stvkRoot+'1/query',fields:'pavadinimas'},
    {kind:'biosphere_polygon',label:tr('Biosferos poligonas'),url:stvkRoot+'0/query',fields:'pavadinimas'},
    {kind:'kmb',label:tr('KMB'),url:kmbQuery,fields:'KMB_kod,KMB_tip_kod,pot_KMB_tip_kod'},
    {kind:'eb',label:tr('Inventorizuota EB buveinė'),url:ebQuery,fields:'BIGISDBAnketos.BuveinesTipas'},
    {kind:'stvk_habitat',label:tr('STVK buveinė'),preview:tr('STVK buveinės'),format:'wms',url:'https://services.stvk.lt/wms/stvk',layer:'eb_buveines',maxFeatures:100}
  ];
  function attribute(row,...keys){
    const entries=Object.entries(row||{});
    for(const key of keys){
      const match=entries.find(([k])=>k.toLowerCase()===key.toLowerCase());
      if(match&&match[1]!==null&&match[1]!==undefined&&String(match[1]).trim())return String(match[1]).trim();
    }
    return '';
  }
  // Translate only documented display values for the three VMT permit fields.
  // Never apply generic UI translations to unknown provider labels or permit IDs.
  function permitLabel(row,field){
    const value=attribute(row,field);
    if(!value)return '';
    const key='VMT '+field+': '+value.normalize('NFC').toLocaleLowerCase('lt');
    const translated=tr(key);
    return translated===key?value:translated;
  }
  // VMT forest cadastre: murp_pav is the regional division name, murp_kod is its code.
  function regionLabels(rows){
    return [...new Set(rows.map(r=>attribute(r,'murp_pav','rp_pav','pavadinimas','rp_pavadinimas')).filter(Boolean))];
  }
  function adminBase(label,kind){
    const suffix=kind==='region'?/\s+(?:RP\.?|regioninis\s+padalinys|regional\s+division)$/iu:/\s+(?:girininkija|g-ija\.?|g-ja\.?|forestry\s+district)$/iu;
    return label.trim().replace(suffix,'').trim();
  }
  function adminName(label,kind,compact=false){
    return adminBase(label,kind)+' '+(kind==='region'?(compact?'RP':tr('regioninis padalinys')):tr('girininkija'));
  }
  function describeRegion(rows){
    if(!rows.length)return tr('Nenustatyta');
    const labels=regionLabels(rows);
    if(labels.length)return [...new Set(labels.map(label=>adminName(label,'region')))].join(' / ');
    const codes=[...new Set(rows.map(r=>attribute(r,'murp_kod')).filter(Boolean))];
    return codes.length?tr('RP kodas: ')+codes.join(' / '):tr('Pavadinimas nepateiktas');
  }
  function describeDistrict(rows){
    if(!rows.length)return tr('Nenustatyta');
    // The live Girininkijų ribos layer uses pavadinimas (without a suffix).
    const labels=[...new Set(rows.map(r=>attribute(r,'pavadinimas','gir_pav','gir_pavadinimas','girininkija','girininkijos_pavadinimas')).filter(Boolean))];
    if(labels.length)return [...new Set(labels.map(label=>adminName(label,'district')))].join(' / ');
    const codes=[...new Set(rows.map(r=>attribute(r,'gir_kod')).filter(Boolean))];
    return codes.length?tr('Girininkijos kodas: ')+codes.join(' / '):tr('Pavadinimas nepateiktas');
  }
  function compactAdmin(value,kind){
    if(!value)return '';
    if([tr('Tikrinama…'),tr('Nenustatyta'),tr('Pavadinimas nepateiktas'),tr('Nepavyko patikrinti')].includes(value))
      return (kind==='region'?'RP':tr('Girininkija'))+': '+value.toLocaleLowerCase(locale());
    if([tr('RP kodas: '),tr('Girininkijos kodas: ')].some(prefix=>value.startsWith(prefix)))return value;
    return value.split(' / ').map(label=>adminName(label,kind,true)).join(' / ');
  }
  // Public VMU directory snapshot, checked 2026-12-02: https://vmu.lt/kontaktai/
  // Exact name matches only: old or unknown GIS divisions must not inherit another head.
  const vmuRegionalContacts={
    "anykščių":{"head":"Monika Sirgėdienė","phone":"+370 611 55613","acting":false},
    "biržų":{"head":"Alvidas Kurklietis","phone":"+370 686 56729","acting":false},
    "druskininkų":{"head":"Tomas Bazevičius","phone":"+370 620 80045","acting":true},
    "dubravos":{"head":"Darius Jankauskas","phone":"+370 627 96455","acting":false},
    "ignalinos":{"head":"Aurelija Kaupienė","phone":"+370 686 12797","acting":false},
    "jurbarko":{"head":"Darius Baziliauskas","phone":"+370 616 71329","acting":false},
    "kazlų rūdos":{"head":"Rūta Varnagirienė","phone":"+370 687 85950","acting":false},
    "kretingos":{"head":"Tomas Zaleckis","phone":"+370 695 73593","acting":false},
    "kuršėnų":{"head":"Nerijus Lemežis","phone":"+370 682 27697","acting":true},
    "mažeikių":{"head":"Nerijus Lemežis","phone":"+370 682 27697","acting":false},
    "nemenčinės":{"head":"Giedrius Grincevičius","phone":"+370 620 73917","acting":false},
    "panevėžio":{"head":"Giedrius Bronušas","phone":"+370 687 48320","acting":false},
    "prienų":{"head":"Tomas Barkauskas","phone":"+370 694 48946","acting":false},
    "radviliškio":{"head":"Gintaras Nemunis","phone":"+370 612 78343","acting":false},
    "raseinių":{"head":"Gintaras Červokas","phone":"+370 655 53104","acting":false},
    "rokiškio":{"head":"Kęstutis Skvarnavičius","phone":"+370 686 20420","acting":false},
    "tauragės":{"head":"Bronislovas Ambrozas","phone":"+370 698 18715","acting":false},
    "telšių":{"head":"Romualdas Zebčiukas","phone":"+370 687 92417","acting":false},
    "trakų":{"head":"Vaidotas Pauželis","phone":"+370 698 40282","acting":false},
    "ukmergės":{"head":"Virginijus Šalčiūnas","phone":"+370 686 81083","acting":false},
    "varėnos":{"head":"Tomas Bazevičius","phone":"+370 620 80045","acting":false},
    "šakių":{"head":"Povilas Steponavičius","phone":"+370 683 63760","acting":false},
    "šalčininkų":{"head":"Alvidas Kurklietis","phone":"+370 686 56729","acting":true},
    "šilutės":{"head":"Romas Gečas","phone":"+370 616 87512","acting":false},
    "švenčionėlių":{"head":"Giedrius Grincevičius","phone":"+370 620 73917","acting":true}
  };
  function regionContact(label){
    const key=adminBase(label,'region').normalize('NFC').toLocaleLowerCase('lt');
    return Object.hasOwn(vmuRegionalContacts,key)?vmuRegionalContacts[key]:null;
  }
  function clearRegionContacts(){
    el('forestRegionContacts').hidden=true;el('forestRegionContactList').replaceChildren();
  }
  function paintRegionContacts(rows){
    const labels=[...new Set(regionLabels(rows).map(label=>adminName(label,'region')))];
    clearRegionContacts();
    if(!labels.length)return;
    for(const label of labels){
      const line=document.createElement('div');line.className='forest-region-contact';
      if(labels.length>1){const region=document.createElement('span');region.className='forest-contact-region';region.textContent=adminName(label,'region',true);line.append(region);}
      const contact=regionContact(label),role=document.createElement('span'),name=document.createElement('span');
      role.className='forest-contact-role';role.textContent=contact?.acting?tr('L. e. pad. vad.'):tr('Pad. vad.');
      role.title=contact?.acting?tr('Laikinai vykdo padalinio vadovo funkcijas'):tr('Padalinio vadovas');
      name.className='forest-contact-name';name.textContent=contact?contact.head:tr('Kontaktai nepatvirtinti.');line.append(role,name);
      if(contact){
        const phone=document.createElement('a');phone.href='tel:'+contact.phone.replace(/\s/g,'');
        phone.textContent=contact.phone;phone.setAttribute('aria-label',tr('Skambinti: ')+contact.head);line.append(phone);
      }
      el('forestRegionContactList').append(line);
    }
    el('forestRegionContacts').hidden=false;
  }
  function protectionText(kind,row){
    const name=attribute(row,'pavadinimas','sitename','name','st_pav');
    if(kind==='bast'||kind==='past'){
      const code=attribute(row,'bast_kodas','sitecode','site_code','natura_kodas','kodas');
      return [name,code&&code!==name?code:''].filter(Boolean).join(' · ')||tr('Teritorija (pavadinimas nepateiktas)');
    }
    if(kind==='kmb'){
      const code=attribute(row,'KMB_tip_kod','kmb_tipas','tipo_kodas','tipas');
      const num=attribute(row,'KMB_kod','KMB_nr','kmb_id','numeris');
      const potential=attribute(row,'pot_KMB_tip_kod');
      const label=attribute(row,'KMB_tip_pav','tip_pav','tipo_pav');
      return [code,label,potential&&tr('Potenciali KMB ')+potential,num&&tr('Nr. ')+num].filter(Boolean).join(' · ')||tr('Buveinės tipas nepateiktas');
    }
    if(kind==='stvk_habitat'){
      const field=key=>{
        const value=attribute(row,key);
        return /^(null|-)$/i.test(value)?'':value;
      };
      const name=field('Pavadinimas (užpildomas automatiškai)')||field('Buveinės kodas');
      const group=field('Buveinės tipas (užpildomas automatiškai, pagal įvestą rūšį arba kodą)');
      const species=field('Rūšis'),goal=field('Steigimo tikslas');
      if(!name&&!group&&!species)return '';
      return [name||group,species&&tr('Rūšis: ')+species,goal&&tr('Tikslas: ')+goal].filter(Boolean).join(' · ');
    }
    if(kind==='eb'){
      const raw=attribute(row,'BIGISDBAnketos.BuveinesTipas','buv_kodas','buveines_kodas','buveine','buv_kod','kodas','habitatcode');
      const names={'9010':['9010*',tr('Vakarų taiga')],'9020':['9020*',tr('Plačialapių ir mišrūs miškai')],'9050':['9050',tr('Žolių turtingi eglynai')],'9060':['9060',tr('Spygliuočių miškai ant ozų')],'9070':['9070',tr('Medžiais apaugusios ganyklos')],'9080':['9080*',tr('Pelkėti lapuočių miškai')],'9160':['9160',tr('Skroblynai')],'9180':['9180*',tr('Griovų ir šlaitų miškai')],'9190':['9190',tr('Sausieji ąžuolynai')],'91D0':['91D0*',tr('Pelkiniai miškai')],'91E0':['91E0*',tr('Aliuviniai miškai')],'91F0':['91F0',tr('Paupių guobynai')],'91T0':['91T0',tr('Kerpšiliai')]};
      const mapped=names[raw.toUpperCase().replace(/\*$/,'')];
      const code=mapped?.[0]||raw;
      const type=attribute(row,'buv_pav','buveines_pavadinimas','buveines_tipas','pavadinimas')||mapped?.[1]||'';
      const parts=[code,type&&type!==code?type:''].filter(Boolean);
      return parts.join(' · ')||tr('Buveinės kodas nepateiktas');
    }
    return name||tr('Pavadinimas nepateiktas');
  }
  function paintProtection(results){
    const list=el('forestProtectionList'),warning=el('forestProtectionStatus'),summary=el('forestProtectionSummary'),details=el('forestProtectionDetails');
    const lines=[],failed=[],incomplete=[];
    for(const [def,result] of results){
      if(def.kind==='stvk_habitat'){
        const count=result.value?.length;
        const status=result.reason||(!count?tr('Šiame taške registruotų buveinių nerasta.'):tr('Šiame taške rasta objektų: ')+count+'.');
        setInfo('forestHabitatSourceStatus',status);
      }
      if(result.status==='rejected'){failed.push(def.label);continue;}
      if(result.status==='partial')incomplete.push(def.label);
      for(const value of new Set(result.value.map(row=>protectionText(def.kind,row)))){
        if(!value)continue;
        const label=def.kind==='kmb'&&value.startsWith(tr('Potenciali KMB'))?tr('pKMB'):def.label;
        lines.push({label,preview:def.preview||label,value});
      }
    }
    list.replaceChildren(...lines.map(({label,value})=>{
      const line=document.createElement('div');line.className='forest-protection-line';
      const title=document.createElement('strong');title.textContent=label;
      const detail=document.createElement('span');detail.textContent=value;
      line.append(title,detail);return line;
    }));
    details.hidden=!lines.length&&!failed.length&&!incomplete.length;
    summary.textContent=lines.length?tr('Teritorijos ir buveinės (')+lines.length+')':tr('Teritorijų patikra');
    const messages=[];
    if(failed.length)messages.push(tr('Nepavyko patikrinti: ')+failed.join(', ')+'.');
    if(incomplete.length)messages.push(tr('Nepilni duomenys: ')+incomplete.join(', ')+'.');
    warning.hidden=!messages.length;warning.textContent=messages.join(' ');
    const preview=[...new Set(lines.map(x=>x.preview))];
    if(messages.length)preview.push(tr('Patikra nepilna'));
    el('forestProtectionPreview').textContent=preview.join(' · ');
    el('forestProtectionPreview').hidden=!lines.length&&!messages.length;
  }
  async function loadProtection(p,controller,key){
    const results=await Promise.all(protectionDefs.map(async def=>{
      const source=new AbortController(),abort=()=>source.abort();
      controller.signal.addEventListener('abort',abort,{once:true});
      if(controller.signal.aborted)abort();
      const timer=setTimeout(abort,12000);
      try{return [def,{status:'fulfilled',value:await queryProtection(def,p,source.signal)}];}
      catch(error){
        const reason=source.signal.aborted?tr('Pasiekta 12 s laukimo riba.'):error.sourceDetail||tr('Tinklo arba naršyklės prieigos klaida.');
        if(error.partialRows)return [def,{status:'partial',reason,value:error.partialRows}];
        return [def,{status:'rejected',reason}];
      }
      finally{clearTimeout(timer);controller.signal.removeEventListener('abort',abort);}
    }));
    if(infoKey!==key||controller.signal.aborted)return;
    paintProtection(results);
  }
  const groupDefs={
    group1:{label:tr('I – rezervatiniai'),where:'grupe = 1',color:'#ad1457'},
    group2a:{label:tr('IIA – ekosistemų apsaugos'),where:'grupe = 2 AND pogrupis IN (21,22,23,24)',color:'#15803d'},
    group2b:{label:tr('IIB – rekreaciniai'),where:'grupe = 2 AND pogrupis IN (25,26,27,28,29)',color:'#65a30d'},
    group3:{label:tr('III – apsauginiai'),where:'grupe = 3',color:'#d97706'},
    group4:{label:tr('IV – ūkiniai'),where:'grupe = 4',color:'#64748b'}
  };
  function classifyGroup(a){
    const g=Number(a.grupe),p=Number(a.pogrupis);
    if(g===1)return 'group1';
    if(g===2&&[21,22,23,24].includes(p))return 'group2a';
    if(g===2&&[25,26,27,28,29].includes(p))return 'group2b';
    if(g===3)return 'group3';if(g===4)return 'group4';return null;
  }
  function pointQueryUrl(endpoint,p,fields){
    return endpoint+'?'+new URLSearchParams({f:'json',where:'1=1',geometry:p[1]+','+p[0],geometryType:'esriGeometryPoint',inSR:'4326',spatialRel:'esriSpatialRelIntersects',outFields:fields,returnGeometry:'false'});
  }
  async function queryAt(endpoint,p,fields,signal){
    const r=await fetch(pointQueryUrl(endpoint,p,fields),{signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if(!r.ok)throw Error('HTTP '+r.status);
    const d=await r.json();
    if(d.error||!Array.isArray(d.features)||d.exceededTransferLimit)throw Error('GIS query failed');
    return d.features.map(f=>f.attributes||{});
  }
  function wfsPointQueryUrl(def,p){
    // EPSG:4326 URN in WFS 1.1 uses latitude, longitude (not the ArcGIS order).
    const filter='<ogc:Filter xmlns:ogc="http://www.opengis.net/ogc" xmlns:gml="http://www.opengis.net/gml"><ogc:Intersects><ogc:PropertyName>geometry</ogc:PropertyName><gml:Point srsName="urn:ogc:def:crs:EPSG::4326"><gml:pos>'+p[0]+' '+p[1]+'</gml:pos></gml:Point></ogc:Intersects></ogc:Filter>';
    const params=new URLSearchParams({service:'WFS',version:'1.1.0',request:'GetFeature',typeName:def.layer,outputFormat:'application/json',maxFeatures:String(def.maxFeatures||20),filter});
    if(def.fields)params.set('propertyName',def.fields);
    return def.url+'?'+params;
  }
  function habitatInfoUrl(def,[lat,lon]){
    // CRS:84 uses longitude first. The middle pixel is exactly the selected point.
    const delta=0.000015;
    const bbox=[lon-delta,lat-delta,lon+delta,lat+delta].map(v=>v.toFixed(7)).join(',');
    const params=new URLSearchParams({SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetFeatureInfo',
      LAYERS:def.layer,QUERY_LAYERS:def.layer,STYLES:'',CRS:'CRS:84',BBOX:bbox,
      WIDTH:'3',HEIGHT:'3',I:'1',J:'1',FORMAT:'image/png',INFO_FORMAT:'application/geo+json',
      FEATURE_COUNT:String(def.maxFeatures+1),FI_POLYGON_TOLERANCE:'0',WITH_GEOMETRY:'TRUE'});
    return def.url+'?'+params;
  }
  async function queryRegisteredHabitats(def,p,signal){
    const start=Date.now();
    const response=await fetch(habitatInfoUrl(def,p),{signal,credentials:'omit',referrerPolicy:'no-referrer'});
    const body=await response.text();
    const mime=(response.headers.get('content-type')||'').split(';')[0].trim();
    // Only show protocol metadata and a recognised OGC exception code. Never show raw server text.
    const failure=(reason,rows)=>{
      const type=/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mime)?mime:'tipas nenurodytas';
      const recognized=body.slice(0,4096).match(/(?:exceptionCode|code)=["'](LayerNotQueryable|LayerNotDefined|InvalidParameterValue|MissingParameterValue|InvalidFormat|InvalidCRS|OperationNotSupported|NoApplicableCode)["']/i);
      const detail=reason+' (HTTP '+response.status+', '+type+', '+(Date.now()-start)+' ms'+(recognized?', '+recognized[1]:'')+').';
      return Object.assign(new Error(detail),{sourceDetail:detail,partialRows:rows});
    };
    if(!response.ok)throw failure(tr('Šaltinis atmetė užklausą'));
    let data;
    try{data=JSON.parse(body);}catch{throw failure(tr('Šaltinis nepateikė GeoJSON'));}
    if(data?.type!=='FeatureCollection'||!Array.isArray(data.features))throw failure(tr('Neatpažintas šaltinio atsakymas'));
    const rows=[];
    for(const f of data.features.slice(0,def.maxFeatures)){
      if(f?.type==='Feature'&&protectionText('stvk_habitat',f.properties||{}))rows.push(f.properties);
    }
    if(rows.length!==data.features.length||Number(data.numberMatched)>rows.length||Number(data.totalFeatures)>rows.length){
      throw failure(tr('Šaltinis pateikė nepilnus duomenis'),rows);
    }
    return rows;
  }
  async function queryProtection(def,p,signal){
    if(def.format==='wms')return queryRegisteredHabitats(def,p,signal);
    if(def.format!=='wfs')return queryAt(def.url,p,def.fields,signal);
    const r=await fetch(wfsPointQueryUrl(def,p),{signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if(!r.ok)throw Error('HTTP '+r.status);
    const d=await r.json();
    if(d.error||!Array.isArray(d.features))throw Error('STVK query failed');
    const limit=def.maxFeatures||20,counts=[d.totalFeatures,d.numberMatched].filter(v=>v!==null&&v!==undefined&&v!=='').map(Number).filter(n=>Number.isInteger(n)&&n>=0);
    if(d.features.length>limit||counts.some(n=>n>d.features.length)||(!counts.length&&d.features.length===limit))throw Error('STVK result incomplete');
    if(d.features.some(f=>!f||!f.properties||typeof f.properties!=='object'||Array.isArray(f.properties)))throw Error('STVK properties missing');
    return d.features.map(f=>f.properties);
  }
  const infoCard=el('forestInfoCard'),infoDetails=el('forestInfoDetails'),infoButton=el('mapInspect');
  let inspectMode=false,inspected=null,infoPoint=null,infoTimer=null,infoAbort=null,infoKey='',detailKey='';
  function cancelInfo(){
    if(infoTimer!==null){clearTimeout(infoTimer);infoTimer=null;}
    if(infoAbort){infoAbort.abort();infoAbort=null;}
    infoKey='';detailKey='';infoPoint=null;
  }
  function setInspectMode(on){
    if(viewer)on=true;
    inspectMode=on;inspected=null;infoButton.setAttribute('aria-pressed',String(on));
    infoButton.title=tr('Vietos informacija');
    infoButton.setAttribute('aria-label',infoButton.title);
    el('mapInspectHint').hidden=!on;el('mapInspectPin').hidden=true;
    if(on){multi=false;updatePoints();}
    if(!on)showPointInfo(selected,tr('Įvykio vieta'));
  }
  function setInfo(id,value){
    const kind=id==='forestInfoRegion'?'region':id==='forestInfoDistrict'?'district':null;
    el(id).textContent=kind?compactAdmin(value,kind):value;
    if(kind)el(id).title=value;
    if(['forestInfoRegion','forestInfoDistrict'].includes(id)){
      el('forestCompactAdmin').textContent=[el('forestInfoRegion').textContent,el('forestInfoDistrict').textContent].filter(Boolean).join(', ');
    }
    if(['forestInfoState','forestInfoSpecies','forestInfoAge'].includes(id)){
      const parts=['forestInfoState','forestInfoSpecies','forestInfoAge'].map(k=>el(k).textContent).filter(v=>v&&v!==tr('Tikrinama…'));
      el('forestCompactFacts').textContent=parts.join(' · ')||tr('Tikrinama…');
    }
  }
  el('forestCopyCoords').addEventListener('click',async()=>{
    const p=infoPoint;if(!p)return;
    const value=format(p),out=el('forestCopyStatus');
    try{
      if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(value);
      else {
        const field=document.createElement('textarea');field.value=value;field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();
        const ok=document.execCommand('copy');field.remove();if(!ok)throw Error('copy');
      }
      if(infoPoint&&format(infoPoint)===value)out.textContent=tr('Nukopijuota');
    }catch{if(infoPoint&&format(infoPoint)===value)out.textContent=tr('Nepavyko kopijuoti');}
  });
  function setSheetCollapsed(collapsed){
    const content=el('mapControlsContent'),toggle=el('mapSheetToggle');
    content.hidden=collapsed;toggle.setAttribute('aria-expanded',String(!collapsed));
    el('mapSheetToggleText').textContent=collapsed?tr('Rodyti skydelį'):tr('Slėpti skydelį');
  }
  el('mapSheetToggle').addEventListener('click',()=>setSheetCollapsed(!el('mapControlsContent').hidden));
  function describeGroup(rows){
    if(!rows.length)return tr('Grupė nerasta');
    const labels=[...new Set(rows.map(a=>groupDefs[classifyGroup(a)]?.label||(Number(a.grupe)===2?tr('II – pogrupis nenustatytas'):tr('Grupė nenustatyta'))))];
    return labels.join(' / ');
  }
  function ownershipLabel(value){
    const s=String(value??'').trim().toLocaleLowerCase('lt');
    if(/^privat/.test(s))return tr('Privatus');
    if(/^valstyb/.test(s))return tr('Valstybinis');
    if(/^savivaldyb/.test(s))return tr('Savivaldybės');
    return null;
  }
  async function lookupOwnership(p,signal,permitRows){
    // The public VMT permits metadata confirms nuosavybes_forma.
    const [state,permits]=await Promise.allSettled([queryAt(stateQuery,p,'OBJECTID',signal),permitRows||queryAt(permitQuery,p,'id,nuosavybes_forma',signal)]);
    const labels=permits.status==='fulfilled'?[...new Set(permits.value.map(r=>ownershipLabel(r.nuosavybes_forma)).filter(Boolean))]:[];
    const stateHit=state.status==='fulfilled'&&state.value.length>0;
    if(stateHit&&labels.includes(tr('Privatus')))return tr('Duomenys nesutampa – tikrinti');
    if(labels.length)return labels.join(' / ');
    if(stateHit)return tr('Valstybinis');
    return tr('Nenustatyta');
  }
  function speciesLabel(v){
    const names={P:tr('Pušis'),E:tr('Eglė'),B:tr('Beržas'),'Ą':tr('Ąžuolas'),J:tr('Juodalksnis'),Bt:tr('Baltalksnis'),D:tr('Drebulė'),U:tr('Uosis'),K:tr('Klevas'),L:tr('Liepa'),G:tr('Guoba'),Pb:tr('Bankso pušis'),Pj:tr('Juodoji pušis')};
    return names[v]||v;
  }
  function permitDate(v){
    if(v===null||v===undefined||v==='')return '';
    const d=typeof v==='number'?new Date(v):new Date(String(v));
    if(!Number.isFinite(d.getTime()))return '';
    return new Intl.DateTimeFormat(locale(),{timeZone:'Europe/Vilnius',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
  }
  let permitRows=[],permitFailed=false,permitFilter='active';
  const permitDay=value=>{
    if(value===null||value===undefined||value==='')return null;
    const d=new Date(typeof value==='number'?value:String(value));
    if(!Number.isFinite(d.getTime()))return null;
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Vilnius',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d).map(p=>[p.type,p.value]));
    return parts.year+'-'+parts.month+'-'+parts.day;
  };
  function permitMatches(row,filter,today=permitDay(Date.now())){
    if(filter==='all')return true;
    const start=permitDay(row.galioja_nuo),end=permitDay(row.galioja_iki);
    if(!end)return false;
    if(filter==='expired')return end<today;
    // Date-based filter, not a legal conclusion. Cancelled/suspended/revoked
    // records with known textual status must not be presented as valid.
    const state=String(row.leid_busena||'').toLocaleLowerCase('lt-LT');
    return !!start&&start<=today&&end>=today&&!/anuli|atšauk|panaikin|sustabd|negalioja/.test(state);
  }
  function majorCut(row){return /(?:^|[\s,(/-])(?:plyn|atvejin)/.test(String(row.kirtimo_rusis||'').toLocaleLowerCase('lt-LT'));}
  // Do not infer the issue date from the start of validity. Use an actual
  // issue-date field only when the provider's public schema identifies it.
  function permitIssueField(fields){
    const normalize=v=>String(v||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/g,'');
    const names=new Set(['isdavimodata','isduota','leidimodata','leidimoisdavimodata','dokumentoisdavimodata','dataisduota']);
    return (Array.isArray(fields)?fields:[]).find(f=>/^\w+$/.test(f.name||'')&&
      (names.has(normalize(f.name))||names.has(normalize(f.alias))||/^(leidimo|dokumento|pranesimo)?isdavimodata$/.test(normalize(f.alias))))?.name||null;
  }
  let permitSchema=null;
  async function loadPermitIssueField(){
    if(permitSchema)return permitSchema;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),2000);
    permitSchema=(async()=>{
      const response=await fetch(permitQuery.replace(/\/query$/,'')+'?f=json',{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
      if(!response.ok)throw Error('Schema unavailable');
      const data=await response.json();
      if(!Array.isArray(data.fields))throw Error('Schema unavailable');
      return permitIssueField(data.fields);
    })().catch(()=>{permitSchema=null;return null;}).finally(()=>clearTimeout(timer));
    return permitSchema;
  }
  async function queryPointPermits(p,signal){
    const base='id,kirtimo_rusis,galioja_nuo,galioja_iki,leid_busena,tipas,kertamas_plotas,nuosavybes_forma';
    const field=await loadPermitIssueField();
    if(signal.aborted)throw Error('Cancelled');
    if(field){
      try{
        const rows=await queryAt(permitQuery,p,base+','+field,signal);
        return rows.map(row=>({...row,issue_date:row[field]}));
      }catch(error){if(signal.aborted)throw error;}
    }
    return queryAt(permitQuery,p,base,signal);
  }
  function permitPreview(row){
    const kind=permitLabel(row,'kirtimo_rusis')||tr('Kirtimo rūšis nenurodyta');
    const area=attribute(row,'kertamas_plotas');
    const date=permitDate(row.issue_date??row.isdavimo_data??row.isduota);
    return kind+(area?' · '+area+' ha':tr(' · Plotas nenurodytas'))+(date?tr(' · Išduota ')+date:tr(' · Išdavimo data nenurodyta'));
  }
  function permitFacts(row){
    return [
      [tr('Nr.'),attribute(row,'id')],
      [tr('Kirtimo rūšis'),permitLabel(row,'kirtimo_rusis')],
      [tr('Išduotas'),permitDate(row.issue_date??row.isdavimo_data??row.isduota)],
      [tr('Galioja nuo'),permitDate(row.galioja_nuo)],
      [tr('Galioja iki'),permitDate(row.galioja_iki)],
      [tr('Būsena'),permitLabel(row,'leid_busena')],
      [tr('Dokumento tipas'),permitLabel(row,'tipas')],
      [tr('Kertamas plotas'),attribute(row,'kertamas_plotas')?attribute(row,'kertamas_plotas')+' ha':'']
    ].filter(([,value])=>value);
  }
  function paintPermits(rows,failed=false){
    const details=el('forestPermitDetails'),summary=el('forestPermitSummary'),list=el('forestPermitList');
    permitRows=rows;permitFailed=failed;
    const filtered=rows.filter(row=>permitMatches(row,permitFilter));
    // A verified empty result is not a warning. The map's period selector
    // remains available to reveal historical permits when its filter changes.
    details.hidden=!failed&&!filtered.length;
    summary.textContent=failed?tr('Kirtimų leidimų patikra'):tr('Kirtimų leidimai / pranešimai (')+filtered.length+')';
    el('forestPermitFilter').value=permitFilter;
    el('forestPermitPreview').textContent=failed?'':filtered.length?filtered.slice(0,2).map(permitPreview).join(' | ')+(filtered.length>2?' · +'+(filtered.length-2):''):tr('Pagal filtrą nerasta');
    list.replaceChildren();
    if(failed){list.textContent=tr('Nepavyko patikrinti leidimų. Bandykite dar kartą.');return;}
    if(!filtered.length){list.textContent=tr('Pagal pasirinktą filtrą įrašų nerasta; tai neįrodo, kad leidimų nėra.');return;}
    for(const row of filtered){
      const dl=document.createElement('dl');
      for(const [label,value] of permitFacts(row)){
        const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;dl.append(dt,dd);
      }
      const box=document.createElement('div');box.className='forest-permit-entry'+(majorCut(row)?' major-cut':'');box.append(dl);list.append(box);
    }
  }
  function describeStand(rows){
    if(!rows.length)return {age:tr('Medynas nerastas'),species:tr('Nerasta'),parcel:tr('Nerasta')};
    const age=[...new Set(rows.map(r=>Number(r.AMZ)).filter(a=>Number.isFinite(a)&&a>0))].sort((a,b)=>a-b);
    const parcel=[...new Set(rows.map(r=>[r.kv_nr,r.skl_nr].map(v=>v==null||v===''?'?':String(v)).join(' / ')))];
    const species=[...new Set(rows.map(r=>String(r.VMR??'').trim()).filter(v=>v&&v!=='0'&&v!=='-'))];
    return {age:age.length?age.map(n=>tr('{age} m.',{age:n})).join(' / '):tr('Amžius nenurodytas'),species:species.length?species.map(speciesLabel).join(' / '):tr('Rūšis nenurodyta'),parcel:parcel.join('; ')};
  }
  function showPointInfo(p,title=tr('Įvykio vieta')){
    if(!p){cancelInfo();clearRegionContacts();infoCard.hidden=true;return;}
    const key=title+'|'+format(p);
    if(key===infoKey)return;
    cancelInfo();infoKey=key;infoPoint=[...p];infoCard.hidden=false;
    clearRegionContacts();
    infoDetails.open=false;el('forestMainDetails').open=false;el('forestCopyStatus').textContent='';el('forestProtectionDetails').open=false;el('forestProtectionDetails').hidden=false;
    el('forestProtectionList').replaceChildren();el('forestProtectionStatus').hidden=false;setInfo('forestProtectionStatus',tr('Tikrinama…'));
    setInfo('forestHabitatSourceStatus',tr('Tikrinama…'));
    setInfo('forestProtectionSummary',tr('Teritorijos ir buveinės'));
    el('forestProtectionPreview').hidden=false;setInfo('forestProtectionPreview',tr('Tikrinama…'));
    setInfo('forestInfoTitle',title);setInfo('forestInfoCoords',format(p));
    for(const id of ['forestInfoGroup','forestInfoAge','forestInfoSpecies','forestInfoParcel','forestInfoState','forestInfoRegion','forestInfoDistrict'])setInfo(id,tr('Tikrinama…'));
    permitRows=[];permitFailed=false;
    el('forestPermitDetails').open=false;el('forestPermitDetails').hidden=true;el('forestPermitList').replaceChildren();
    infoTimer=setTimeout(async()=>{
      infoTimer=null;const controller=new AbortController();infoAbort=controller;
      const current=()=>infoKey===key&&!controller.signal.aborted;
      void loadProtection(p,controller,key);
      // Regional boundaries describe geography, not legal ownership.
      queryAt(regionQuery,p,'*',controller.signal).then(rows=>{if(current()){setInfo('forestInfoRegion',describeRegion(rows));paintRegionContacts(rows);}},()=>{if(current()){setInfo('forestInfoRegion',tr('Nepavyko patikrinti'));clearRegionContacts();}});
      queryAt(districtQuery,p,'*',controller.signal).then(rows=>{if(current())setInfo('forestInfoDistrict',describeDistrict(rows));},()=>{if(current())setInfo('forestInfoDistrict',tr('Nepavyko patikrinti'));});
      const permits=queryPointPermits(p,controller.signal);
      permits.then(rows=>{if(current())paintPermits(rows);},()=>{if(current())paintPermits([],true);});
      const ownership=lookupOwnership(p,controller.signal,permits).then(v=>{if(current())setInfo('forestInfoState',v);}).catch(()=>{if(current())setInfo('forestInfoState',tr('Nepavyko patikrinti'));});
      const [g,s]=await Promise.allSettled([queryAt(groupQuery,p,'grupe,pogrupis',controller.signal),queryAt(standQuery,p,'AMZ,VMR,kv_nr,skl_nr',controller.signal)]);
      if(!current())return;
      setInfo('forestInfoGroup',g.status==='fulfilled'?describeGroup(g.value):tr('Nepavyko patikrinti'));
      const stand=s.status==='fulfilled'?describeStand(s.value):{age:tr('Nepavyko patikrinti'),species:tr('Nepavyko patikrinti'),parcel:tr('Nepavyko patikrinti')};
      setInfo('forestInfoAge',stand.age);setInfo('forestInfoSpecies',stand.species);setInfo('forestInfoParcel',stand.parcel);
      if(infoDetails.open)loadInfoDetails();
    },350);
  }
  async function loadInfoDetails(){
    if(!infoPoint||!infoDetails.open||detailKey===infoKey)return;
    const key=infoKey,p=[...infoPoint];detailKey=key;
    const controller=infoAbort||new AbortController();infoAbort=controller;
    // Core and permit data are already fetched for this point; opening is local only.
  }
  infoDetails.addEventListener('toggle',()=>{if(infoDetails.open&&infoTimer===null)loadInfoDetails();});
  el('forestInfoRetry').addEventListener('click',()=>{const p=infoPoint,title=el('forestInfoTitle').textContent;cancelInfo();if(p)showPointInfo(p,title);});
  infoButton.addEventListener('click',()=>{setInspectMode(true);status.textContent='';render();});
  const layerDefs={
    old120:{vector:true,credit:tr('AMZ: © VMT / RC / geoportal.lt')},
    old180:{vector:true,credit:tr('AMZ: © VMT / RC / geoportal.lt')},
    permits:{vector:true,credit:tr('Leidimai: © VMT')},
    parcels:{service:'vmt_mkd',ids:[0,1],credit:'© RC / geoportal.lt'},
    kmb:{service:'vmt_miskai',ids:[3],credit:'© VMT / geoportal.lt'},
    groups:{vector:true,credit:'© VMT / geoportal.lt'},
    ...Object.fromEntries(Object.keys(groupDefs).map(k=>[k,{vector:true,credit:'© VMT / geoportal.lt'}])),
    state:{service:'vmt_miskai',ids:[8],credit:'© VMT / geoportal.lt'},
    habitats:{service:'am_bigis_spalvotas',ids:[],credit:'© AM / GIS-Centras',all:true},
    restrictions:{service:'vstt_natura_apribojimai',ids:[0,1,2,3],credit:'© VSTT'}
  };
  const overlayPane=el('mapOverlays'),overlayStatus=el('mapOverlayStatus'),overlayCredit=el('mapOverlayCredit'),layerMenu=el('mapLayerMenu'),periodControl=el('mapOrthoPeriod');
  let overlayTimer=null,overlayView=null,overlayBatch=null;
  const overlayFrames=new Map(),selectedLayers=new Set();
  // Raster symbol colors belong to the provider. Read its exact legend on demand.
  const legendCache=new Map();
  function legendSymbols(data,ids){
    if(data?.error||!Array.isArray(data?.layers))throw Error('legend unavailable');
    const symbols=[];
    for(const layer of data.layers){
      if(ids.length&&!ids.includes(layer.layerId))continue;
      for(const entry of Array.isArray(layer.legend)?layer.legend:[]){
        if(entry.contentType!=='image/png'||typeof entry.imageData!=='string'||entry.imageData.length>100000||!/^[A-Za-z0-9+/]+={0,2}$/.test(entry.imageData))continue;
        symbols.push({label:String(entry.label||layer.layerName||tr('Žymėjimas')).slice(0,200),src:'data:image/png;base64,'+entry.imageData});
        if(symbols.length>=150)return symbols;
      }
    }
    if(!symbols.length)throw Error('legend empty');
    return symbols;
  }
  async function loadLayerLegend(details){
    if(!details.open||details.dataset.loaded||details.dataset.loading)return;
    const def=layerDefs[details.dataset.legendLayer];if(!def?.service)return;
    const box=details.querySelector('div');box.textContent=tr('Įkeliama legenda…');details.dataset.loading='true';
    try{
      let data=legendCache.get(def.service);
      if(!data){
        const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);
        try{
          const response=await fetch(geoRoot+def.service+'/MapServer/legend?f=json',{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
          if(!response.ok)throw Error('legend HTTP');data=await response.json();
          if(data?.error||!Array.isArray(data?.layers))throw Error('legend unavailable');
          legendCache.set(def.service,data);
        }finally{clearTimeout(timeout);}
      }
      const symbols=legendSymbols(data,def.ids);
      box.replaceChildren(...symbols.map(symbol=>{
        const row=document.createElement('div');row.className='legend-row';
        const image=document.createElement('img');image.src=symbol.src;image.alt='';image.width=image.height=24;
        const label=document.createElement('span');label.textContent=symbol.label;row.append(image,label);return row;
      }));details.dataset.loaded='true';
    }catch{box.textContent=tr('Šaltinio legenda nepasiekiama. Uždarykite ir atverkite, kad pabandytumėte dar kartą.');}
    finally{delete details.dataset.loading;}
  }
  for(const details of layerMenu.querySelectorAll('[data-legend-layer]'))details.addEventListener('toggle',()=>loadLayerLegend(details));
  function positionOverlay(frame,view){const scale=2**(view.z-frame.z);frame.node.style.transform='translate('+(frame.left*scale-view.left)+'px,'+(frame.top*scale-view.top)+'px) scale('+scale+')';}
  function overlayCovers(frame,view){return frame&&frame.z===view.z&&view.left>=frame.left&&view.top>=frame.top&&view.left+view.w<=frame.left+frame.w&&view.top+view.h<=frame.top+frame.h;}
  function cancelOverlayPending(){
    if(overlayTimer!==null){clearTimeout(overlayTimer);overlayTimer=null;}
    if(overlayBatch){overlayBatch.controller.abort();clearTimeout(overlayBatch.timeout);for(const node of overlayBatch.pending.values())node.remove();overlayBatch=null;}
  }
  function clearOverlays(){
    cancelOverlayPending();overlayFrames.clear();overlayView=null;overlayPane.replaceChildren();overlayStatus.textContent='';
  }
  function overlayImageUrl(service,ids,left,top,w,h,z){
    const u=new URL(orthoImageUrl(left,top,w,h,z,geoRoot+service+'/MapServer'));
    u.searchParams.set('format','png32');u.searchParams.set('transparent','true');
    if(ids.length)u.searchParams.set('layers','show:'+ids.join(','));
    return u.toString();
  }
  function vectorQueryUrl(endpoint,where,fields,left,top,w,h,z){
    // WGS84 envelope matches the working 2026-11-22 VMT audit query.
    const n=world(z),lon=x=>Math.max(-180,Math.min(180,x/n*360-180)),
      lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*Math.max(0,Math.min(n,y))/n)))*180/Math.PI;
    const bbox=[lon(left),lat(top+h),lon(left+w),lat(top)];
    const q=new URLSearchParams({f:'geojson',where,outFields:fields,returnGeometry:'true',
      geometry:bbox.join(','),geometryType:'esriGeometryEnvelope',inSR:'4326',outSR:'4326',
      spatialRel:'esriSpatialRelIntersects'});
    return endpoint+'?'+q;
  }
  async function fetchStandFeatures(endpoint,signal){
    // Public MKD returns at most 1,000 features. Read ordered bounded pages
    // instead of treating a dense but valid viewport as an unavailable layer.
    const url=new URL(endpoint),features=[],ids=new Set(),size=500;
    url.searchParams.set('orderByFields','OBJECTID ASC');
    url.searchParams.set('resultRecordCount',String(size));
    for(let offset=0;offset<size*8;offset+=size){
      url.searchParams.set('resultOffset',String(offset));
      const response=await fetch(url,{signal,credentials:'omit'});
      if(!response.ok)throw Error('GIS HTTP '+response.status);
      const data=await response.json();
      if(data?.error||data?.type!=='FeatureCollection'||!Array.isArray(data.features)||data.features.length>size)throw Error('Invalid MKD response');
      for(const feature of data.features){
        const id=feature.id??feature.properties?.OBJECTID;
        if(id==null||ids.has(id))throw Error('Unstable MKD paging');
        ids.add(id);features.push(feature);
      }
      const more=data.exceededTransferLimit??data.properties?.exceededTransferLimit;
      if(more===false||(more!==true&&data.features.length<size))return {type:'FeatureCollection',features};
      if(!data.features.length)throw Error('Empty MKD page');
    }
    throw Error('MKD viewport too dense; zoom in');
  }
  function featurePath(geometry,left,top,z){
    const polygons=geometry?.type==='Polygon'?[geometry.coordinates]:geometry?.type==='MultiPolygon'?geometry.coordinates:[];
    if(!Array.isArray(polygons))return '';
    const paths=[];
    for(const polygon of polygons)for(const ring of polygon){
      if(!Array.isArray(ring)||ring.length<4||ring.some(p=>!Array.isArray(p)||!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>90))continue;
      const points=ring.map(([lon,lat])=>{const [x,y]=project(lat,lon,z);return (x-left).toFixed(2)+' '+(y-top).toFixed(2);});
      paths.push('M'+points.join(' L')+' Z');
    }
    return paths.join(' ');
  }
  function vectorPaint(data,req,left,top,w,h,z,target=overlayPane){
    if(req.kind==='groups'&&Array.isArray(data.features)&&!data.error&&data.type!=='FeatureCollection'){
      data={...data,type:'FeatureCollection',features:data.features.map(f=>({properties:f.attributes,geometry:{type:'Polygon',coordinates:f.geometry?.rings||[]}}))};
    }
    if(data.error||data.type!=='FeatureCollection'||!Array.isArray(data.features))throw Error('Invalid GIS response');
    if(data.exceededTransferLimit||data.properties?.exceededTransferLimit||(req.kind!=='stands'&&data.features.length>=1000))throw Error('GIS response truncated; zoom in');
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 '+w+' '+h);svg.setAttribute('width',String(w));svg.setAttribute('height',String(h));
    svg.setAttribute('class','map-vector');svg.style.left='0';svg.style.top='0';svg.setAttribute('aria-hidden','true');
    let count=0;
    for(const feature of data.features){
      if(req.kind==='permits'&&!permitMatches(feature.properties||{},req.permitFilter))continue;
      const rawAge=feature.properties?.AMZ,age=Number(rawAge);
      if(req.kind==='stands'&&(rawAge===null||rawAge===undefined||!Number.isFinite(age)||age<req.minAge))continue;
      const group=req.kind==='groups'?classifyGroup(feature.properties||{}):null;
      if(req.kind==='groups'&&!req.allGroups&&!req.keys.includes(group))continue;
      const groupColor=groupDefs[group]?.color||'#94a3b8';
      const d=featurePath(feature.geometry,left,top,z);if(!d)continue;
      const p=document.createElementNS(ns,'path');const major=req.kind==='permits'&&majorCut(feature.properties||{});p.setAttribute('d',d);p.setAttribute('fill-rule','evenodd');
      p.setAttribute('fill',req.kind==='groups'?groupColor:req.kind==='permits'?(major?'#c81e1e':'#e79b32'):age>=180?'#7c3aed':'#eab308');
      p.setAttribute('fill-opacity',req.kind==='groups'?'0.27':req.kind==='permits'?(major?'0.32':'0.14'):'0.38');
      p.setAttribute('stroke',req.kind==='groups'?groupColor:req.kind==='permits'?(major?'#c81e1e':'#e79b32'):age>=180?'#7c3aed':'#a16207');
      p.setAttribute('stroke-width',req.kind==='permits'?(major?'3':'1.5'):'1.5');
      svg.append(p);count++;
    }
    // Raster layers are below vectors; permits above ages; pins remain above both.
    svg.style.zIndex=req.kind==='groups'?'1':req.kind==='permits'?'3':'2';
    target.append(svg);return count;
  }
  function renderOverlays(left,top,w,h){
    if(!selectedLayers.size){clearOverlays();overlayCredit.textContent='';return;}
    overlayCredit.textContent=[...new Set([...selectedLayers].map(k=>layerDefs[k].credit))].join(' · ');
    if(zoom<12){clearOverlays();overlayStatus.textContent=tr('Priartinkite žemėlapį, kad matytumėte pasirinktus sluoksnius.');return;}
    const view={left,top,w,h,z:zoom};overlayView=view;
    for(const frame of overlayFrames.values())positionOverlay(frame,view);
    if(overlayBatch&&overlayCovers(overlayBatch,view))return;
    const px=Math.ceil(w*.3),py=Math.ceil(h*.3);left=Math.floor(left)-px;top=Math.floor(top)-py;w=Math.ceil(w)+2*px+1;h=Math.ceil(h)+2*py+1;
    const grouped=new Map();
    for(const key of selectedLayers){
      const d=layerDefs[key];if(d.vector)continue;
      if(!grouped.has(d.service))grouped.set(d.service,{ids:[],keys:[]});
      const g=grouped.get(d.service);g.ids.push(...d.ids);g.keys.push(key);
    }
    const requests=[...grouped].map(([service,g])=>({url:overlayImageUrl(service,[...new Set(g.ids)].sort((a,b)=>a-b),left,top,w,h,zoom),keys:g.keys}));
    const groupKeys=Object.keys(groupDefs).filter(k=>selectedLayers.has(k)),allGroups=selectedLayers.has('groups');
    if(allGroups||groupKeys.length){
      const where=allGroups?'1=1':groupKeys.map(k=>'('+groupDefs[k].where+')').join(' OR ');
      const u=new URL(vectorQueryUrl(groupQuery,where,'grupe,pogrupis,OBJECTID',left,top,w,h,zoom));u.searchParams.set('f','json');
      requests.push({kind:'groups',keys:allGroups?['groups',...groupKeys]:groupKeys,allGroups,url:u.toString()});
    }
    const standKeys=['old120','old180'].filter(k=>selectedLayers.has(k));
    if(standKeys.length){
      const minAge=selectedLayers.has('old120')?120:180;
      requests.push({kind:'stands',minAge,keys:standKeys,url:vectorQueryUrl(standQuery,'AMZ >= '+minAge,'AMZ,OBJECTID',left,top,w,h,zoom)});
    }
    if(selectedLayers.has('permits'))requests.push({kind:'permits',keys:['permits'],permitFilter,url:vectorQueryUrl(permitQuery,'1=1','id,galioja_nuo,galioja_iki,leid_busena,kirtimo_rusis',left,top,w,h,zoom)});
    for(const req of requests)req.id=req.kind||req.keys.join(',');
    // Keep each successful layer independently; a slow/failing source cannot hide another.
    const needed=requests.filter(req=>!overlayCovers(overlayFrames.get(req.id),view));
    if(!needed.length){cancelOverlayPending();return;}
    cancelOverlayPending();
    const batch={left,top,w,h,z:zoom,controller:new AbortController(),pending:new Map(),timeout:null};overlayBatch=batch;
    overlayStatus.textContent=overlayFrames.size?tr('Tikslinami sluoksniai…'):tr('Įkeliami sluoksniai…');
    overlayTimer=setTimeout(()=>{
      overlayTimer=null;if(panel.hidden||overlayBatch!==batch)return;
      let remaining=needed.length;const failed=[],completed=new Set();
      function finish(req,ok,node){
        if(overlayBatch!==batch||panel.hidden||completed.has(req.id))return;
        completed.add(req.id);batch.pending.delete(req.id);
        if(ok){
          const old=overlayFrames.get(req.id),frame={left,top,w,h,z:batch.z,node};
          overlayFrames.set(req.id,frame);positionOverlay(frame,overlayView);node.style.visibility='visible';old?.node.remove();
        }else{node?.remove();failed.push(...req.keys.map(k=>el('layer-'+k).parentElement.textContent.trim()));}
        if(--remaining===0){clearTimeout(batch.timeout);overlayBatch=null;overlayStatus.textContent=failed.length?tr('Nepavyko atnaujinti: ')+failed.join(', ')+tr('. Priartinkite arba bandykite dar kartą.'):'';}
      }
      batch.timeout=setTimeout(()=>{
        if(overlayBatch!==batch)return;batch.controller.abort();
        for(const req of needed)if(!completed.has(req.id))finish(req,false,batch.pending.get(req.id));
      },12000);
      for(const req of needed){
        const node=document.createElement('div');node.style.cssText='position:absolute;left:0;top:0;transform-origin:0 0;visibility:hidden;pointer-events:none';
        node.style.width=w+'px';node.style.height=h+'px';node.style.zIndex=req.kind==='permits'?'3':req.kind==='stands'?'2':req.kind==='groups'?'1':'0';
        batch.pending.set(req.id,node);overlayPane.append(node);
        positionOverlay({left,top,w,h,z:batch.z,node},overlayView);
        if(req.kind){
          const load=req.kind==='stands'?fetchStandFeatures(req.url,batch.controller.signal):
            fetch(req.url,{signal:batch.controller.signal,credentials:'omit'}).then(r=>{if(!r.ok)throw Error('GIS HTTP '+r.status);return r.json();});
          load.then(data=>{
            if(panel.hidden||overlayBatch!==batch||batch.controller.signal.aborted)return;
            vectorPaint(data,req,left,top,w,h,batch.z,node);finish(req,true,node);
          }).catch(()=>{if(!batch.controller.signal.aborted)finish(req,false,node);});
          continue;
        }
        const img=document.createElement('img');img.alt='';img.draggable=false;img.referrerPolicy='strict-origin-when-cross-origin';
        img.style.width=w+'px';img.style.height=h+'px';img.style.left='0';img.style.top='0';
        img.addEventListener('load',()=>finish(req,true,node),{once:true});
        img.addEventListener('error',()=>finish(req,false,node),{once:true});
        node.append(img);img.src=req.url;
      }
    },350);
  }
  function updateLayerButton(){el('mapLayersToggle').textContent=tr('Sluoksniai')+(selectedLayers.size?' ('+selectedLayers.size+')':'');}
  el('mapLayersToggle').addEventListener('click',()=>{layerMenu.hidden=!layerMenu.hidden;el('mapLayersToggle').setAttribute('aria-expanded',String(!layerMenu.hidden));});
  for(const k of Object.keys(layerDefs))el('layer-'+k).addEventListener('change',e=>{
    if(e.target.checked){selectedLayers.add(k);if((k==='old120'||k==='old180')&&zoom<12)zoom=13;if(k==='permits'){permitFilter='active';el('mapPermitFilter').value='active';el('forestPermitFilter').value='active';if(infoPoint)paintPermits(permitRows,permitFailed);}}else selectedLayers.delete(k);
    clearOverlays();updateLayerButton();render();
  });
  function changePermitFilter(e){
    if(!['all','active','expired'].includes(e.target.value))return;
    permitFilter=e.target.value;
    el('mapPermitFilter').value=permitFilter;el('forestPermitFilter').value=permitFilter;
    if(e.target.id==='mapPermitFilter'){selectedLayers.add('permits');el('layer-permits').checked=true;}
    if(infoPoint)paintPermits(permitRows,permitFailed);
    clearOverlays();updateLayerButton();render();
  }
  el('mapPermitFilter').addEventListener('change',changePermitFilter);
  el('forestPermitFilter').addEventListener('change',changePermitFilter);
  el('mapOverlayRetry').addEventListener('click',()=>{clearOverlays();render();});
  periodControl.addEventListener('change',()=>{
    if(!Object.hasOwn(periods,periodControl.value))return;
    orthoPeriod=periodControl.value;basemap='ortho';clearOrtho();tileNodes.clear();tiles.replaceChildren();updateBasemap();render();
  });
  const orthoButton=el('mapBasemap'),credit=el('mapCredit'),orthoStatus=el('mapBasemapStatus');
  // Convert the displayed Web Mercator pixel extent to metres; the Geoportal cache
  // has a different origin and level numbering from OSM. Never substitute XYZ tiles.
  function orthoImageUrl(left,top,w,h,z,service=orthoService,minResolution=0){
    const half=20037508.342789244,step=2*half/world(z);
    const bbox=[left*step-half,half-(top+h)*step,(left+w)*step-half,half-top*step];
    const scale=Math.min(1,4096/Math.max(w,h),minResolution?step/minResolution:1);
    const size=[Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale))];
    return service+'/export?'+new URLSearchParams({bbox:bbox.join(','),bboxSR:'3857',imageSR:'3857',size:size.join(','),format:'jpg',f:'image'});
  }
  function orthoCandidateUrls(frame){
    // Native Web Mercator cache ends at approximately 0.597 m/pixel.
    // Request a supported resolution when overzooming, while keeping the
    // displayed geographic extent unchanged. Historical services are LKS94.
    const sources=[periods[frame.period],...orthoAlternates[frame.period]];
    return sources.map(service=>{
      const minResolution=frame.period==='recent'?.60:
        ['1995-1999','2005-2006','2009-2010','2012-2013'].includes(frame.period)?.48:.24;
      return orthoImageUrl(frame.left,frame.top,frame.w,frame.h,frame.z,service,minResolution);
    });
  }
  function frameCovers(frame,view){
    if(!frame||frame.period!==view.period||frame.z!==view.z)return false;
    return view.left>=frame.left&&view.top>=frame.top&&view.left+view.w<=frame.left+frame.w&&view.top+view.h<=frame.top+frame.h;
  }
  function frameBounds(view){
    // A modest guard band inside the same interactive display request, not a tile cache.
    const px=Math.ceil(view.w*.25),py=Math.ceil(view.h*.25);
    return {left:Math.floor(view.left)-px,top:Math.floor(view.top)-py,w:Math.ceil(view.w)+2*px+1,h:Math.ceil(view.h)+2*py+1,z:view.z,period:view.period};
  }
  function positionOrtho(frame,view){
    const scale=2**(view.z-frame.z),img=frame.img;
    img.style.left=(frame.left*scale-view.left)+'px';img.style.top=(frame.top*scale-view.top)+'px';
    img.style.width=frame.w*scale+'px';img.style.height=frame.h*scale+'px';
  }
  function cancelOrthoPending(){
    if(orthoTimer!==null){clearTimeout(orthoTimer);orthoTimer=null;}
    if(orthoPending){clearTimeout(orthoPending.timeout);orthoPending.img?.remove();orthoPending=null;}
    orthoKey='';
  }
  function clearOrtho(){
    cancelOrthoPending();orthoFrame?.img.remove();orthoFrame=null;orthoView=null;orthoReady=false;orthoFailed=null;
  }
  function clearStreetTiles(){
    for(const img of tileNodes.values())img.remove();
    tileNodes.clear();
  }
  function renderOrtho(left,top,w,h){
    const view={left,top,w,h,z:zoom,period:orthoPeriod};orthoView=view;
    if(orthoFrame)positionOrtho(orthoFrame,view);
    orthoReady=frameCovers(orthoFrame,view);
    const readyText=()=> (orthoPeriod==='recent'?tr('Aktualiausias ORT10LT'):orthoPeriod+tr(' m. ciklas'))+tr(' · konkrečios vietos fotografavimo data nenurodyta.');
    if(orthoReady){
      cancelOrthoPending();clearStreetTiles();orthoStatus.textContent=readyText();return;
    }
    if(frameCovers(orthoPending,view)||frameCovers(orthoFailed,view))return;
    cancelOrthoPending();orthoFailed=null;
    const frame=frameBounds(view),urls=orthoCandidateUrls(frame);
    orthoPending=frame;
    orthoStatus.textContent=orthoFrame?tr('Tikslinamas ortofoto vaizdas…'):tr('Įkeliama ortofoto…');
    // Debounce movement; each alternative gets one bounded attempt. Never
    // replace a selected historical cycle with a different cycle's image.
    orthoTimer=setTimeout(()=>{
      orthoTimer=null;
      function attempt(index){
        if(panel.hidden||basemap!=='ortho'||orthoPending!==frame)return;
        if(index>=urls.length){
          orthoPending=null;orthoKey='';orthoFailed=frame;
          orthoReady=frameCovers(orthoFrame,orthoView);
          orthoStatus.textContent=tr('Ortofoto nepasiekiama. Perjunkite į žemėlapį arba bandykite dar kartą.');
          return;
        }
        const url=urls[index],img=document.createElement('img');frame.img=img;orthoKey=url;
        img.alt='';img.draggable=false;img.referrerPolicy='strict-origin-when-cross-origin';img.style.visibility='hidden';
        positionOrtho(frame,orthoView);
        const current=()=>img.isConnected&&orthoPending===frame&&orthoKey===url&&!panel.hidden&&basemap==='ortho';
        const fail=()=>{
          if(!current())return;
          clearTimeout(frame.timeout);img.remove();attempt(index+1);
        };
        img.addEventListener('load',()=>{
          if(!current())return;
          const [width,height]=new URL(url).searchParams.get('size').split(',').map(Number);
          if(img.naturalWidth!==width||img.naturalHeight!==height){fail();return;}
          clearTimeout(frame.timeout);
          const old=orthoFrame;orthoFrame=frame;orthoPending=null;orthoKey='';orthoFailed=null;
          positionOrtho(frame,orthoView);img.style.visibility='visible';old?.img.remove();
          orthoReady=frameCovers(frame,orthoView);
          if(orthoReady){clearStreetTiles();orthoStatus.textContent=readyText();}
          else renderOrtho(orthoView.left,orthoView.top,orthoView.w,orthoView.h);
        },{once:true});
        img.addEventListener('error',fail,{once:true});
        tiles.append(img);frame.timeout=setTimeout(fail,8000);img.src=url;
      }
      attempt(0);
    },300);
  }
  function updateBasemap(){
    const ortho=basemap==='ortho';
    orthoButton.setAttribute('aria-pressed',String(ortho));
    orthoButton.textContent=ortho?tr('Žemėlapis'):tr('Ortofoto');
    el('mapPeriodWrap').hidden=!ortho;periodControl.value=orthoPeriod;
    orthoButton.setAttribute('aria-label',ortho?tr('Rodyti įprastą žemėlapį'):tr('Rodyti aktualiausią ortofoto'));
    credit.href=ortho?(orthoPeriod==='recent'?orthoMeta:periods[orthoPeriod]):'https://www.openstreetmap.org/copyright';
    credit.textContent=ortho?'ORT10LT © NŽT prie AM, © geoportal.lt, © SSVA · © OpenStreetMap':'© OpenStreetMap';
    if(!ortho)orthoStatus.textContent='';
  }
  orthoButton.addEventListener('click',()=>{
    basemap=basemap==='street'?'ortho':'street';
    clearOrtho();tileNodes.clear();tiles.replaceChildren();updateBasemap();render();
  });
  let extras=[],multi=false,gpsIndex=0,pinch=null,gestureConsumed=false;
  const pointers=new Map();
  // Point/GPS edits do not emit input events. Compare them explicitly before
  // a language reload, without treating viewing or live positioning as edits.
  function incidentDraftSnapshot(state){
    return JSON.stringify([state?state.input:input.value,state?state.selected:selected,state?state.extras:extras]);
  }
  let cleanIncidentDraft=incidentDraftSnapshot();
  function hasDraft(){
    const changedIncident=incidentDraftSnapshot(workspace?.saved)!==cleanIncidentDraft;
    const changedPicker=!!viewer?.pick&&JSON.stringify(viewer.points)!==viewer.initialPoints;
    return changedIncident||changedPicker;
  }
  function shift(dx=0,dy=0,scale=1,origin=null){
    scene.style.transformOrigin=origin?origin[0]+'px '+origin[1]+'px':'50% 50%';
    scene.style.transform='translate3d('+dx+'px,'+dy+'px,0) scale('+scale+')';
  }
  function allPoints(){return selected?[selected,...extras]:[];}
  function updatePoints(){
    const points=allPoints();
    el('incidentPointCount').textContent=points.length?(tr('Pažymėta: ')+points.length+tr(' iš 20')):'';
    el('incidentPointsSummary').textContent=points.length?'('+points.length+')':'';
    el('incidentNoPoints').hidden=points.length>0;
    el('incidentLocationClear').hidden=points.length===0;
    el('mapPointMode').setAttribute('aria-pressed',String(multi));
    el('mapPointMode').textContent=multi?tr('✓ Taškai'):tr('Taškai');
    el('mapAddGps').hidden=!multi;
    if(!viewer&&!panel.hidden)el('incidentPointsDetails').hidden=!multi&&!points.length;
    pointList.replaceChildren(...points.map((p,i)=>{
      const row=document.createElement('div');row.className='point-row';
      const label=document.createElement('span');label.textContent=(i+1)+'. '+format(p);
      const b=document.createElement('button');b.type='button';b.className='point-remove';const glyph=document.createElement('span');glyph.className='remove-glyph';glyph.textContent='×';glyph.setAttribute('aria-hidden','true');b.append(glyph);b.dataset.removePoint=String(i);b.setAttribute('aria-label',tr('Pašalinti tašką ')+(i+1));row.append(label,b);return row;
    }));
    workspace?.onChange?.(points.map(p=>[...p]));
  }
  function writePoint(p,index){
    if(index===0){selected=p;input.value=format(p);}
    else extras[index-1]=p;
    updatePoints();
    if(!inspectMode)showPointInfo(p,tr('Įvykio taškas ')+(index+1));
  }
  function chooseIndex(){
    if(!multi||!selected)return 0;
    if(allPoints().length>=20){status.textContent=tr('Galima pažymėti iki 20 taškų.');return -1;}
    return allPoints().length;
  }
  const format=p=>p.map(n=>Number(n).toFixed(6)).join(', ');
  function parse(raw){
    const m=raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/);
    if(!m)return null;
    const p=[Number(m[1]),Number(m[2])];
    return Math.abs(p[0])<=90&&Math.abs(p[1])<=180?p:null;
  }
  // Coordinates are parsed locally; only explicit place-name searches reach GV_DRLT.
  function searchCoordinates(raw){
    const text=raw.trim().replace(/^\(\s*([\s\S]+?)\s*\)$/,'$1');let value=text;
    try{
      const u=new URL(text);
      if(u.protocol!=='https:'||!(/^(www\.)?google\.(com|lt)$/.test(u.hostname)||u.hostname==='maps.google.com'))return null;
      value=u.searchParams.get('query')||u.searchParams.get('q')||decodeURIComponent(u.pathname).match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/)?.slice(1).join(',')||'';
    }catch{}
    const m=value.match(/^\s*(-?\d+(?:\.\d+)?)\s*(?:[,;]|\s+)\s*(-?\d+(?:\.\d+)?)\s*$/);
    if(!m)return null;
    const p=[Number(m[1]),Number(m[2])];
    return Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=maxLat&&Math.abs(p[1])<=180?p:null;
  }
  // LKS-94 (EPSG:3346, GRS80, central meridian 24°, k0 .9998) inverse Transverse Mercator.
  function lksToWgs(x,y){
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<200000||x>800000||y<5900000||y>6400000)return null;
    const a=6378137,e2=0.00669438002290,k=.9998,ep=e2/(1-e2);
    const mu=y/k/(a*(1-e2/4-3*e2**2/64-5*e2**3/256));
    const e1=(1-Math.sqrt(1-e2))/(1+Math.sqrt(1-e2));
    const f=mu+(3*e1/2-27*e1**3/32)*Math.sin(2*mu)+(21*e1**2/16-55*e1**4/32)*Math.sin(4*mu)+151*e1**3/96*Math.sin(6*mu)+1097*e1**4/512*Math.sin(8*mu);
    const c=ep*Math.cos(f)**2,t=Math.tan(f)**2,n=a/Math.sqrt(1-e2*Math.sin(f)**2),r=a*(1-e2)/(1-e2*Math.sin(f)**2)**1.5,d=(x-500000)/(n*k);
    const lat=f-n*Math.tan(f)/r*(d*d/2-(5+3*t+10*c-4*c*c-9*ep)*d**4/24+(61+90*t+298*c+45*t*t-252*ep-3*c*c)*d**6/720);
    const lon=24+(d-(1+2*t+c)*d**3/6+(5-2*c+28*t-3*c*c+8*ep+24*t*t)*d**5/120)/Math.cos(f)*180/Math.PI;
    const p=[lat*180/Math.PI,lon];return p[0]>=53&&p[0]<=57&&p[1]>=20&&p[1]<=27?p:null;
  }
  function placeResults(data){
    const hits=data?.hits?.hits;
    if(!Array.isArray(hits))throw Error('Invalid place response');
    return hits.slice(0,10).flatMap(hit=>{
      const row=hit._source||{};
      // Public GV_DRLT example exposes uppercase LOCATIONX/Y in WGS84;
      // accept case-insensitive attributes, with LKS94 fallback if supplied in metres.
      const x=Number(attribute(row,'LOCATIONX')),y=Number(attribute(row,'LOCATIONY'));
      const p=x>=20&&x<=27&&y>=53&&y<=57?[y,x]:lksToWgs(x,y);
      return p&&row.name?[{point:p,label:[row.name,row.subtype,row.municipality].filter(Boolean).join(' · ')}]:[];
    });
  }
  let placeAbort=null;
  const searchPanel=el('mapSearchPanel'),searchInput=el('mapSearchInput'),searchStatus=el('mapSearchStatus'),searchResults=el('mapSearchResults');
  function closeSearch(){placeAbort?.abort();placeAbort=null;searchPanel.hidden=true;el('mapSearchToggle').setAttribute('aria-expanded','false');searchResults.replaceChildren();searchStatus.textContent='';}
  function goToSearchPoint(point){
    if(live)live.follow=false;closeSearch();center=[...point];zoom=16;
    // Search/inspection must never change an existing incident point.
    setInspectMode(true);inspected=[...point];showPointInfo(inspected,tr('Rasta vieta'));render();
  }
  async function searchMap(){
    const raw=searchInput.value.trim();if(!raw)return;
    placeAbort?.abort();searchResults.replaceChildren();
    const point=searchCoordinates(raw);if(point){goToSearchPoint(point);return;}
    if(/^https?:|^[\s\d.,;+-]+$/.test(raw)){searchStatus.textContent=tr('Įklijuokite platumą ir ilgumą, pvz. 55.123, 24.456.');return;}
    if(raw.length<2){searchStatus.textContent=tr('Įveskite vietovės pavadinimą.');return;}
    const controller=new AbortController();placeAbort=controller;
    searchStatus.textContent=tr('Ieškoma…');
    const timeout=setTimeout(()=>controller.abort(),10000);
    try{
      const u='https://www.geoportal.lt/mapproxy/elasticsearch_service?'+new URLSearchParams({q:raw});
      const response=await fetch(u,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
      if(!response.ok)throw Error('HTTP '+response.status);
      const results=placeResults(await response.json());
      if(placeAbort!==controller||searchPanel.hidden)return;
      searchStatus.textContent=results.length?tr('Pasirinkite vietą'):tr('Vietovė nerasta. Patikslinkite pavadinimą.');
      for(const item of results){const b=document.createElement('button');b.type='button';b.textContent=item.label;b.addEventListener('click',()=>goToSearchPoint(item.point));searchResults.append(b);}
    }catch{if(placeAbort===controller&&!searchPanel.hidden)searchStatus.textContent=tr('Vietovardžių paieška nepasiekiama. Koordinates galite įvesti tiesiogiai.');}
    finally{clearTimeout(timeout);if(placeAbort===controller)placeAbort=null;}
  }
  el('mapSearchToggle').addEventListener('click',()=>{if(!searchPanel.hidden){closeSearch();return;}searchPanel.hidden=false;el('mapSearchToggle').setAttribute('aria-expanded','true');searchInput.focus();});
  el('mapSearchGo').addEventListener('click',searchMap);
  searchInput.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void searchMap();}if(e.key==='Escape'){e.stopPropagation();closeSearch();}});
  // Private workspace-only layer. Never add incoming markers to inspection drafts.
  let reportPins=null,reportSites=[],onReports=null;
  function setReportSites(sites,open){
    if(workspace)workspace.clearReports=()=>setReportSites([],null);
    reportSites=workspace?sites:[];
    onReports=workspace?open:null;
    if(!reportSites.length){reportPins?.remove();reportPins=null;return}
    if(!reportPins){
      reportPins=document.createElement('div');reportPins.className='gi-report-pins';
      reportPins.addEventListener('pointerdown',e=>e.stopPropagation());
      reportPins.addEventListener('keydown',e=>e.stopPropagation());
      scene.append(reportPins)
    }
    render()
  }
  function focusReportSites(sites){
    if(!workspace||!sites.length)return;
    if(live)live.follow=false;
    fitSaved(sites.map(s=>[Number(s.latitude),Number(s.longitude)]));render()
  }
  function paintReports(left,top,w,h){
    if(!reportPins||!workspace)return;
    const cells=new Map(),groups=[];
    // Keep distinct sites reachable even at identical coordinates.
    for(const s of reportSites){
      const [x,y]=project(+s.latitude,+s.longitude,zoom),px=x-left,py=y-top;
      if(px< -19||py< -19||px>w+19||py>h+19)continue;
      const a=Math.floor(x/44),b=Math.floor(y/44);
      let group;
      for(let i=a-1;i<=a+1&&!group;i++)for(let j=b-1;j<=b+1&&!group;j++)
        group=cells.get(i+','+j)?.find(g=>Math.hypot(g.x-px,g.y-py)<44);
      if(!group){
        group={x:px,y:py,sites:[],total:0,fresh:0,review:0};groups.push(group);
        const key=a+','+b;if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(group)
      }
      group.sites.push(s);group.total+=+s.total;group.fresh+=+s.fresh;group.review+=+s.reviewing
    }
    reportPins.replaceChildren(...groups.map(g=>{
      const b=document.createElement('button');b.type='button';
      b.className='gi-report-dot '+(g.fresh?'new':g.review?'review':'done')+(g.sites.length>1?' grouped':'');
      b.textContent=g.total>99?'99+':String(g.total);
      b.title='Pranešimai · '+g.total+' · nauji '+g.fresh+' · vietos '+g.sites.length+(g.sites.length===1&&g.sites[0].permit?' · Nr. '+g.sites[0].permit:'');
      b.setAttribute('aria-label',b.title);b.style.left=g.x+'px';b.style.top=g.y+'px';
      b.onclick=e=>{e.stopPropagation();onReports?.(g.sites)};return b
    }))
  }
  function render(){
    if(panel.hidden)return;
    const w=map.clientWidth,h=map.clientHeight;
    if(!w||!h)return;
    const [cx,cy]=project(...center,zoom),left=cx-w/2,top=cy-h/2,n=2**zoom;
    if(basemap==='ortho')renderOrtho(left,top,w,h);
    if(basemap==='street'||!orthoReady){
    const visible=new Set();
    for(let y=Math.floor(top/256);y<=Math.floor((top+h-1)/256);y++){
      if(y<0||y>=n)continue;
      for(let x=Math.floor(left/256);x<=Math.floor((left+w-1)/256);x++){
        const key=zoom+'/'+x+'/'+y;visible.add(key);
        let img=tileNodes.get(key);
        if(!img){
          img=document.createElement('img');img.alt='';img.draggable=false;
          img.referrerPolicy='strict-origin-when-cross-origin';
          img.src='https://tile.openstreetmap.org/'+zoom+'/'+wrap(x,n)+'/'+y+'.png';
          img.addEventListener('error',()=>{if(img.isConnected)status.textContent=tr('Žemėlapio vaizdas nepasiekiamas. Koordinates galima įvesti ranka.');},{once:true});
          tileNodes.set(key,img);tiles.prepend(img);
        }
        img.style.left=(x*256-left)+'px';img.style.top=(y*256-top)+'px';
      }
    }
    for(const [key,img] of tileNodes)if(!visible.has(key)){img.remove();tileNodes.delete(key);}
    }
    renderOverlays(left,top,w,h);
    paintReports(left,top,w,h);
    shift();
    function position(node,p){
      const [px,py]=project(...p,zoom),dx=wrap(px-cx+world(zoom)/2,world(zoom))-world(zoom)/2;
      node.style.left=(w/2+dx)+'px';node.style.top=(h/2+py-cy)+'px';node.hidden=false;
    }
    const shown=viewer?viewer.points:allPoints();
    if(shown.length){position(pin,shown[0]);pin.textContent='1';}else pin.hidden=true;
    if(inspectMode&&inspected)position(el('mapInspectPin'),inspected);else el('mapInspectPin').hidden=true;
    extraLayer.replaceChildren(...shown.slice(1).map((p,i)=>{
      const marker=document.createElement('span');marker.className='map-extra-pin';marker.textContent=String(i+2);
      position(marker,p);return marker;
    }));
    paintLocation(live?live.fix:(showSnapshot?best:null));

  }
  function choose(p){
    if(basemap==='ortho'&&!orthoReady){status.textContent=tr('Palaukite ortofoto arba pasirinkite įprastą žemėlapį.');return;}
    if(viewer?.pick){addPicked(p);return;}
    if(viewer||inspectMode||!multi){inspected=p;showPointInfo(p,tr('Vietos informacija'));render();return;}
    const index=chooseIndex();if(index<0)return;
    stop();writePoint(p,index);
    gpsStatus.textContent=tr('Vieta pasirinkta žemėlapyje.');
    status.textContent='';
    render();
  }
  function sync(savedExtras){
    closeView();selected=parse(input.value);
    if(Array.isArray(savedExtras))extras=savedExtras.filter(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180).slice(0,19);
    if(!selected)extras=[];
    updatePoints();
    if(selected){center=[...selected];zoom=16;status.textContent=tr('Įvykiui pasirinkta: ')+format(selected);}
    else status.textContent=tr('Įvykiui vieta dar nepasirinkta.');
    if(!selected)showPointInfo(null);
    else if(!inspectMode&&infoPoint&&!allPoints().some(p=>format(p)===format(infoPoint))) {cancelInfo();infoCard.hidden=true;}
    render();
    if(Array.isArray(savedExtras))cleanIncidentDraft=incidentDraftSnapshot();
  }
  function closeMap(){
    stopLive();closeSearch();fullscreen(false);panel.hidden=true;el('forestInfoOutside').append(infoCard);if(inspectMode)setInspectMode(false);clearOrtho();clearOverlays();layerMenu.hidden=true;el('mapLayersToggle').setAttribute('aria-expanded','false');orthoStatus.textContent='';tiles.replaceChildren();tileNodes.clear();extraLayer.replaceChildren();shift();drag=null;pinch=null;pointers.clear();gestureConsumed=false;pin.hidden=true;gpsDot.hidden=true;gpsCircle.hidden=true;
    const points=el('incidentPointsDetails');el('incidentPointsOutside').append(points);points.hidden=false;
    el('incidentMapOpen').hidden=false;el('incidentMapOpen').setAttribute('aria-expanded','false');
  }
  function stop(){
    generation++;searching=false;
    if(timer!==null){clearTimeout(timer);timer=null;}
    if(watch!==null){navigator.geolocation?.clearWatch(watch);watch=null;}
    gps.disabled=false;gps.textContent=tr('◎ Nustatyti GPS');
  }
  function reset(){
    closeWorkspace();closeView();stop();best=null;basemap='street';orthoPeriod='recent';permitFilter='active';el('mapPermitFilter').value='active';el('forestPermitFilter').value='active';selectedLayers.clear();for(const k of Object.keys(layerDefs))el('layer-'+k).checked=false;updateLayerButton();overlayCredit.textContent='';updateBasemap();
    gpsStatus.textContent=tr('Vieta nepasirinkta.');
    input.value='';selected=null;extras=[];multi=false;setInspectMode(false);showPointInfo(null);updatePoints();center=[55.2,24.0];zoom=8;drag=null;status.textContent='';closeMap();
    cleanIncidentDraft=incidentDraftSnapshot();
  }
  function showFix(select=true){
    if(!best)return;
    const accuracy=Math.ceil(best.accuracy);
    gpsStatus.textContent=(searching?tr('Tikslinama… '):tr('GPS nustatyta. '))+tr('Tikslumas ±')+accuracy+' m.'
      +(accuracy>25?tr(' Vieta apytikslė – patikrinkite žemėlapyje.'):'')
      +(select?tr(' Vieta pasirinkta.'):'');
  }
  function startGps(select=true){
    if(viewer)return;
    if(!navigator.geolocation){gpsStatus.textContent=tr('GPS nepalaikomas. Galite naudoti žemėlapį arba rankines koordinates.');return;}
    const index=select?chooseIndex():0;if(index<0)return;
    stopLive();showSnapshot=true;stop();best=null;gpsIndex=index;const token=generation;searching=true;
    gps.disabled=true;gps.textContent=tr('Tikslinama…');
    gpsStatus.textContent=tr('Ieškoma vietos. Jei prašoma, suteikite vietos leidimą.');
    function finish(message){
      if(token!==generation)return;
      stop();
      if(best)showFix(select);else gpsStatus.textContent=message;
    }
    const receive=({coords})=>{
      if(token!==generation)return;
      const {latitude,longitude,accuracy}=coords;
      if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||!Number.isFinite(accuracy)||accuracy<=0||Math.abs(latitude)>90||Math.abs(longitude)>180)return;
      if(!best||accuracy<best.accuracy){best={point:[latitude,longitude],accuracy};
        if(select)writePoint([...best.point],gpsIndex);showFix(select);
        status.textContent='';
        if(!panel.hidden&&!drag&&!pinch){center=[...best.point];zoom=16;render();}}
      if(best.accuracy<=15)finish('');
    };
    const fail=error=>{if(token!==generation)return;if(error.code===1||!best)finish(({1:tr('Vietos leidimas nesuteiktas. Patikrinkite tikslios vietos leidimą.'),2:tr('GPS vieta nepasiekiama. Bandykite atviroje vietoje.'),3:tr('GPS paieškos laikas baigėsi. Bandykite dar kartą.')}[error.code]||tr('Nepavyko nustatyti vietos.'))+tr(' Galima pasirinkti tašką ranka.'));};
    try{
      timer=setTimeout(()=>finish(tr('GPS vietos nustatyti nepavyko. Bandykite dar kartą.')),20000);
      const id=navigator.geolocation.watchPosition(receive,fail,{enableHighAccuracy:true,timeout:20000,maximumAge:0});
      if(token===generation)watch=id;else navigator.geolocation.clearWatch(id);
    }catch{finish(tr('Vietos nustatyti nepavyko. Patikrinkite leidimus.'));}
  }
  gps.addEventListener('click',()=>startGps());
  function openMapAt(p){
    panel.hidden=false;el('forestInfoInside').append(infoCard);el('incidentMapOpen').hidden=true;el('incidentMapOpen').setAttribute('aria-expanded','true');
    if(!viewer){el('mapPointsHost').append(el('incidentPointsDetails'));updatePoints();}
    if(p){center=[...p];zoom=16;}if(selected&&!inspectMode)showPointInfo(selected,tr('Įvykio taškas 1'));render();
  }
  el('incidentMapOpen').addEventListener('click',()=>{
    if(!panel.hidden){closeMap();return;}
    selected=parse(input.value);
    setInspectMode(true);
    el('incidentPointsDetails').open=false;
    openMapAt(best?.point||selected);
    if(selected)showPointInfo(selected,tr('Įvykio taškas 1'));
    status.textContent='';
  });
  liveButton.addEventListener('click',toggleLive);
  input.addEventListener('change',()=>{stop();sync();if(!inspectMode)showPointInfo(selected,tr('Įvykio taškas 1'));gpsStatus.textContent=input.value?tr('Vieta pasirinkta ranka.'):tr('Vieta nepasirinkta.');});
  el('mapPointMode').addEventListener('click',()=>{
    if(viewer)return;
    const on=!multi;stop();setInspectMode(!on);multi=on;updatePoints();
    status.textContent=on?tr('Palieskite žemėlapį ir pridėkite taškų.'):'';render();
  });
  el('mapAddGps').addEventListener('click',()=>{multi=true;updatePoints();gps.click();});
  pointList.addEventListener('click',e=>{
    const b=e.target.closest('[data-remove-point]');if(!b)return;
    stop();const points=allPoints();points.splice(Number(b.dataset.removePoint),1);
    selected=points.shift()||null;extras=points;input.value=selected?format(selected):'';updatePoints();render();
    if(!inspectMode)showPointInfo(selected,tr('Įvykio taškas 1'));
    gpsStatus.textContent=selected?tr('Vieta pasirinkta.'):tr('Vieta nepasirinkta.');
  });
  function fullscreen(on){
    panel.classList.toggle('map-fullscreen',on);document.body.classList.toggle('map-lock',on);
    setSheetCollapsed(false);el('mapSheetToggle').hidden=false;
    el('mapFullscreen').setAttribute('aria-label',on?tr('Sumažinti žemėlapį'):tr('Visas ekranas'));
    el('mapFullscreen').title=on?tr('Sumažinti žemėlapį'):tr('Visas ekranas');
    el('mapFullscreen').querySelector('path').setAttribute('d',on?'M4 9h5V4m6 0v5h5M9 20v-5H4m16 0h-5v5':'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5');
    el('mapFullscreen').setAttribute('aria-pressed',String(on));
    if(!panel.hidden)requestAnimationFrame(render);
  }
  el('mapFullscreen').addEventListener('click',()=>fullscreen(!panel.classList.contains('map-fullscreen')));
  el('mapDone').addEventListener('click',()=>{
    if(viewer){closeView();return;}
    if(workspace){fullscreen(false);setSheetCollapsed(true);workspace.onDone?.(getWorkspacePoints());return;}
    closeMap();el('incidentMapOpen').focus({preventScroll:true});
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&panel.classList.contains('map-fullscreen')){e.preventDefault();fullscreen(false);}});
  el('incidentLocationClear').addEventListener('click',()=>{
    if(viewer)return;
    stopLive();stop();best=null;selected=null;extras=[];input.value='';
    updatePoints();pin.hidden=gpsDot.hidden=gpsCircle.hidden=true;extraLayer.replaceChildren();
    if(!inspectMode||!inspected)showPointInfo(null);
    gpsStatus.textContent=tr('Vieta nepasirinkta.');status.textContent='';
  });

  const local=e=>{const r=map.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top];};
  const pair=()=>{const [a,b]=[...pointers.values()];return {mid:[(a[0]+b[0])/2,(a[1]+b[1])/2],distance:Math.max(1,Math.hypot(a[0]-b[0],a[1]-b[1]))};};
  function startPinch(){
    const {mid,distance}=pair(),[cx,cy]=project(...center,zoom);
    pinch={mid,distance,anchor:unproject(cx+mid[0]-map.clientWidth/2,cy+mid[1]-map.clientHeight/2,zoom),scale:1,last:mid};
    drag=null;gestureConsumed=true;shift();
  }
  map.addEventListener('pointerdown',e=>{
    if(e.button!==0||pointers.size>=2)return;
    pointers.set(e.pointerId,local(e));map.setPointerCapture(e.pointerId);
    if(pointers.size===2){startPinch();return;}
    gestureConsumed=false;drag={id:e.pointerId,x:e.clientX,y:e.clientY};
  });
  map.addEventListener('pointermove',e=>{
    if(!pointers.has(e.pointerId))return;
    pointers.set(e.pointerId,local(e));
    if(pinch&&pointers.size===2){
      const {mid,distance}=pair();pinch.scale=clamp(distance/pinch.distance,2**(3-zoom),2**(19-zoom));pinch.last=mid;
      shift(mid[0]-pinch.mid[0],mid[1]-pinch.mid[1],pinch.scale,pinch.mid);return;
    }
    if(!drag||drag.id!==e.pointerId)return;
    shift(e.clientX-drag.x,e.clientY-drag.y);
  });
  function release(e,cancelled){
    if(!pointers.has(e.pointerId))return;
    pointers.delete(e.pointerId);
    if(pinch){
      const p=pinch;pinch=null;
      if(!cancelled){
        if(live)live.follow=false;zoom=clamp(Math.round(zoom+Math.log2(p.scale)),3,19);
        const [x,y]=project(...p.anchor,zoom);
        center=unproject(x-p.last[0]+map.clientWidth/2,y-p.last[1]+map.clientHeight/2,zoom);
      }
      shift();render();return;
    }
    if(gestureConsumed){if(!pointers.size)gestureConsumed=false;return;}
    if(!drag||drag.id!==e.pointerId)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag=null;shift();
    if(cancelled){render();return;}
    const [cx,cy]=project(...center,zoom);
    if(Math.hypot(dx,dy)>8){if(live)live.follow=false;center=unproject(cx-dx,cy-dy,zoom);render();}
    else{const r=map.getBoundingClientRect();choose(unproject(cx+e.clientX-r.left-r.width/2,cy+e.clientY-r.top-r.height/2,zoom));}
  }
  map.addEventListener('pointerup',e=>release(e,false));
  map.addEventListener('pointercancel',e=>release(e,true));
  map.addEventListener('lostpointercapture',e=>release(e,true));
  map.addEventListener('keydown',e=>{
    const delta={ArrowLeft:[-80,0],ArrowRight:[80,0],ArrowUp:[0,-80],ArrowDown:[0,80]}[e.key];
    if(delta){e.preventDefault();if(live)live.follow=false;const [x,y]=project(...center,zoom);center=unproject(x+delta[0],y+delta[1],zoom);render();}
    else if(['+','=','-'].includes(e.key)){e.preventDefault();zoom=clamp(zoom+(e.key==='-'?-1:1),3,19);render();}
    else if(e.key==='Enter'||e.key===' '){e.preventDefault();choose(center);}
  });
  map.addEventListener('wheel',e=>{if(document.activeElement!==map&&!e.ctrlKey)return;e.preventDefault();zoom=clamp(zoom+(e.deltaY<0?1:-1),3,19);render();},{passive:false});
  window.addEventListener('resize',render);
  // Reuse the same GIS map and controls; saved points never mutate the draft.
  function fitSaved(points){
    for(let z=16;z>=3;z--){
      const xy=points.map(p=>project(...p,z)),xs=xy.map(p=>p[0]),ys=xy.map(p=>p[1]);
      const a=Math.min(...xs),b=Math.max(...xs),c=Math.min(...ys),d=Math.max(...ys);
      if(z===3||(b-a<=Math.max(100,map.clientWidth-70)&&d-c<=Math.max(100,map.clientHeight-70))){
        zoom=z;center=unproject((a+b)/2,(c+d)/2,z);break;
      }
    }
  }
  function openView(raw,title=tr('Įvykio žemėlapis')){
    closeWorkspace();closeView();
    const points=(Array.isArray(raw)?raw:[]).filter(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180).map(p=>[...p]);
    if(!points.length||points.length>2000||!viewDialog||!viewHost)return false;
    stop();closeMap();cancelInfo();infoCard.hidden=true;
    viewer={points,center:[...center],zoom};
    el('savedMapTitle').textContent=title;el('savedMapCount').textContent=points.length+tr(' išsaugotų taškų · peržiūra');
    updateViewPoints();
    viewHost.append(panel);panel.hidden=false;el('forestInfoInside').append(infoCard);
    for(const id of ['mapPointMode','mapAddGps','mapMyLocation','mapInspect'])el(id).hidden=true;
    el('mapDone').textContent=tr('Uždaryti');setInspectMode(true);viewDialog.showModal();
    fitSaved(points);showPointInfo(points[0],tr('Išsaugotas taškas 1'));render();return true;
  }
  function updateViewPoints(){
    const points=viewer?.points||[];const select=el('savedMapPoint');
    select.replaceChildren(...points.map((p,i)=>new Option((i+1)+'. '+format(p),String(i))));
    el('savedMapCount').textContent=points.length+(viewer?.pick?tr(' pasirinktų taškų (iki 20)'):tr(' išsaugotų taškų · peržiūra'));
    el('savedMapRemove').disabled=!points.length;
  }
  function addPicked(p){
    if(!viewer?.pick||!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||Math.abs(p[0])>90||Math.abs(p[1])>180)return;
    if(viewer.points.length>=20){status.textContent=tr('Galima pasirinkti iki 20 taškų.');return;}
    viewer.points.push([...p]);updateViewPoints();el('savedMapPoint').value=String(viewer.points.length-1);showPointInfo(p,tr('Pasirinktas taškas ')+viewer.points.length);render();
  }
  function openPicker(raw,done){
    closeWorkspace();closeView();const points=(Array.isArray(raw)?raw:[]).filter(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180).slice(0,20).map(p=>[...p]);
    if(!viewDialog||!viewHost||typeof done!=='function')return false;
    stop();closeMap();cancelInfo();infoCard.hidden=true;viewer={points,center:[...center],zoom,pick:true,done,initialPoints:JSON.stringify(points)};
    el('savedMapTitle').textContent=tr('Pasirinkti įvykio koordinates');el('savedMapPickerControls').hidden=false;el('savedMapModeHint').textContent=tr('Palieskite žemėlapį, kad pridėtumėte tašką. Išsaugomi tik paspaudus Naudoti taškus. GIS užklausos perduodamos išoriniams šaltiniams.');
    updateViewPoints();viewHost.append(panel);panel.hidden=false;el('forestInfoInside').append(infoCard);
    for(const id of ['mapPointMode','mapAddGps','mapMyLocation','mapInspect'])el(id).hidden=true;
    el('mapDone').textContent=tr('Atšaukti');setInspectMode(true);viewDialog.showModal();
    if(points.length){fitSaved(points);showPointInfo(points[0],tr('Pasirinktas taškas 1'));}else{center=[55.2,24.0];zoom=8;}
    render();return true;
  }
  function closeView(){
    if(!viewer)return;
    const saved=viewer;viewer=null;cancelInfo();inspected=null;inspectMode=false;
    closeMap();cancelInfo();infoCard.hidden=true;
    for(const id of ['forestInfoCoords','forestInfoTitle','forestCompactFacts','forestCompactAdmin','forestInfoGroup','forestInfoAge','forestInfoSpecies','forestInfoParcel','forestInfoState','forestInfoRegion','forestInfoDistrict','forestProtectionPreview','forestHabitatSourceStatus','forestCopyStatus','forestPermitPreview'])el(id).textContent='';
    clearRegionContacts();
    el('forestProtectionList').replaceChildren();el('forestPermitList').replaceChildren();permitRows=[];
    mapHome.insertBefore(panel,el('forestInfoOutside'));
    for(const id of ['mapPointMode','mapMyLocation','mapInspect'])el(id).hidden=false;
    infoButton.setAttribute('aria-pressed','false');infoButton.title=tr('Tirti vietą');infoButton.setAttribute('aria-label',tr('Tirti vietą'));el('mapInspectHint').hidden=true;
    el('mapDone').textContent=tr('Baigti');center=saved.center;zoom=saved.zoom;updatePoints();
    el('savedMapPickerControls').hidden=true;el('savedMapGps').disabled=false;el('savedMapModeHint').textContent=tr('Taškai nekeičiami. GIS patikroms koordinatės perduodamos išoriniams žemėlapių šaltiniams.');
    el('savedMapPoint').replaceChildren();el('savedMapTitle').textContent='';el('savedMapCount').textContent='';el('mapSearchInput').value='';
    if(viewDialog.open)viewDialog.close();
  }
  el('savedMapPoint')?.addEventListener('change',()=>{
    const index=Number(el('savedMapPoint').value),p=viewer?.points[index];if(!p)return;
    center=[...p];zoom=16;inspected=null;showPointInfo(p,tr('Išsaugotas taškas ')+(index+1));render();
  });
  el('savedMapFit')?.addEventListener('click',()=>{if(viewer?.points.length){fitSaved(viewer.points);render();}});
  el('savedMapRemove')?.addEventListener('click',()=>{if(!viewer?.pick)return;viewer.points.splice(Number(el('savedMapPoint').value),1);updateViewPoints();showPointInfo(viewer.points[0]||null);render();});
  el('savedMapApply')?.addEventListener('click',()=>{if(!viewer?.pick)return;const {done,points}=viewer;const result=points.map(p=>[...p]);closeView();done(result);});
  el('savedMapGps')?.addEventListener('click',()=>{
    if(!viewer?.pick)return;const current=viewer,b=el('savedMapGps');if(!navigator.geolocation){status.textContent=tr('GPS nepasiekiamas.');return;}
    b.disabled=true;navigator.geolocation.getCurrentPosition(({coords:c})=>{if(viewer!==current)return;b.disabled=false;center=[c.latitude,c.longitude];zoom=16;addPicked(center);status.textContent=tr('GPS tikslumas apie ')+Math.round(c.accuracy)+' m.';},()=>{if(viewer===current){b.disabled=false;status.textContent=tr('Nepavyko nustatyti GPS vietos.');}},{enableHighAccuracy:true,timeout:15000,maximumAge:0});
  });
  el('savedMapClose')?.addEventListener('click',closeView);
  viewDialog?.addEventListener('cancel',e=>{e.preventDefault();closeView();});
  viewDialog?.addEventListener('close',()=>{if(viewer&&!viewDialog.open)closeView();});
  function openThreadView(points,title){
    if(!openView(points,title))return false;
    viewer.threadOwned=true;return true;
  }
  // The standalone map borrows the existing panel. Its points are a separate
  // draft, restored on return to Events; there is never a second set of map IDs.
  function getWorkspacePoints(){return workspace?allPoints().map(p=>[...p]):[];}
  function openWorkspace(host,{points=[],onChange,onDone}={}){
    if(!host||typeof host.append!=='function')return false;
    if(workspace?.host===host){render();return true;}
    closeWorkspace();closeView();stop();
    const saved={selected:selected&&[...selected],extras:extras.map(p=>[...p]),input:input.value,
      center:[...center],zoom,best,showSnapshot,multi,inspectMode,basemap,orthoPeriod,inspected:inspected&&[...inspected],gpsStatus:gpsStatus.textContent};
    closeMap();cancelInfo();infoCard.hidden=true;
    const clean=(Array.isArray(points)?points:[]).filter(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180).slice(0,20).map(p=>[...p]);
    workspace={host,saved,onChange:typeof onChange==='function'?onChange:null,onDone:typeof onDone==='function'?onDone:null};
    selected=clean[0]||null;extras=clean.slice(1);input.value=selected?format(selected):'';best=null;
    // A new planning view starts on the ordinary map instead of inheriting an
    // incident's not-yet-loaded orthophoto. Keep that incident preference intact.
    basemap='street';orthoPeriod='recent';updateBasemap();
    host.append(panel);setInspectMode(true);el('incidentPointsDetails').open=false;
    el('mapDone').textContent=workspace.onDone?tr('Planuoti apžiūrą'):tr('Sumažinti žemėlapį');
    map.setAttribute('aria-label',tr('Miškų žemėlapis. Palieskite vietą informacijai. Įjunkite Taškai, kad pasirinktumėte apžiūros vietas.'));
    center=[55.2,24.0];zoom=8;openMapAt(null);if(clean.length)fitSaved(clean);
    status.textContent='';setSheetCollapsed(false);updatePoints();render();return true;
  }
  function closeWorkspace(){
    if(!workspace)return [];
    workspace.clearReports?.();
    const points=getWorkspacePoints(),saved=workspace.saved;workspace=null;stop();closeMap();cancelInfo();infoCard.hidden=true;
    mapHome.insertBefore(panel,el('forestInfoOutside'));
    selected=saved.selected;extras=saved.extras;input.value=saved.input;center=saved.center;zoom=saved.zoom;best=saved.best;showSnapshot=saved.showSnapshot;
    basemap=saved.basemap;orthoPeriod=saved.orthoPeriod;updateBasemap();
    setInspectMode(saved.inspectMode);multi=saved.multi;inspected=saved.inspected;cancelInfo();infoCard.hidden=true;
    gpsStatus.textContent=saved.gpsStatus;status.textContent='';el('incidentPointsDetails').open=false;
    el('mapDone').textContent=tr('Baigti');
    map.setAttribute('aria-label',tr('Įvykio vietos žemėlapis. Palieskite vietą informacijai. Įjunkite Taškai, kad pažymėtumėte įvykį. Rodyklės judina, plius ir minus keičia mastelį, Enter pasirenka centrą.'));
    updatePoints();return points;
  }
  return {reset,sync,stop,setReportSites,focusReportSites,stopLive,openView,openThreadView,openPicker,closeView,openWorkspace,closeWorkspace,getWorkspacePoints,hasDraft,
    isThreadView:()=>viewer?.threadOwned===true&&viewDialog.open,getExtra:()=>extras.map(p=>[...p])};
};

