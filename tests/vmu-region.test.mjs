import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const js=readFileSync(new URL('../pilot/incident-location.js',import.meta.url),'utf8');
const start=js.indexOf('  function attribute('),end=js.indexOf('  function protectionText(');
assert.ok(start>=0&&end>start);
const ctx={};
vm.runInNewContext(js.slice(start,end)+';this.region=describeRegion;this.district=describeDistrict;',ctx);
test('VMU regional division uses the official murp_pav field case-insensitively',()=>{
 assert.equal(ctx.region([{murp_kod:14,murp_pav:'Panevėžio RP'}]),'Panevėžio RP');
 assert.equal(ctx.region([{MURP_KOD:'14',MURP_PAV:'Panevėžio RP'},{murp_pav:'Panevėžio RP'}]),'Panevėžio RP');
 assert.equal(ctx.region([{murp_pav:'Biržų RP'},{MURP_PAV:'Rokiškio RP'}]),'Biržų RP / Rokiškio RP');
 assert.equal(ctx.region([{pavadinimas:'Dubravos RP'}]),'Dubravos RP');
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
 assert.equal(ctx.district([{gir_pav:'Synthetic girininkija'}]),'Synthetic girininkija');
 assert.equal(ctx.district([{GIR_PAV:'Synthetic A'},{girininkija:'Synthetic B'}]),'Synthetic A / Synthetic B');
 assert.equal(ctx.district([{gir_kod:'14'}]),'Girininkijos kodas: 14');
 assert.equal(ctx.district([{murp_pav:'Not a district'}]),'Pavadinimas nepateiktas');
 assert.equal(ctx.district([]),'Nenustatyta');
 assert.match(js,/MapServer\/2\/query/);
 assert.match(js,/setInfo\('forestInfoDistrict',describeDistrict\(rows\)\)/);
 const html=readFileSync(new URL('../pilot/index.html',import.meta.url),'utf8');
 assert.match(html,/Girininkijos teritorija<\/dt><dd id="forestInfoDistrict"/);
});
