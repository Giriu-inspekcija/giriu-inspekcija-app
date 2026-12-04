import test from 'node:test';
import assert from 'node:assert/strict';
import {checkEvidence,receiptViews} from '../supabase/functions/receipt-workspace/reading.mjs';
const fuel={receipt_on:'2025-11-18',amount_eur_cents:2976,fuel_litres:19.2,category:'fuel',uncertainty:false,
  printed_date:'2025-11-18 17:18:21',printed_payable:'Mokėti 29,76',printed_fuel:'1,550 X 19,200 l'};
test('printed date, payable and fuel multiplication must agree',()=>{
  const read=change=>checkEvidence({...fuel,...change});
  assert.equal(read({}).uncertainty,false);
  assert.equal(read({}).fuel_litres,19.2);
  assert.equal(read({printed_fuel:'19.200 l x 1.550'}).fuel_litres,19.2);
  assert.equal(read({printed_fuel:'1,650 X 19,200 l'}).uncertainty,true);
  assert.equal(read({receipt_on:'2025-10-18'}).receipt_on,null);
  assert.equal(read({printed_fuel:'pump 19'}).fuel_litres,null);
  assert.equal(read({printed_payable:'PVM 29,76'}).amount_eur_cents,null);
  assert.equal(read({category:'non_fuel',printed_fuel:null,fuel_litres:null}).amount_eur_cents,2976);
  assert.equal(Object.keys(read({})).some(k=>k.startsWith('printed_')),false);
});
test('payment labels and repeated matching totals preserve a legible amount without accepting tax rows',()=>{
  for(const printed_payable of ['Atsiskaitymo suma: 29,76 EUR','Mokėta banko kortele 29,76',
    'Mokėti 29,76\nIŠ VISO: 29,76 EUR','IŠ VISO:\u00a029,76 EUR']) {
    assert.equal(checkEvidence({...fuel,printed_payable}).amount_eur_cents,2976);
  }
  for(const printed_payable of ['PVM 29,76','Tarpinė suma: 29,76','Mokėti 29,76 PVM 5,17'])
    assert.equal(checkEvidence({...fuel,printed_payable}).amount_eur_cents,null);
});
test('sideways JPEG views share one unchanged image stream; ordinary inputs pass through',()=>{
  const bytes=Uint8Array.from([255,216,255,192,0,17,8,0,40,0,90,3,1,17,0,2,17,1,3,17,1,255,217]);
  const wrap=()=>receiptViews({bytes,mime:'image/jpeg'});
  const pdf=wrap();assert.equal(pdf.mime,'application/pdf');
  const buf=Buffer.from(pdf.bytes);assert.equal(buf.indexOf(bytes),buf.lastIndexOf(bytes));assert.ok(buf.indexOf(bytes)>0);
  assert.match(buf.toString('latin1'),/\/Count 2/);
  bytes[8]=100;assert.equal(wrap().bytes,bytes);
});
