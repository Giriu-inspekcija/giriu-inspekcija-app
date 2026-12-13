import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const js=readFileSync(new URL('../pilot/incident-location.js',import.meta.url),'utf8');
const helper=js.slice(js.indexOf('  function vectorQueryUrl('),js.indexOf('  function featurePath('));
function harness(fetch){
  const c={URL,URLSearchParams,fetch};
  vm.runInNewContext('const world=z=>256*2**z;'+helper+';this.load=fetchStandFeatures;this.url=vectorQueryUrl;',c);
  return c;
}
const sample=(id,age=181)=>({id,properties:{AMZ:age},geometry:{type:'Polygon',coordinates:[]}});
const collection=(features,more)=>({type:'FeatureCollection',features,exceededTransferLimit:more});
const endpoint='https://www.geoportal.lt/mapproxy/vmt_mkd/MapServer/1/query';
test('forest age paging keeps all stands, stable ordering and one shared cancellation signal',async()=>{
  const offsets=[],controller=new AbortController();
  const c=harness(async (url,options)=>{
    assert.equal(options.signal,controller.signal);
    assert.equal(url.searchParams.get('orderByFields'),'OBJECTID ASC');
    assert.equal(url.searchParams.get('resultRecordCount'),'500');
    const offset=Number(url.searchParams.get('resultOffset'));offsets.push(offset);
    return {ok:true,json:async()=>offset===1000?collection([sample(1001)],false):
      collection(Array.from({length:500},(_,i)=>sample(offset+i+1)),true)};
  });
  const result=await c.load(endpoint,controller.signal);
  assert.deepEqual(offsets,[0,500,1000]);
  assert.equal(result.features.length,1001);
});
test('forest age layers reject a repeated page and accept an honestly empty result',async()=>{
  const c=harness(async()=>({ok:true,json:async()=>collection([sample(1)],true)}));
  await assert.rejects(c.load(endpoint),/Unstable MKD paging/);
  const empty=harness(async()=>({ok:true,json:async()=>collection([],false)}));
  assert.equal((await empty.load(endpoint)).features.length,0);
});
test('no geometry or coordinates are changed when an age layer zooms in from the overview',()=>{
  const selection=js.slice(js.indexOf("for(const k of Object.keys(layerDefs))el('layer-'+k).addEventListener('change'"),js.indexOf('  function changePermitFilter'));
  assert.match(selection,/old120.*old180.*zoom<12\)zoom=13/);
  assert.doesNotMatch(selection,/center\s*=|selected\s*=|input\.value\s*=/);
});
test('live MKD returns actual 120+ and 180+ geometries and respects the threshold', {skip:process.env.GITHUB_HEAD_REF!=='fix/ortofoto-all-periods-20261211',timeout:33000},async()=>{
  const c=harness(fetch);
  const fixtures=[120,180].map(age=>{
    const z=13,n=256*2**z,s=Math.sin(55.2*Math.PI/180);
    const x=204/360*n,y=(.5-Math.log((1+s)/(1-s))/(4*Math.PI))*n;
    return c.load(c.url(endpoint,'AMZ >= '+age,'AMZ,OBJECTID',x-640,y-500,1280,1000,z),AbortSignal.timeout(20000)).then(data=>{
      assert.ok(data.features.length>0, 'known public fixture '+age);
      assert.ok(data.features.every(f=>Number(f.properties?.AMZ)>=age && ['Polygon','MultiPolygon'].includes(f.geometry?.type)));
    });
  });
  await Promise.all(fixtures);
});
