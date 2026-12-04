import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';

test('scoped cases and main PWA scripts parse as classic browser scripts',()=>{
  for(const filename of ['pilot/scoped-cases.js','pilot/app.js']){
    assert.doesNotThrow(()=>new Script(readFileSync(new URL('../'+filename,import.meta.url),'utf8'),{filename}));
  }
});
test('missing scoped cases module fails closed without preventing login',()=>{
  const app=readFileSync(new URL('../pilot/app.js',import.meta.url),'utf8');
  assert.match(app,/typeof window\.giRealCases==='function'/);
  assert.match(app,/gate:async\(\)=>false/);
  assert.match(app,/\$\('realCasesNav'\)\.hidden=!\(await realCases\.gate\(\)\)/);
});

test('prototype SQL has intact dollar-quoted function bodies',()=>{
 const sql=readFileSync(new URL('../tests/acceptance/real_case_prototype.sql',import.meta.url),'utf8');
 assert.doesNotMatch(sql,/\bAS \$(?=\s|;|$)/m);
 assert.doesNotMatch(sql,/^\s*\$;\s*$/m);
 assert.equal((sql.match(/\$\$/g)||[]).length%2,0);
});

test('receipt screen recovery preserves file input while editing and fails closed on access errors',()=>{
 const ui=readFileSync(new URL('../pilot/scoped-cases.js',import.meta.url),'utf8');
 const app=readFileSync(new URL('../pilot/app.js',import.meta.url),'utf8');
 const html=readFileSync(new URL('../pilot/index.html',import.meta.url),'utf8');
 assert.match(html,/id="workspaceRetry"[^>]*hidden/);
 assert.match(app,/catch\(error\)\{state=\{error\};\}/);
 assert.match(app,/\$\('workspace'\)\.hidden=true;\s+navigation\.clear\(\);closeMapWorkspace\(\);\s+savedMapSeq/);
 assert.match(app,/activePanel==='realCases'&&realCases.hasDraft\?\.\(\)/);
 assert.match(ui,/reader\.readAsArrayBuffer\(file\)/);
 assert.match(ui,/\[data-receipt-intake\]\[data-active-draft\]/);
 assert.match(ui,/retryRoute\.hidden=false/);
 assert.match(ui,/className:'card expense-review'/);
 assert.match(ui,/navigationLabel:\(\)=>navLabel/);
});
