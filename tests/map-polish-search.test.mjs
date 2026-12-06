import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const js=read('pilot/incident-location.js'),html=read('pilot/index.html');
const snippet=(a,b)=>{const i=js.indexOf(a),j=js.indexOf(b,i+1);assert.ok(i>=0&&j>i);return js.slice(i,j);};
const tr=(text,params={})=>text.replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
const ctx={tr,locale:()=> 'lt-LT',URL,maxLat:85.05112878};
vm.runInNewContext(snippet('  function attribute(', '  function protectionText(')+snippet('  function searchCoordinates(', '  let placeAbort=')+';this.coords=searchCoordinates;this.convert=lksToWgs;this.places=placeResults;',ctx);
test('Google Maps decimal coordinates and full Google URL center parse locally',()=>{
 for(const value of ['(54.6872, 25.2797)','54.6872, 25.2797','54.6872 25.2797','54.6872;25.2797','https://www.google.com/maps/@54.6872,25.2797,17z','https://www.google.com/maps/search/?api=1&query=54.6872%2C25.2797']){
  assert.deepEqual(Array.from(ctx.coords(value)),[54.6872,25.2797]);
 }
 for(const value of ['91, 24','54, 181','Vilnius','https://example.com/@54.6872,25.2797','https://maps.app.goo.gl/test'])assert.equal(ctx.coords(value),null);
});
test('official LKS94 place results are transformed to WGS84, with validated reference points',()=>{
 const refs=[[582510.367297761,6061948.683017084,54.6872,25.2797],[493816.6406509557,6084718.139106567,54.8985,23.9036]];
 for(const [x,y,lat,lon] of refs){const p=ctx.convert(x,y);assert.ok(Math.abs(p[0]-lat)<1e-6);assert.ok(Math.abs(p[1]-lon)<1e-6);}
 assert.equal(ctx.convert(25.27,54.68),null);
 const results=ctx.places({hits:{hits:[{_source:{name:'Vilnius',subtype:'miestas',municipality:'Vilniaus m. sav.',locationx:refs[0][0],locationy:refs[0][1]}},{_source:{name:'Kaunas',subtype:'miestas',municipality:'Kauno m. sav.',LOCATIONX:'23.91138',LOCATIONY:'54.89519'}},{_source:{name:'Invalid',locationx:0,locationy:0}}]}});
 assert.equal(results.length,2);assert.match(results[0].label,/Vilnius.*miestas/);assert.deepEqual(Array.from(results[1].point),[54.89519,23.91138]);
 assert.throws(()=>ctx.places({error:'unavailable'}));
});
test('search navigates in inspection mode, never modifies recorded incident points',()=>{
 const go=snippet('  function goToSearchPoint(', '  async function searchMap(');
 assert.match(go,/setInspectMode\(true\)/);
 assert.doesNotMatch(go,/writePoint|selected\s*=|input\.value|extras\s*=/);
 assert.match(js,/credentials:'omit',referrerPolicy:'no-referrer'/);
 assert.match(html,/id="mapSearchToggle"/);
});
test('permit filter starts active and primary cutting emphasis excludes non-clearcut types',()=>{
 const c={};vm.runInNewContext(snippet('  function majorCut(', '  function permitFacts(')+';this.major=majorCut;',c);
 for(const kirtimo_rusis of ['Plynieji pagrindiniai','Plynas sanitarinis','Atvejiniai pagrindiniai'])assert.equal(c.major({kirtimo_rusis}),true);
 for(const kirtimo_rusis of ['Neplynieji','Atrankiniai','Retinimas','Einamieji',''])assert.equal(c.major({kirtimo_rusis}),false);
 assert.match(js,/permitFilter='active'/);
 assert.match(html,/<select id="mapPermitFilter"[^>]*><option value="active" selected[^>]*>/);
 assert.match(html,/id="forestPermitFilter"/);
 assert.match(js,/leid_busena,kirtimo_rusis/);
});
test('GIS frames remain geographically aligned through pan and zoom',()=>{
 const c={};vm.runInNewContext(snippet('  function positionOverlay(', '  function cancelOverlayPending(')+';this.position=positionOverlay;this.covers=overlayCovers;',c);
 const frame={left:100,top:200,w:400,h:400,z:16,node:{style:{}}};
 const view={left:150,top:260,w:300,h:300,z:16};
 assert.equal(c.covers(frame,view),true);
 assert.equal(c.covers(frame,{...view,left:250}),false);
 c.position(frame,view);assert.equal(frame.node.style.transform,'translate(-50px,-60px) scale(1)');
 c.position(frame,{...view,left:300,top:520,z:17});assert.equal(frame.node.style.transform,'translate(-100px,-120px) scale(2)');
 const render=snippet('  function renderOverlays(', '  function updateLayerButton(');
 assert.match(render,/overlayFrames\.get\(req\.id\)/);
 assert.match(render,/node\.style\.visibility='visible';old\?\.node\.remove\(\)/);
 assert.match(render,/batch\.controller\.abort\(\)/);
 assert.match(render,/else\{node\?\.remove\(\);failed\.push/);
 assert.doesNotMatch(render,/clearOverlays\(\);overlayKey/);
});
