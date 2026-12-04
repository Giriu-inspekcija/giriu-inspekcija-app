// Wrap a sideways JPEG once, preserving its pixels. The two page transforms
// expose both reading directions without trusting EXIF or re-encoding text.
export function receiptViews({mime,bytes}){
  if(mime!=='image/jpeg'||bytes[0]!==255||bytes[1]!==216)return {mime,bytes};
  for(let i=2;i+10<bytes.length && bytes[i]===255;){
    const marker=bytes[i+1], length=bytes[i+2]*256+bytes[i+3];
    if(marker===218||length<2||i+2+length>bytes.length)break;
    if([192,193,194].includes(marker)){
      const h=bytes[i+5]*256+bytes[i+6], w=bytes[i+7]*256+bytes[i+8], channels=bytes[i+9];
      if(w<=h||!h||bytes[i+4]!==8||![1,3].includes(channels))break;
      const scale=720/w, pw=(h*scale).toFixed(4), ph=720;
      const parts=[], offsets=[0], encoder=new TextEncoder();let size=0;
      function append(data){const part=typeof data==='string'?encoder.encode(data):data;parts.push(part);size+=part.length;}
      function obj(n,body){offsets[n]=size;append(n+' 0 obj\n');for(const part of body)append(part);append('\nendobj\n');}
      append('%PDF-1.4\n');
      obj(1,['<< /Type /Catalog /Pages 2 0 R >>']);
      obj(2,['<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>']);
      for(const n of [3,4])obj(n,[`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im 5 0 R >> >> /Contents ${n+3} 0 R >>`]);
      obj(5,[`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /${channels===3?'DeviceRGB':'DeviceGray'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`,bytes,'\nendstream']);
      for(const [n,matrix] of [[6,`0 ${ph} -${pw} 0 ${pw} 0`],[7,`0 -${ph} ${pw} 0 0 ${ph}`]]){
        const body='q '+matrix+' cm /Im Do Q\n';
        obj(n,[`<< /Length ${body.length} >>\nstream\n`,body,'endstream']);
      }
      const xref=size;
      append('xref\n0 8\n0000000000 65535 f \n');
      for(const offset of offsets.slice(1))append(String(offset).padStart(10,'0')+' 00000 n \n');
      append(`trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
      const pdf=new Uint8Array(size);let offset=0;
      for(const part of parts){pdf.set(part,offset);offset+=part.length;}
      return {mime:'application/pdf',bytes:pdf};
    }
    i+=length+2;
  }
  return {mime,bytes};
}

export const evidenceFields=Object.fromEntries(['printed_date','printed_payable','printed_fuel'].map(key=>[key,{type:['string','null']}]));
export const evidenceInstructions=' Read the receipt upright. If supplied with rotated views, they are the same receipt: use the upright view. First transcribe exact short printed lines for the transaction date, final payable amount with its label (for example Mokėti, Iš viso, or Atsiskaitymo suma), and the fuel multiplication with its units. Use the single final amount line, excluding unrelated tax rows and card transaction numbers. Repeated matching receipt and card-payment totals are the same transaction, not extra purchases. Use null if absent. Never substitute VAT, subtotal, change, receipt numbers or a guessed reading. Compare every normalized field to those printed lines. If mixed items, discounts or ambiguous print prevent reconciliation, flag uncertainty. Fuel litres are optional; leave them null when absent without guessing.';

export function checkEvidence(result){
  if(!result||typeof result!=='object')return null;
  const {printed_date,printed_payable,printed_fuel,...data}=result;
  const line=v=>typeof v==='string'&&v.length<=160?v.trim():'';
  const date=line(printed_date).match(/\b(\d{4})[-./](\d{2})[-./](\d{2})\b|\b(\d{2})[-./](\d{2})[-./](\d{4})\b/);
  const iso=date&&(date[1]?[date[1],date[2],date[3]]:[date[6],date[5],date[4]]).join('-');
  const payable=line(printed_payable).replace(/\u00a0/g,' ');
  const values=payable.match(/(?<![\d.,])\d+[.,]\d{2}(?![\d.,])/g)||[];
  if(!iso||iso!==data.receipt_on)data.receipt_on=null;
  const totals=new Set(values.map(value=>Number(value.replace(/[,.]/,''))));
  if(!/^(?:mokėti|moketi|moketina|mokėtina(?: suma)?|iš viso(?: mokėti)?|is viso(?: moketi)?|suma mokėti|atsiskaitymo suma|mokėta banko kortele|mokėta banko kortelė|total(?: due)?|amount due)\s*[:\s]/iu.test(payable)||
    totals.size!==1||!totals.has(data.amount_eur_cents))data.amount_eur_cents=null;
  if(data.category==='fuel'){
    const fuel=line(printed_fuel).replaceAll(',','.');
    const first=fuel.match(/(?:^|\s)(\d+(?:\.\d{1,3})?)\s*(?:€\/l|EUR\/l)?\s*[x×*]\s*(\d+(?:\.\d{1,3})?)\s*l\b/i);
    const second=fuel.match(/(?:^|\s)(\d+(?:\.\d{1,3})?)\s*l\s*[x×*]\s*(\d+(?:\.\d{1,3})?)(?![\d.])/i);
    const price=Number(first?.[1]??second?.[2]), litres=Number(first?.[2]??second?.[1]);
    if(!price||litres!==data.fuel_litres)data.fuel_litres=null;
    else if(data.amount_eur_cents!==null && Math.round(price*litres*100)!==data.amount_eur_cents)data.uncertainty=true;
  }
  return data;
}
