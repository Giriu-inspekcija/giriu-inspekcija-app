import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../pilot/scoped-cases.js',import.meta.url),'utf8');
const signature=new Function(source.slice(source.indexOf('  function evidenceSignature('),source.indexOf('  async function checkEvidence('))+';return evidenceSignature;')();
const bytes=s=>new Uint8Array(Buffer.from(s));
test('reject spoofed MIME, empty and truncated signatures',()=>{
 for(const type of ['image/jpeg','image/png','image/webp','application/pdf']){
   assert.equal(signature(bytes('<html>fake content</html>'),type),false);
   assert.equal(signature(new Uint8Array(),type),false);
 }
 assert.equal(signature(bytes('%PDF-1.4\nsynthetic'), 'application/pdf'),false);
 assert.equal(signature(bytes('%PDF-1.4\nsynthetic\n%%EOF\n'), 'application/pdf'),true);
 const png=new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64'));
 assert.equal(signature(png,'image/png'),true);
 assert.equal(signature(png,'image/jpeg'),false);
 assert.equal(signature(png.slice(0,-8),'image/png'),false);
});

test('reject PNG markers with invalid IHDR or IEND lengths',()=>{
 const png=bytes(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64'));
 assert.equal(signature(png,'image/png'),true);
 for(const [offset,value] of [[11,12],[png.length-9,1]]){
   const malformed=png.slice();
   malformed[offset]=value;
   assert.equal(signature(malformed,'image/png'),false);
 }
 assert.equal(signature(bytes(Buffer.concat([png.slice(0,16),png.slice(-12)])),'image/png'),false);
});
