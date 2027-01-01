import {test} from 'node:test'
import assert from 'node:assert/strict'
import {serve} from '../supabase/functions/gi-contracts/handler.mjs'
const env=key=>key==='SUPABASE_URL'?'https://example.invalid':'test-only'.repeat(7)
const ask=(body,headers={},transport=()=>{throw Error('offline')})=>serve(new Request('https://example.invalid',{method:'POST',headers,body:JSON.stringify(body)}),env,transport)
test('contract probe cannot authorize listing, opening, refreshing or another site',async()=>{
 const p={action:'probe',id:0}
 const {pass}=await (await ask(p)).json()
 assert.equal((await (await ask({...p,pass})).json()).valid,true)
 for(const action of ['list','open','refresh']){
  const id=action==='list'?0:5
  assert.equal((await (await ask({action,id,pass})).json()).valid,false)
  assert.equal((await ask({action,id})).status,401)
 }
 assert.equal((await ask(p,{origin:'https://example.invalid'})).status,403)
 assert.equal((await ask({action:'open',id:-1})).status,400)
 assert.equal((await (await ask({...p,pass:pass.slice(0,-2)+'xx'})).json()).valid,false)
})
test('unrelated active user cannot access director actions',async()=>{
 const r=await ask({action:'list',id:0},{authorization:'Bearer '+ 'x'.repeat(48)},async()=>Response.json({id:'other',email_confirmed_at:'2026-01-01'}))
 assert.equal(r.status,403)
})
