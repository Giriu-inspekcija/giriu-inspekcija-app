import test from 'node:test';
import assert from 'node:assert/strict';
import {checkEvidence,evidenceInstructions,receiptViews} from '../supabase/functions/receipt-workspace/reading.mjs';
import * as reading from '../supabase/functions/receipt-workspace/reading.mjs';
import {createOpenAIReceiptScanner} from '../supabase/functions/receipt-scan/scan.mjs';
import {processReceiptInbox} from '../supabase/functions/receipt-workspace/inbox.mjs';
import {createHash} from 'node:crypto';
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

test('receipt instructions distinguish coded automotive LPG from other litre-denominated products',()=>{
  assert.match(evidenceInstructions,/LST589/);
  assert.match(evidenceInstructions,/EN 589/);
  assert.match(evidenceInstructions,/AdBlue and engine oil are not vehicle fuel/);
  assert.match(evidenceInstructions,/flag uncertainty/);
});
test('readable coded LPG retains supported data while a conflicting amount stays for review',()=>{
  const example={...fuel,receipt_on:'2026-10-28',amount_eur_cents:4347,fuel_litres:34.8,
    printed_date:'28.10.2026 16:14',printed_payable:'Mokėti\n43,47',printed_fuel:'LST589 5a\n1,249 X 34,800 l'};
  const approvedFields=checkEvidence(example);
  assert.deepEqual(approvedFields,{receipt_on:'2026-10-28',amount_eur_cents:4347,fuel_litres:34.8,category:'fuel',uncertainty:false});
  assert.equal(checkEvidence({...example,uncertainty:true}).uncertainty,true);
  assert.equal(checkEvidence({...example,printed_payable:'Mokėti 43,47\nTOTAL 55.00'}).amount_eur_cents,null);
  assert.equal(checkEvidence({...example,category:'non_fuel',fuel_litres:null}).category,'non_fuel');
});
test('payable evidence accepts grouped EU totals and adjacent lines but not VAT, refund or subtotal lookalikes',()=>{
  const example={...fuel,category:'non_fuel',amount_eur_cents:123456,fuel_litres:null,printed_fuel:null};
  for(const printed_payable of ['Bendra suma: 1\u202f234,56 EUR','Grand total EUR\n1234.56','Total to pay € 1234.56',
    'Iš viso: 1 234,56\nMokėti 1234.56']) {
    assert.equal(checkEvidence({...example,printed_payable}).amount_eur_cents,123456);
  }
  for(const printed_payable of ['Total VAT 1234.56','Total refund 1234.56','Mokėti 1 23 4,56','Mokėti 1234.56\nPVM 1234.56',
    'Mokėti 1234.56; kortelė 1234.56','Mokėti 1234.56\nIš viso 1235.56']) {
    assert.equal(checkEvidence({...example,printed_payable}).amount_eur_cents,null);
  }
});

test('scanner request and queue preserve the normal post and independent review paths',async()=>{
  const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const bytes=Uint8Array.of(137,80,78,71,13,10,26,10,0);
  const route={projectId:uid(1),ownerId:uid(2),routeKey:'test-route',registryId:'test-registry'};
  const job={status:'leased',id:uid(3),lease:uid(4),path:uid(5),project_id:route.projectId,owner_id:route.ownerId,
    route_key:route.routeKey,registry_id:route.registryId,kind:'fuel',mime:'image/png',allow_scan:true,
    sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length};
  const run=async(ocr,requiresReview=false)=>{
    const ops=[];
    const scan=createOpenAIReceiptScanner({apiKey:'synthetic-fixture-key',model:'synthetic-fixture-model',reading,
      fetchImpl:async(_url,request)=>{
        const body=JSON.parse(request.body);
        assert.match(body.instructions,/LST589/);
        assert.equal(body.store,false);
        assert.equal(body.input[0].content[0].type,'input_image');
        return Response.json({status:'completed',output:[{type:'message',role:'assistant',status:'completed',
          content:[{type:'output_text',text:JSON.stringify(ocr)}]}]});
      }});
    const result=await processReceiptInbox({route,scan,read:async()=>bytes,work:async(_r,_id,_lease,op,payload)=>{
      ops.push([op,payload]);
      return {claim:{...job,requires_review:requiresReview},verify:'verified',reserve:'reserved_batch',post:'posted',suggest:'review'}[op];
    }});
    assert.deepEqual(ops.map(([op])=>op),['claim','verify','reserve',result==='inbox_posted'?'post':'suggest']);
    return [result,ops.at(-1)];
  };
  const recognized={...fuel,currency:'EUR',receipt_on:'2026-10-28',amount_eur_cents:4347,fuel_litres:34.8,
    printed_date:'28.10.2026 16:14',printed_payable:'Mokėti\n43,47',printed_fuel:'LST589 5a\n1,249 X 34,800 l'};
  const [status,posted]=await run(recognized);
  assert.equal(status,'inbox_posted');
  assert.deepEqual(posted,['post',{category:'fuel',receipt_on:'2026-10-28',amount_eur_cents:4347,fuel_litres:34.8}]);
  const [guarded,review]=await run(recognized,true);
  assert.equal(guarded,'inbox_review');
  assert.equal(review[0],'suggest');
  const [mismatched,mismatch]=await run({...recognized,category:'non_fuel',fuel_litres:null});
  assert.equal(mismatched,'inbox_review');
  assert.equal(mismatch[1].reason,'classification');
  const [misread,badTotal]=await run({...recognized,printed_payable:'PVM 43,47'});
  assert.equal(misread,'inbox_review');
  assert.equal(badTotal[1].reason,'missing_amount');
});
