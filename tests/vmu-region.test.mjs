import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const js=readFileSync(new URL('../pilot/incident-location.js',import.meta.url),'utf8');
const start=js.indexOf('  function attribute('),end=js.indexOf('  function protectionText(');
assert.ok(start>=0&&end>start);
const tr=(text,params={})=>text.replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
const ctx={tr,locale:()=> 'lt-LT'};
vm.runInNewContext(js.slice(start,end)+';this.region=describeRegion;this.district=describeDistrict;this.compact=compactAdmin;this.contact=regionContact;this.contacts=vmuRegionalContacts;',ctx);
test('VMU regional division uses the official murp_pav field case-insensitively',()=>{
 assert.equal(ctx.region([{murp_kod:'58',murp_pav:'Ukmergės'}]),'Ukmergės regioninis padalinys');
 assert.equal(ctx.region([{murp_kod:14,murp_pav:'Panevėžio RP'}]),'Panevėžio regioninis padalinys');
 assert.equal(ctx.region([{MURP_KOD:'14',MURP_PAV:'Panevėžio RP'},{murp_pav:'Panevėžio RP'}]),'Panevėžio regioninis padalinys');
 assert.equal(ctx.region([{murp_pav:'Biržų RP'},{MURP_PAV:'Rokiškio RP'}]),'Biržų regioninis padalinys / Rokiškio regioninis padalinys');
 assert.equal(ctx.region([{pavadinimas:'Dubravos RP'}]),'Dubravos regioninis padalinys');
 assert.equal(ctx.region([{murp_kod:14,murp_pav:null}]),'RP kodas: 14');
 assert.equal(ctx.region([{OBJECTID:7}]),'Pavadinimas nepateiktas');
 assert.equal(ctx.region([]),'Nenustatyta');
 assert.match(js,/setInfo\('forestInfoRegion',describeRegion\(rows\)\)/);
 assert.match(js,/regionQuery,p,'\*',controller.signal/);
});
test('live public VMT regional boundary response contains a division name', {skip:process.env.GITHUB_HEAD_REF!=='fix/vmu-region-field-20261129',timeout:40000},async()=>{
 const base='https://www.geoportal.lt/mapproxy/vtpsi_vmt_valst_reiksmes_miskai/MapServer/1/query';
 // Two fixed public forest test points from the existing GIS regression suite; never user locations.
 for(const geometry of ['23.752473,55.069306','24.591938,55.147987']){
  const params=new URLSearchParams({f:'json',where:'1=1',geometry,geometryType:'esriGeometryPoint',inSR:'4326',spatialRel:'esriSpatialRelIntersects',outFields:'*',returnGeometry:'false'});
  const r=await fetch(base+'?'+params,{signal:AbortSignal.timeout(16000),headers:{Origin:'https://komanda.giriuinspekcija.lt'}});
  assert.equal(r.status,200);
  const cors=r.headers.get('access-control-allow-origin');
  assert.ok(cors==='*'||cors==='https://komanda.giriuinspekcija.lt','Browser CORS');
  const data=await r.json();
  assert.ok(!data.error,JSON.stringify(data.error));
  assert.ok(Array.isArray(data.features)&&data.features.length,'Expected public regional boundary');
  const rows=data.features.map(f=>f.attributes||{});
  const result=ctx.region(rows);
  console.log('VMU public fields:',Object.keys(rows[0]),'region:',result);
  assert.ok(!/^(Nenustatyta|Pavadinimas nepateiktas|RP kodas:)/.test(result),'Expected an actual division name');
 }
});

test('forestry district resolves names and codes separately from regional division',()=>{
 assert.equal(ctx.district([{pavadinimas:'Pašilės',gir_kod:'3',murp_kod:'58'}]),'Pašilės girininkija');
 assert.equal(ctx.district([{gir_pav:'Synthetic girininkija'}]),'Synthetic girininkija');
 assert.equal(ctx.district([{GIR_PAV:'Synthetic A'},{girininkija:'Synthetic B'}]),'Synthetic A girininkija / Synthetic B girininkija');
 assert.equal(ctx.district([{gir_kod:'14'}]),'Girininkijos kodas: 14');
 assert.equal(ctx.district([{murp_pav:'Not a district'}]),'Pavadinimas nepateiktas');
 assert.equal(ctx.district([]),'Nenustatyta');
 assert.match(js,/MapServer\/2\/query/);
 assert.match(js,/setInfo\('forestInfoDistrict',describeDistrict\(rows\)\)/);
 const html=readFileSync(new URL('../pilot/index.html',import.meta.url),'utf8');
 assert.match(html,/id="forestAdminLine"[^>]*aria-label="Regioninis padalinys ir girininkija"/);
 assert.doesNotMatch(html,/Girininkijos teritorija<\/dt>/);
});

test('compact and full administration labels remain unambiguous',()=>{
 const region=ctx.region([{murp_pav:'Ukmergės'}]);
 const district=ctx.district([{pavadinimas:'Pašilės'}]);
 assert.equal(ctx.compact(region,'region')+', '+ctx.compact(district,'district'),'Ukmergės RP, Pašilės girininkija');
 assert.equal(ctx.region([{murp_pav:'Ukmergės RP'},{murp_pav:'Ukmergės regioninis padalinys'}]),region);
 assert.equal(ctx.district([{pavadinimas:'Pašilės g-ja'}]),district);
 assert.equal(ctx.district([{pavadinimas:'Pašilės g-ija'}]),district);
 assert.equal(ctx.compact(ctx.region([]),'region'),'RP: nenustatyta');
 assert.equal(ctx.compact('Nepavyko patikrinti','district'),'Girininkija: nepavyko patikrinti');
 assert.equal(ctx.compact('Girininkijos kodas: 3','district'),'Girininkijos kodas: 3');
 assert.equal(ctx.compact(ctx.region([{murp_pav:'Biržų'},{murp_pav:'Rokiškio'}]),'region'),'Biržų RP / Rokiškio RP');
});

test('public regional heads require an exact verified region, including acting roles',()=>{
 assert.equal(ctx.contact('Ukmergės RP').head,'Virginijus Šalčiūnas');
 assert.equal(ctx.contact(' UKMERGĖS regioninis padalinys ').phone,'+370 686 81083');
 assert.equal(ctx.contact('Druskininkų').acting,true);
 assert.equal(ctx.contact('Joniškio RP'),null);
 assert.equal(ctx.contact('Ukmergės rajono'),null);
 assert.equal(ctx.contact('constructor'),null);
 for(const contact of Object.values(ctx.contacts)){
  assert.ok(contact.head.trim());
  assert.match(contact.phone.replace(/\s/g,''),/^\+370\d{8}$/);
 }
});

test('English administration labels retain exact region contacts and original place names',()=>{
 const dictionary=JSON.parse(readFileSync(new URL('../pilot/locales/en-helpers.json',import.meta.url),'utf8'));
 const en={tr:(text,params={})=>tr(dictionary[text]??text,params),locale:()=> 'en-GB'};
 vm.runInNewContext(js.slice(start,end)+';this.region=describeRegion;this.district=describeDistrict;this.compact=compactAdmin;this.contact=regionContact;',en);
 const region=en.region([{murp_pav:'Ukmergės RP'}]);
 const district=en.district([{pavadinimas:'Pašilės girininkija'}]);
 assert.equal(region,'Ukmergės regional division');
 assert.equal(district,'Pašilės forestry district');
 assert.equal(en.compact(region,'region'),'Ukmergės RP');
 assert.equal(en.compact(district,'district'),district);
 assert.equal(en.contact(region).head,ctx.contact('Ukmergės RP').head);
 assert.equal(en.compact(en.region([]),'region'),'RP: not determined');
 assert.equal(en.compact(en.tr('Nepavyko patikrinti'),'district'),'Forestry district: could not check');
 assert.equal(en.compact(en.district([{gir_kod:'14'}]),'district'),'Forestry district code: 14');
});

