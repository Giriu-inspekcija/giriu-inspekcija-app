import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const js=read('pilot/incident-location.js'),html=read('pilot/index.html'),sw=read('pilot/sw.js');
const ctx={URLSearchParams};
const helper=js.slice(js.indexOf('  function orthoImageUrl('),js.indexOf('  function frameCovers('));
vm.runInNewContext("const world=z=>256*2**z; const orthoService='https://www.geoportal.lt/mapproxy/rest/services/nzt_ort10lt_recent_wm/MapServer';"+helper+"; this.url=orthoImageUrl;",ctx);
test('ORT10LT uses correctly oriented EPSG:3857 bounds, not OSM XYZ numbers',()=>{
  const u=new URL(ctx.url(0,0,256,256,0));
  const b=u.searchParams.get('bbox').split(',').map(Number);
  assert.ok(Math.abs(b[0]+20037508.342789244)<1e-6);
  assert.ok(Math.abs(b[1]+20037508.342789244)<1e-6);
  assert.ok(Math.abs(b[2]-20037508.342789244)<1e-6);
  assert.ok(Math.abs(b[3]-20037508.342789244)<1e-6);
  assert.equal(u.searchParams.get('bboxSR'),'3857');
  assert.equal(u.searchParams.get('imageSR'),'3857');
  assert.equal(u.searchParams.get('size'),'256,256');
  assert.equal(new URL(ctx.url(0,0,8000,4000,16)).searchParams.get('size'),'4096,2048');
});
test('basemap switching keeps coordinates and is opt-in; failed imagery has a fallback',()=>{
  assert.doesNotThrow(()=>new Function(js));
  assert.match(html,/id="mapBasemap"[^>]+aria-pressed="false"/);
  assert.match(html,/id="mapBasemapStatus" role="status"/);
  assert.match(js,/let basemap='street'/);
  const toggle=js.slice(js.indexOf("orthoButton.addEventListener('click'"),js.indexOf('  let extras='));
  assert.match(toggle,/updateBasemap\(\);render\(\)/);
  assert.doesNotMatch(toggle,/selected\s*=|extras\s*=|input\.value\s*=|writePoint\(/);
  assert.match(js,/orthoPending===frame&&orthoKey===url/);
  assert.match(js,/if\(frameCovers\(orthoPending,view\)\|\|frameCovers\(orthoFailed,view\)\)return/);
  assert.match(js,/img.remove\(\);attempt\(index\+1\)/);
  assert.match(js,/if\(basemap==='street'\|\|!orthoReady\)/);
  assert.match(js,/tiles.prepend\(img\)/);
  assert.match(js,/frame.timeout=setTimeout\(fail,8000\)/);
  assert.match(js,/ORT10LT © NŽT prie AM/);
  assert.doesNotMatch(sw,/geoportal\.lt|MapServer\/export/);
  assert.match(sw,/gi-pilot-shell-\d+\.\d+\.\d+-source/);
});
// Only the dedicated integration PR requests public imagery, never GI case coordinates.
const sources=js.slice(js.indexOf('  const orthoService='),js.indexOf('  // Exact public sources already verified'));
const catalogue={URLSearchParams};
vm.runInNewContext("const world=z=>256*2**z;"+sources+helper+";this.periods=periods;this.urls=orthoCandidateUrls;",catalogue);
function publicFrame(period,z=15){
  const n=256*2**z,lon=24,lat=55.2,s=Math.sin(lat*Math.PI/180);
  const x=(lon+180)/360*n,y=(.5-Math.log((1+s)/(1-s))/(4*Math.PI))*n;
  return {left:x-128,top:y-128,w:256,h:256,z,period};
}
test('all nine periods have explicit official same-cycle alternatives; overzoom preserves bounds',()=>{
  const keys=['recent','2024-2026','2021-2023','2018-2020','2015-2017','2012-2013','2009-2010','2005-2006','1995-1999'];
  assert.deepEqual(Object.keys(catalogue.periods),keys);
  for(const period of keys){
    const urls=catalogue.urls(publicFrame(period));
    assert.ok(urls.length>=2);
    for(const value of urls){
      const u=new URL(value);assert.equal(u.hostname,'www.geoportal.lt');assert.equal(u.searchParams.get('imageSR'),'3857');
      if(period!=='recent')assert.ok(!/recent/i.test(u.pathname));
    }
  }
  assert.match(catalogue.periods['2024-2026'],/mapproxy\/nzt_ort10lt_2024_2026/);
  const frame=publicFrame('recent',19),u=new URL(catalogue.urls(frame)[0]),full=new URL(ctx.url(frame.left,frame.top,frame.w,frame.h,frame.z));
  assert.equal(u.searchParams.get('bbox'),full.searchParams.get('bbox'));
  assert.ok(Number(u.searchParams.get('size').split(',')[0])<256);
});
test('live Geoportal primary imagery for all nine periods and recent overzoom', {skip:!['feature/geoportal-ortofoto','fix/ortofoto-all-periods-20261211'].includes(process.env.GITHUB_HEAD_REF),timeout:35000},async()=>{
  const frames=[...Object.keys(catalogue.periods).map(p=>publicFrame(p)),publicFrame('recent',19)];
  const results=await Promise.allSettled(frames.map(async frame=>{
    // A blank primary HTTP 200 must block release rather than be mistaken for success.
    const url=catalogue.urls(frame)[0];
    const r=await fetch(url,{signal:AbortSignal.timeout(20000),headers:{Referer:'https://komanda.giriuinspekcija.lt/'}});
    assert.equal(r.status,200,frame.period);
    assert.match(r.headers.get('content-type')||'',/^image\/(jpeg|jpg)/i,frame.period);
    const b=new Uint8Array(await r.arrayBuffer());
    assert.ok(b.length>1800&&b[0]===255&&b[1]===216,frame.period+' must return a nontrivial JPEG');
  }));
  assert.deepEqual(results.filter(r=>r.status==='rejected').map(r=>String(r.reason)),[]);
});
 
test('buffered ortho remains aligned on pan and retains previous loaded image until replacement',()=>{
  const funcs=js.slice(js.indexOf('  function frameCovers('),js.indexOf('  function cancelOrthoPending('));
  const c={};vm.runInNewContext(funcs+';this.bounds=frameBounds;this.covers=frameCovers;this.position=positionOrtho;',c);
  const view={left:1000.25,top:2000.75,w:320,h:300,z:16,period:'recent'};
  const frame=c.bounds(view);frame.img={style:{}};
  assert.equal(c.covers(frame,view),true);
  assert.equal(c.covers(frame,{...view,left:view.left+40}),true);
  assert.equal(c.covers(frame,{...view,left:view.left+100}),false);
  assert.equal(c.covers(frame,{...view,z:17}),false);
  assert.equal(c.covers(frame,{...view,period:'2018-2020'}),false);
  c.position(frame,view);assert.equal(parseFloat(frame.img.style.left),frame.left-view.left);
  c.position(frame,{...view,left:view.left+40});assert.equal(parseFloat(frame.img.style.left),frame.left-view.left-40);
  c.position(frame,{...view,z:17,left:2*view.left,top:2*view.top});assert.equal(parseFloat(frame.img.style.width),2*frame.w);
  const render=js.slice(js.indexOf('  function renderOrtho('),js.indexOf('  function updateBasemap('));
  assert.doesNotMatch(render,/tiles\.replaceChildren/);
  assert.match(render,/img.style.visibility='hidden'/);
  assert.match(render,/img.style.visibility='visible';old\?\.img.remove\(\)/);
});
