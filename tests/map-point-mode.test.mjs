import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../pilot/incident-location.js',import.meta.url),'utf8');
const tr=(text,params={})=>text.replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
function code(start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a+1);
  assert.ok(a>=0&&b>a);return source.slice(a,b);
}

test('language reload guard detects point edits but not loaded locations or map viewing',()=>{
  const ctx={tr,input:{value:''},selected:null,extras:[],workspace:null,viewer:null,
    inspectMode:true,infoPoint:null,center:[55.2,24],zoom:8,status:{textContent:''},
    closeView(){ctx.viewer=null;},parse:value=>value?value.split(',').map(Number):null,
    updatePoints(){},showPointInfo(){},render(){},format:point=>point.join(', ')};
  vm.runInNewContext(code('  function incidentDraftSnapshot(', '  function shift(')+
    code('  function sync(', '  function closeMap(')+';this.hasDraft=hasDraft;this.sync=sync;',ctx);
  assert.equal(ctx.hasDraft(),false);
  ctx.input.value='55,24';ctx.sync();
  assert.equal(ctx.hasDraft(),true,'a user/programmatic first point is an unsaved draft');
  ctx.sync([[55.1,24.1]]);
  assert.equal(ctx.hasDraft(),false,'explicitly loaded saved coordinates establish the baseline');
  ctx.extras.push([55.2,24.2]);
  assert.equal(ctx.hasDraft(),true,'additional points are covered even without input events');
  ctx.extras.pop();
  const saved={input:ctx.input.value,selected:[...ctx.selected],extras:ctx.extras.map(point=>[...point])};
  ctx.workspace={saved};ctx.input.value='54,23';ctx.selected=[54,23];ctx.extras=[];
  assert.equal(ctx.hasDraft(),false,'borrowed workspace coordinates are checked by the workspace owner');
  ctx.workspace.saved.extras.push([55.3,24.3]);
  assert.equal(ctx.hasDraft(),true,'an incident draft remains guarded behind a borrowed panel');
  ctx.workspace.saved.extras.pop();
  ctx.viewer={points:[[54,23]],pick:false};
  assert.equal(ctx.hasDraft(),false,'viewing saved points does not create a draft');
  ctx.viewer={points:[[54,23]],pick:true,initialPoints:JSON.stringify([[54,23]])};
  assert.equal(ctx.hasDraft(),false,'opening a picker does not create a draft');
  ctx.viewer.points.push([54.1,23.1]);
  assert.equal(ctx.hasDraft(),true,'new picker points remain unsaved until applied');
  ctx.viewer.points.pop();
  assert.equal(ctx.hasDraft(),false,'reverting all picker changes clears the draft');
});

test('map inspection preserves a draft until Points is explicitly enabled, then appends',()=>{
  const handlers=new Map(),elements=new Map(),points=[[55,24]],inspections=[];
  const el=id=>{
    if(!elements.has(id))elements.set(id,{hidden:false,open:false,attributes:{},setAttribute(key,value){this.attributes[key]=value;},addEventListener(kind,handler){handlers.set(id+':'+kind,handler);}});
    return elements.get(id);
  };
  const ctx={tr,el,viewer:null,inspectMode:false,multi:false,inspected:null,selected:points[0],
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
  assert.equal(el('incidentPointsDetails').open,false,'point entry must not expand the coordinate list over forest information');
  handlers.get('mapPointMode:click')();ctx.choosePoint([55.3,24.3]);
  assert.deepEqual(points,[[55,24],[55.2,24.2]],'turning Points off restores inspection');
  assert.equal(ctx.inspectMode,true);
  ctx.inspectMode=false;ctx.choosePoint([55.4,24.4]);
  assert.equal(points.length,2,'a stale inspect flag alone must not grant editing mode');
});

test('standalone map borrows one panel and restores the existing incident draft',()=>{
  const elements=new Map();
  const el=id=>{
    if(!elements.has(id))elements.set(id,{id,hidden:false,open:true,textContent:'',attributes:{},
      setAttribute(k,v){this.attributes[k]=v;},append(node){node.parent=this;},insertBefore(node){node.parent=this;}});
    return elements.get(id);
  };
  const panel=el('panel'),mapHome=el('home'),host=el('workspace'),input={value:'55.100, 24.100'},changes=[];
  panel.parent=mapHome;
  const ctx={tr,el,panel,mapHome,input,map:el('map'),infoCard:{hidden:false},selected:[55.1,24.1],extras:[[55.2,24.2]],
    center:[55.15,24.15],zoom:13,showSnapshot:true,best:{point:[55.16,24.16],accuracy:12},multi:true,inspectMode:false,inspected:[55.17,24.17],workspace:null,
    basemap:'ortho',orthoPeriod:'2021-2023',updateBasemap(){},
    gpsStatus:{textContent:'Existing incident GPS'},status:{textContent:''},closeView(){},stop(){},cancelInfo(){},
    render(){},setSheetCollapsed(){},closeMap(){panel.hidden=true;},setInspectMode(on){ctx.multi=!on;ctx.inspectMode=on;},
    openMapAt(){panel.hidden=false;},fitSaved(){},format:p=>p.join(', '),
    allPoints:()=>ctx.selected?[ctx.selected,...ctx.extras]:[],
    updatePoints(){ctx.workspace?.onChange?.(ctx.allPoints().map(p=>[...p]));}};
  vm.runInNewContext(code('  function getWorkspacePoints(', '  return {reset,')+
    ';this.open=openWorkspace;this.close=closeWorkspace;this.points=getWorkspacePoints;',ctx);
  const plain=value=>JSON.parse(JSON.stringify(value));
  assert.equal(ctx.open(host,{points:[[54.8,23.9]],onChange:p=>changes.push(plain(p))}),true);
  assert.equal(panel.parent,host);
  assert.equal(panel.hidden,false);
  assert.equal(ctx.multi,false,'a fresh workspace begins in information mode');
  assert.equal(ctx.basemap,'street','new planning must not inherit an unloaded incident orthophoto');
  assert.equal(ctx.orthoPeriod,'recent');
  assert.equal(el('incidentPointsDetails').open,false);
  const snapshot=ctx.points();snapshot[0][0]=0;
  assert.deepEqual(plain(ctx.points()),[[54.8,23.9]],'consumer changes cannot alter the map draft');
  ctx.extras.push([54.9,24]);ctx.updatePoints();
  ctx.basemap='ortho';ctx.orthoPeriod='2018-2020';
  assert.deepEqual(changes.at(-1),[[54.8,23.9],[54.9,24]]);
  assert.deepEqual(plain(ctx.close()),[[54.8,23.9],[54.9,24]]);
  assert.equal(panel.parent,mapHome);
  assert.equal(panel.hidden,true);
  assert.equal(input.value,'55.100, 24.100');
  assert.deepEqual(plain(ctx.allPoints()),[[55.1,24.1],[55.2,24.2]]);
  assert.equal(ctx.gpsStatus.textContent,'Existing incident GPS');
  assert.equal(ctx.zoom,13);
  assert.equal(ctx.basemap,'ortho');
  assert.equal(ctx.orthoPeriod,'2021-2023','the incident keeps its own selected orthophoto cycle');
  assert.equal(ctx.multi,true);
  assert.equal(ctx.inspectMode,false);
  assert.deepEqual(plain(ctx.inspected),[55.17,24.17]);
  assert.deepEqual(plain(ctx.points()),[]);
  assert.deepEqual(plain(ctx.close()),[],'repeated cleanup does not erase the incident draft');
});

test('verified empty permit filters hide the warning card but failures and changed filters remain visible',()=>{
  const elements=new Map();
  const make=()=>({hidden:false,textContent:'',children:[],append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;}});
  const el=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id);};
  const ctx={tr,el,document:{createElement:make},permitRows:[],permitFailed:false,permitFilter:'active',
    permitMatches:(r,f)=>f==='all'||r.state===f,permitPreview:r=>r.id,permitFacts:r=>[['Nr.',r.id]],majorCut:()=>false};
  vm.runInNewContext(code('  function paintPermits(', '  function describeStand(')+
    ';this.paint=paintPermits;',ctx);
  ctx.paint([]);assert.equal(el('forestPermitDetails').hidden,true);
  ctx.paint([],true);assert.equal(el('forestPermitDetails').hidden,false);
  assert.match(el('forestPermitList').textContent,/Nepavyko patikrinti/);
  ctx.paint([{id:'Old permit',state:'expired'}]);assert.equal(el('forestPermitDetails').hidden,true);
  ctx.permitFilter='all';ctx.paint(ctx.permitRows);
  assert.equal(el('forestPermitDetails').hidden,false);
  assert.equal(el('forestPermitList').children.length,1);
  ctx.paint([]);assert.equal(el('forestPermitDetails').hidden,true,'moving to a verified empty point clears the prior card');
});

test('protection results hide a verified empty card and preserve failed-source status',()=>{
  const elements=new Map();
  const make=()=>({hidden:false,textContent:'',children:[],append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;}});
  const el=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id);};
  const ctx={tr,el,document:{createElement:make},setInfo:(id,value)=>{el(id).textContent=value;},protectionText:(_kind,row)=>row.label||''};
  vm.runInNewContext(code('  function paintProtection(', '  async function loadProtection(')+';this.paint=paintProtection;',ctx);
  const def={kind:'stvk_habitat',label:'STVK buveinė'};
  ctx.paint([[def,{status:'fulfilled',value:[{}]}]]);
  assert.equal(el('forestProtectionDetails').hidden,true,'a metadata-only WMS feature must not create an empty finding');
  ctx.paint([[def,{status:'rejected',reason:'Network error'}]]);
  assert.equal(el('forestProtectionDetails').hidden,false);
  assert.match(el('forestProtectionStatus').textContent,/Nepavyko patikrinti: STVK buveinė/);
  ctx.paint([[def,{status:'fulfilled',value:[{label:'Registruota buveinė'}]}]]);
  assert.equal(el('forestProtectionList').children.length,1);
  ctx.paint([[def,{status:'fulfilled',value:[]}]]);
  assert.equal(el('forestProtectionDetails').hidden,true);
  assert.equal(el('forestProtectionList').children.length,0);
});

test('provider legends select exact layers and accept bounded PNG symbols only',()=>{
  const ctx={tr};vm.runInNewContext(code('  function legendSymbols(', '  async function loadLayerLegend(')+';this.symbols=legendSymbols;',ctx);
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
