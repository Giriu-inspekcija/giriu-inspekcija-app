import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const js=read('pilot/incident-location.js'),html=read('pilot/index.html');
const ctx={};
vm.runInNewContext(js.slice(js.indexOf('  function attribute('),js.indexOf('  function paintProtection('))+';this.describe=protectionText;',ctx);
test('protection entries show actual names and codes, not yes/no',()=>{
 assert.equal(ctx.describe('park',{pavadinimas:'Aukštaitijos nacionalinis parkas'}),'Aukštaitijos nacionalinis parkas');
 assert.equal(ctx.describe('reserve',{pavadinimas:'Draustinio pavadinimas'}),'Draustinio pavadinimas');
 assert.equal(ctx.describe('bast',{pavadinimas:'Miškas',bast_kodas:'LTTEST001'}),'Miškas · LTTEST001');
 assert.match(ctx.describe('kmb',{KMB_tip_kod:'A1',KMB_nr:'123'}),/A1.*123/);
 assert.match(ctx.describe('eb',{'BIGISDBAnketos.BuveinesTipas':'9010'}),/9010\*.*Vakarų taiga/);
 assert.equal(ctx.describe('municipal_reserve',{pavadinimas:'Savivaldybės bandymo draustinis'}),'Savivaldybės bandymo draustinis');
 assert.match(ctx.describe('stvk_habitat',{pavadinimas:'Registruota miško buveinė',buv_kodas:'9010',buv_tipas:6}),/9010\*.*Registruota miško buveinė.*Miškų buveinės/);
 assert.equal(ctx.describe('stvk_habitat',{pavadinimas:'Rūšies buveinė',buv_tipas:11,rusis:'1355'}),'Rūšies buveinė · Žinduolių buveinės · Rūšies kodas 1355');
 assert.equal(ctx.describe('stvk_habitat',{buv_tipas:999,rusis:'9999'}),'Buveinių grupės kodas 999 · Rūšies kodas 9999');
 assert.match(ctx.describe('kmb',{pot_KMB_tip_kod:'A1',KMB_kod:123}),/Potenciali KMB A1.*123/);
 assert.match(html,/id="forestProtectionDetails" hidden/);
 assert.match(js,/details.hidden=!lines.length&&!failed.length/);
 assert.match(js,/if\(infoKey!==key\|\|controller.signal.aborted\)return;\s*paintProtection/);
 assert.match(js,/void loadProtection\(p,controller,key\)/);
 assert.match(html,/Inventorizuotos EB buveinės savaime nepatvirtina apsaugos statuso/);
});
test('STVK layers use exact WFS intersection, declared fields and GeoJSON properties',async()=>{
 let request;
 const c={URLSearchParams,stvkWfsQuery:'https://www.geoportal.lt/mapproxy/vstt_stk',stvkRoot:'https://osp-sdg.stat.gov.lt/arcgis/rest/services/vstt_stvk/MapServer/',kmbQuery:'https://example.test/kmb',ebQuery:'https://example.test/eb',fetch:async(url,options)=>{
  request={url:new URL(url),options};
  return {ok:true,json:async()=>({type:'FeatureCollection',totalFeatures:1,features:[{properties:{pavadinimas:'Labanoro regioninis parkas',tipas:7}}]})};
 }};
 vm.runInNewContext(js.slice(js.indexOf('  const protectionDefs='),js.indexOf('  function attribute('))+js.slice(js.indexOf('  function wfsPointQueryUrl('),js.indexOf('  const infoCard='))+';this.query=queryProtection;this.defs=protectionDefs;',c);
 const park=c.defs.find(d=>d.kind==='regional_park');
 const rows=await c.query(park,[55.27,25.77]);
 assert.equal(rows[0].pavadinimas,'Labanoro regioninis parkas');
 assert.equal(request.url.searchParams.get('typeName'),'reg_parkai');
 assert.match(request.url.searchParams.get('filter'),/<ogc:Intersects>.*<gml:pos>55\.27 25\.77<\/gml:pos>/);
 assert.equal(request.options.credentials,'omit');
 assert.equal(request.url.searchParams.get('maxFeatures'),'20');
 const types=['savivaldybiu_draustiniai','kpfz_draustiniai','kpfz_rezervatai','eb_buveines'];
 for(const layer of types){
  const def=c.defs.find(d=>d.layer===layer);assert.ok(def,layer);
  const signal=new AbortController().signal;
  await c.query(def,[54.646,24.974],signal);
  assert.equal(request.url.searchParams.get('typeName'),layer);
  assert.match(request.url.searchParams.get('filter'),/<ogc:Intersects>.*<ogc:PropertyName>geometry<\/ogc:PropertyName>.*<gml:pos>54\.646 24\.974<\/gml:pos>/);
  assert.equal(request.url.searchParams.get('propertyName'),layer==='eb_buveines'?null:'id,pavadinimas,gkodas,reiksme');
  assert.equal(request.url.searchParams.get('maxFeatures'),layer==='eb_buveines'?'100':'20');
  assert.equal(request.options.signal,signal);
 }
 c.fetch=async()=>({ok:true,json:async()=>({features:[],totalFeatures:0})});
 for(const def of c.defs.filter(d=>d.format==='wfs'))assert.equal((await c.query(def,[0,0])).length,0);
 c.fetch=async()=>({ok:false,status:403});
 await assert.rejects(c.query(park,[55.27,25.77]),/HTTP 403/);
 c.fetch=async()=>({ok:true,json:async()=>({features:[{properties:{pavadinimas:'Viena'} }],totalFeatures:2})});
 await assert.rejects(c.query(park,[55.27,25.77]),/incomplete/);
 c.fetch=async()=>({ok:true,json:async()=>({features:Array.from({length:20},()=>({properties:{pavadinimas:'Viena'}}))})});
 await assert.rejects(c.query(park,[55.27,25.77]),/incomplete/);
 c.fetch=async()=>({ok:true,json:async()=>({features:[{}],numberMatched:1})});
 await assert.rejects(c.query(park,[55.27,25.77]),/properties missing/);
});
test('one stalled GIS source finishes as incomplete without hiding successful results or leaking stale points',async()=>{
 const timers=new Map();let sequence=0,painted=null;
 const c={AbortController,infoKey:'current',protectionDefs:[{kind:'ok'},{kind:'slow'}],
  setTimeout:(fn,delay)=>{assert.equal(delay,12000);timers.set(++sequence,fn);return sequence;},
  clearTimeout:id=>timers.delete(id),paintProtection:results=>{painted=results;},
  queryProtection:async(def,p,signal)=>{
   if(def.kind==='ok')return [{pavadinimas:'Gautas draustinis'}];
   return new Promise((resolve,reject)=>{
    if(signal.aborted)reject(new Error('aborted'));
    else signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
   });
  }};
 vm.runInNewContext(js.slice(js.indexOf('  async function loadProtection('),js.indexOf('  const groupDefs='))+';this.load=loadProtection;',c);
 const controller=new AbortController(),work=c.load([54.646,24.974],controller,'current');
 await Promise.resolve();
 for(const fire of [...timers.values()])fire();
 await work;
 assert.equal(controller.signal.aborted,false);
 assert.equal(painted[0][1].status,'fulfilled');
 assert.equal(painted[0][1].value[0].pavadinimas,'Gautas draustinis');
 assert.equal(painted[1][1].status,'rejected');
 assert.equal(timers.size,0);
 painted=null;
 const previous=new AbortController(),stale=c.load([54.646,24.974],previous,'current');
 previous.abort();await stale;
 assert.equal(painted,null);assert.equal(timers.size,0);
});
test('official STVK, KMB and EB polygon point sources are browser accessible', {skip:process.env.GITHUB_HEAD_REF!=='feature/protection-point-summary',timeout:90000},async()=>{
 const stvk='https://osp-sdg.stat.gov.lt/arcgis/rest/services/vstt_stvk/MapServer/';
 const geo='https://www.geoportal.lt/mapproxy/';
 const sources=[
 ['bast',stvk+'5'],['past',stvk+'14'],['park',stvk+'13'],['reserve',stvk+'6'],['strict',stvk+'15'],
 ['kmb',geo+'vmt_miskai/MapServer/3'],['eb',geo+'am_bigis_spalvotas/MapServer/2']];
 const origin='https://komanda.giriuinspekcija.lt';
 async function get(url){
   const r=await fetch(url,{headers:{Origin:origin},signal:AbortSignal.timeout(12000)});
   assert.equal(r.status,200,url);
   const cors=r.headers.get('access-control-allow-origin');
   assert.ok(cors==='*'||cors===origin,'Browser CORS: '+url+' '+cors);
   const d=await r.json();assert.ok(!d.error,url+' '+JSON.stringify(d.error));return d;
 }
 await Promise.all(sources.map(async([kind,base])=>{
   const m=await get(base+'?f=json');
   console.log('protection schema',kind,JSON.stringify(m.fields?.map(f=>({name:f.name,alias:f.alias,domain:f.domain}))));
   assert.ok(m.fields?.length,kind);
   const fields=kind==='eb'?'BIGISDBAnketos.BuveinesTipas':kind==='kmb'?'KMB_kod,KMB_tip_kod,pot_KMB_tip_kod':['bast','past'].includes(kind)?'pavadinimas,bast_kodas':'pavadinimas';
   const q=base+'/query?'+new URLSearchParams({f:'json',where:'1=1',geometry:'24.0,55.2',geometryType:'esriGeometryPoint',inSR:'4326',spatialRel:'esriSpatialRelIntersects',outFields:fields,returnGeometry:'false'});
   const d=await get(q);assert.ok(Array.isArray(d.features),kind);
   const sample=await get(base+'/query?'+new URLSearchParams({f:'json',where:'1=1',outFields:kind==='kmb'?'*':fields,returnGeometry:'false',resultRecordCount:'1'}));
   assert.ok(sample.features?.length,kind);
   const attrs=sample.features[0].attributes;
   assert.ok(fields.split(',').every(k=>Object.hasOwn(attrs,k)),kind+' '+JSON.stringify(attrs));
   console.log('protection sample',kind,JSON.stringify(attrs));
 }));
});

test('permit detail rows include verified type and dates; do not invent issue date',()=>{
 const c={Intl,Date};vm.runInNewContext(js.slice(js.indexOf('  function attribute('),js.indexOf('  function protectionText('))+js.slice(js.indexOf('  function permitDate('),js.indexOf('  function paintPermits('))+';this.facts=permitFacts;',c);
 const rows=Object.fromEntries(c.facts({id:123,kirtimo_rusis:'Plynasis',galioja_nuo:Date.UTC(2026,0,2),galioja_iki:Date.UTC(2026,11,31)}));
 assert.equal(rows['Nr.'],'123');assert.equal(rows['Kirtimo rūšis'],'Plynasis');assert.ok(rows['Galioja nuo']);assert.ok(rows['Galioja iki']);assert.equal(rows['Išduotas'],undefined);
 assert.match(html,/id="forestPermitDetails" hidden/);
 assert.match(js,/const filtered=rows\.filter\(row=>permitMatches\(row,permitFilter\)\)/);
 assert.match(js,/jei|tai neįrodo, kad leidimų nėra/);
 assert.match(html,/Istorinių leidimų aprėptis gali būti nepilna/);
});

