import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../pilot/incident-location.js',import.meta.url),'utf8');
function code(start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a+1);
  assert.ok(a>=0&&b>a);return source.slice(a,b);
}

test('map inspection preserves a draft until Points is explicitly enabled, then appends',()=>{
  const handlers=new Map(),elements=new Map(),points=[[55,24]],inspections=[];
  const el=id=>{
    if(!elements.has(id))elements.set(id,{hidden:false,open:false,attributes:{},setAttribute(key,value){this.attributes[key]=value;},addEventListener(kind,handler){handlers.set(id+':'+kind,handler);}});
    return elements.get(id);
  };
  const ctx={el,viewer:null,inspectMode:false,multi:false,inspected:null,selected:points[0],
    infoButton:el('mapInspect'),status:{textContent:''},gpsStatus:{textContent:''},basemap:'street',orthoReady:true,
    showPointInfo:p=>inspections.push(p),render(){},updatePoints(){},stop(){},
    allPoints:()=>points,writePoint(p,index){points[index]=p;}};
  vm.runInNewContext(code('  function setInspectMode(', '  function setInfo(')+
    code('  function chooseIndex(', '  const format=')+
    code('  function choose(p)', '  function sync(')+
    code("  el('mapPointMode').addEventListener(", "  el('mapAddGps').addEventListener(")+
    ';this.choosePoint=choose;this.inspect=setInspectMode;',ctx);

  ctx.inspect(true);ctx.choosePoint([55.1,24.1]);
  assert.deepEqual(points,[[55,24]],'opening and tapping the map must not replace the first point');
  assert.deepEqual(inspections.at(-1),[55.1,24.1]);
  handlers.get('mapPointMode:click')();ctx.choosePoint([55.2,24.2]);
  assert.deepEqual(points,[[55,24],[55.2,24.2]]);
  assert.equal(el('incidentPointsDetails').open,true);
  handlers.get('mapPointMode:click')();ctx.choosePoint([55.3,24.3]);
  assert.deepEqual(points,[[55,24],[55.2,24.2]],'turning Points off restores inspection');
  assert.equal(ctx.inspectMode,true);
  ctx.inspectMode=false;ctx.choosePoint([55.4,24.4]);
  assert.equal(points.length,2,'a stale inspect flag alone must not grant editing mode');
});

test('provider legends select exact layers and accept bounded PNG symbols only',()=>{
  const ctx={};vm.runInNewContext(code('  function legendSymbols(', '  async function loadLayerLegend(')+';this.symbols=legendSymbols;',ctx);
  const png={label:'Tikras žymėjimas',contentType:'image/png',imageData:'aGVsbG8='};
  const data={layers:[{layerId:1,layerName:'Pirmas',legend:[png]},
    {layerId:3,layerName:'KMB',legend:[{...png,label:''},
      {...png,contentType:'image/svg+xml'}, {...png,imageData:'https://example.invalid/symbol'},
      {...png,imageData:'a'.repeat(100001)}]}]};
  const symbols=ctx.symbols(data,[3]);
  assert.equal(symbols.length,1);
  assert.equal(symbols[0].label,'KMB');
  assert.equal(symbols[0].src,'data:image/png;base64,aGVsbG8=');
  assert.equal(ctx.symbols(data,[]).length,2);
  assert.throws(()=>ctx.symbols(data,[8]));
  assert.throws(()=>ctx.symbols({error:{code:403}},[]));
});
