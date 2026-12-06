import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../pilot/team-thread.js',import.meta.url),'utf8');
const code=source.slice(source.indexOf('  function historyItems(items){'),source.indexOf('  async function open('));
const html=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tr=(text,params={})=>text.replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
const render=vm.runInNewContext(code+'\n({historyItems,contributionLabel,coordinateLine,pointFromNote})',{tr,html,when:()=> '17:15',entryName:{help:'Prisijungė padėti'}});
test('history entry is collapsed, includes actor and timestamp; content safely escaped',()=>{
  const result=render.historyItems([{label:'Vilija · Papildė informaciją',at:0,body:'<script>test</script>'}]);
  assert.match(result,/<details class="thread-history-entry"><summary><b>Vilija · Papildė informaciją<\/b><time class="small">17:15<\/time><\/summary>/);
  assert.match(result,/&lt;script&gt;test&lt;\/script&gt;/);
  assert.doesNotMatch(result,/<details[^>]*\bopen\b|<script>/);
});
test('document/photo contribution is distinguished and attachment remains clickable',()=>{
  assert.equal(render.contributionLabel({kind:'note',attachment:'x.pdf',filename:'Leidimas.PDF'}),'Pridėjo dokumentą');
  assert.equal(render.contributionLabel({kind:'note',attachment:'x.jpg',filename:'Vieta.jpg'}),'Pridėjo nuotrauką');
  assert.equal(render.contributionLabel({kind:'note',body:'Papildymas'}),'Papildė informaciją');
  assert.equal(render.contributionLabel({kind:'help'}),'Prisijungė padėti');
  assert.match(render.historyItems([{label:'Pridėjo dokumentą',at:0,file:'x.pdf',name:'Leidimas.pdf'}]),/data-file="x.pdf">Leidimas.pdf/);
});
test('events without body stay compact; existing actor name is used',()=>{
  assert.doesNotMatch(render.historyItems([{label:'Pradėta patikra',at:0}]),/<details/);
  assert.match(source,/e\.actor_name.*contributionLabel\(e\)/);
  assert.match(source,/history\.slice\(0,5\)/);
});

test('point contribution validates range, is append-only note, and displays a specific label',()=>{
  assert.equal(render.coordinateLine('54.125','25.125'),'Koordinatės: 54.125000, 25.125000');
  assert.equal(render.coordinateLine('','25'),null);
  assert.equal(render.coordinateLine('91','25'),null);
  assert.equal(render.coordinateLine('54','181'),null);
  assert.equal(render.pointFromNote('Koordinatės: 54.125000, 25.125000\nStebėjimas'),'54.125000, 25.125000');
  assert.equal(render.pointFromNote('Koordinatės: 91.000000, 25.125000'),null);
  assert.equal(render.contributionLabel({kind:'note',incident_id:'demo',body:'Koordinatės: 54.125000, 25.125000'}),'Pridėjo koordinates');
});
