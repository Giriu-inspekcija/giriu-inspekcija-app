import test from "node:test";
import assert from "node:assert/strict";
import {createHash, webcrypto} from "node:crypto";

function fixture({myDrive=false}={}) {
  const providerDrive=myDrive?null:'fake-drive';
  const folderMime = "application/vnd.google-apps.folder";
  const original = Buffer.concat([Buffer.from('%PDF-1.4\n'),Buffer.from([0,255]),Buffer.from('\n%%EOF\n')]);
  const state = {drive:providerDrive, loseUpload:false, reads:0, calls:0, uploads:0, folderWrites:0};
  const folder = (id,name,parent,driveId=providerDrive) => ({id,name,parents:parent ? [parent] : [],driveId,mimeType:folderMime,trashed:false});
  const files = new Map([["fake-root",folder("fake-root","Root")],["fake-year",folder("fake-year"," 2025\u00a0  m. ","fake-root")]]);
  const media = new Map();
  const reservations = new Map();
  let sequence = 0;
  const receipt = {
    expenseId:"synthetic-expense", confirmedReceiptDate:"2025-03-01", journeyDate:"2025-02-28",
    mimeType:"application/pdf", size:original.length,
    sha256:createHash("sha256").update(original).digest("hex"),
    readOriginal:async()=>{state.reads++; return original;}
  };
  const deps = {
    driveId:providerDrive, rootId:"fake-root", crypto:webcrypto,
    loadAuthorizedReceipt:async id=>id === receipt.expenseId ? receipt : null,
    reserveDriveId:async(key,binding,generate)=>{
      if (!reservations.has(key)) {
        const id = await generate();
        if (!reservations.has(key)) reservations.set(key,{id,binding});
      }
      return reservations.get(key);
    },
    transport:async(raw, init)=>{
      state.calls++;
      const {origin,pathname,searchParams:q} = new URL(raw);
      assert.equal(origin,"https://www.googleapis.com");
      assert.equal(init.redirect,"error");
      if (pathname === "/drive/v3/drives/fake-drive") return Response.json({id:state.drive});
      if (pathname === "/drive/v3/files/generateIds") return Response.json({ids:[`fake-generated-${++sequence}`]});
      assert.equal(q.get("supportsAllDrives"),"true");
      if (pathname === "/drive/v3/files" && init.method !== "POST") {
        assert.equal(q.get("corpora"),myDrive?"user":"drive");
        assert.equal(q.get("driveId"),providerDrive);
        assert.equal(q.get("includeItemsFromAllDrives"),"true");
        const parent = /^'([^']+)' in parents/.exec(q.get("q"))[1];
        return Response.json({files:[...files.values()].filter(f=>!f.trashed && f.parents[0] === parent && f.mimeType === folderMime)});
      }
      if (pathname === "/drive/v3/files" && init.method === "POST") {
        const {id,name,parents,mimeType} = JSON.parse(init.body);
        assert.equal(mimeType,folderMime);
        assert.ok(/^fake-generated-/.test(id));
        state.folderWrites++;
        if (files.has(id)) return new Response(null,{status:409});
        files.set(id,folder(id,name,parents[0]));
        return Response.json({id});
      }
      if (pathname === "/upload/drive/v3/files" && init.method === "POST") {
        state.uploads++;
        assert.equal(q.get("uploadType"),"multipart");
        const boundary = init.headers["content-type"].split("boundary=")[1];
        const body = Buffer.from(await init.body.arrayBuffer());
        const prefix = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`;
        const split = `\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`;
        const suffix = `\r\n--${boundary}--\r\n`;
        assert.equal(body.subarray(0,prefix.length).toString(),prefix);
        assert.equal(body.subarray(-suffix.length).toString(),suffix);
        const end = body.indexOf(split);
        assert.ok(end > prefix.length);
        const metadata = JSON.parse(body.subarray(prefix.length,end).toString());
        assert.ok(/^fake-generated-/.test(metadata.id));
        if (files.has(metadata.id)) return new Response(null,{status:409});
        const bytes = body.subarray(end+split.length,-suffix.length);
        assert.deepEqual(bytes,original);
        files.set(metadata.id,{...metadata,driveId:providerDrive,trashed:false,size:String(bytes.length)});
        media.set(metadata.id,bytes);
        if (state.loseUpload) {state.loseUpload=false; throw new Error("synthetic lost upload response");}
        return Response.json({id:metadata.id});
      }
      assert.match(pathname,/^\/drive\/v3\/files\/[\w-]+$/);
      const id = pathname.split("/").at(-1);
      if (!files.has(id)) return new Response(null,{status:404});
      return q.get("alt") === "media" ? new Response(media.get(id)) : Response.json(files.get(id));
    }
  };
  return {deps,state,files,media,receipt,folder};
}

test("Drive creates the missing confirmed-date month and reuses the original after an ambiguous upload outcome",async()=>{
  const {deps,state,files,media,receipt} = fixture();
  state.loseUpload = true;
  await assert.rejects(deliverReceipt(deps,receipt.expenseId),/lost upload response/);
  const result = await deliverReceipt({...deps},receipt.expenseId);
  assert.deepEqual(await deliverReceipt({...deps},receipt.expenseId),result);
  assert.equal(result.status,"drive_verified");
  assert.equal(result.expenseId,receipt.expenseId);
  assert.equal(state.uploads,1);
  assert.equal(state.folderWrites,1);
  const [month] = files.get(result.driveFileId).parents;
  assert.equal(files.get(month).name,"03. kovas");
  assert.deepEqual(files.get(month).parents,["fake-year"]);
  assert.deepEqual(media.get(result.driveFileId),await receipt.readOriginal());
  media.get(result.driveFileId)[0] ^= 1;
  await assert.rejects(deliverReceipt(deps,receipt.expenseId),/byte integrity mismatch/);
  assert.equal(state.uploads,1);
});

test("Drive rejects a wrong drive or root and whitespace-equivalent duplicate month folders before any write",async()=>{
  for (const scenario of ["drive","root","month"]) {
    const {deps,state,files,receipt,folder} = fixture();
    if (scenario === "drive") state.drive = "fake-other-drive";
    if (scenario === "root") files.get("fake-root").driveId = "fake-other-drive";
    if (scenario === "month") {
      files.set("fake-month-a",folder("fake-month-a","03. kovas","fake-year"));
      files.set("fake-month-b",folder("fake-month-b"," 03.\u00a0 kovas ","fake-year"));
    }
    await assert.rejects(deliverReceipt(deps,receipt.expenseId),scenario === "month" ? /Ambiguous Drive folder/ : /Wrong (?:Shared Drive|approved receipt root)/);
    assert.equal(state.uploads + state.folderWrites,0);
  }
});
test('a configured My Drive root stays scoped to that folder and preserves one original',async()=>{
  const {deps,state,files,receipt}=fixture({myDrive:true});
  const result=await deliverReceipt(deps,receipt.expenseId);
  assert.equal(result.status,'drive_verified');
  assert.deepEqual(await deliverReceipt(deps,receipt.expenseId),result);
  assert.equal(state.uploads,1);
  const file=files.get(result.driveFileId),month=files.get(file.parents[0]);
  assert.equal(file.driveId,null);
  assert.deepEqual(month.parents,['fake-year']);
  assert.deepEqual(files.get('fake-year').parents,['fake-root']);
});

test("cross-user denial touches neither original nor Google; invalid date and changed source bytes also stop before Google",async()=>{
  const {deps,state,receipt} = fixture();
  await assert.rejects(deliverReceipt({...deps,loadAuthorizedReceipt:async()=>null},receipt.expenseId),/not authorized/);
  assert.equal(state.reads,0);
  assert.equal(state.calls,0);
  receipt.confirmedReceiptDate = "2025-02-29";
  await assert.rejects(deliverReceipt(deps,receipt.expenseId),/Invalid confirmed receipt snapshot/);
  assert.equal(state.reads,0);
  receipt.confirmedReceiptDate = "2025-03-01";
  receipt.sha256 = "0".repeat(64);
  await assert.rejects(deliverReceipt(deps,receipt.expenseId),/Original receipt hash mismatch/);
  assert.equal(state.calls,0);
});
import {createReceiptConfirmationHandler, deliverFuelReceipt, deliverReceipt} from "../../supabase/functions/receipt-workspace/workspace.mjs";
import {mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

// Single-process test double: every operation reads the synthetic journal from disk.
function fileKv(path) {
  const read = () => JSON.parse(readFileSync(path,"utf8"));
  const entry = (disk,key) => disk.entries[JSON.stringify(key)] ?? {value:null,versionstamp:null};
  return {
    get:async key => ({key,...entry(read(),key)}),
    atomic() {
      const checks = [], writes = [];
      return {
        check(...items) { checks.push(...items); return this; },
        set(key,value) { writes.push([key,value]); return this; },
        async commit() {
          const disk = read();
          if (checks.some(check => entry(disk,check.key).versionstamp !== check.versionstamp)) return {ok:false};
          const versionstamp = String(++disk.version);
          for (const [key,value] of writes) disk.entries[JSON.stringify(key)] = {value,versionstamp};
          writeFileSync(`${path}.tmp`,JSON.stringify(disk));
          renameSync(`${path}.tmp`,path);
          return {ok:true};
        }
      };
    }
  };
}

test("confirmation policy denies a different owner and journal recovery does not repeat delivery",async t=>{
  const {deps,receipt,receipts,state,history,rows,sheets} = fuelFixture();
  const dir = mkdtempSync(join(tmpdir(),"receipt-workspace-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const journal = join(dir,"journal.json");
  writeFileSync(journal,JSON.stringify({version:0,entries:{}}));
  const eventId = "synthetic-confirmation";
  Object.assign(receipt,{confirmed:true,confirmationEventId:eventId,deliveryKind:"fuel"});
  const claim = {eventId,ownerId:receipt.ownerId,expenseId:receipt.expenseId,
    type:"receipt.confirmed",scope:"receipt.workspace.deliver"};
  const claims = new Map([["owner-proof",claim],["other-proof",{...claim,ownerId:"fake-other-owner"}]]);
  const ownersLoaded = [];
  const consumer = () => createReceiptConfirmationHandler({...deps,kv:fileKv(journal),
    authenticateConfirmation:async proof => claims.get(proof),
    loadConfirmedReceipt:async (owner,id) => {
      ownersLoaded.push(owner);
      return receipts.get(id); // Deliberately returns the existing foreign record too.
    }
  });
  const statusKey = ["receipt-workspace:v1","receipt",receipt.expenseId];
  await assert.rejects(consumer()(eventId,"other-proof"),/not authorized/);
  assert.deepEqual(ownersLoaded,["fake-other-owner"]);
  assert.equal(await readFileSync(journal,"utf8"),JSON.stringify({version:0,entries:{}}));
  assert.equal(state.reads + state.calls + sheets.writes,0);

  sheets.failure = "before";
  await assert.rejects(consumer()(eventId,"owner-proof"),/Sheets append failed \(503\)/);
  const checkpoint = (await fileKv(journal).get(statusKey)).value;
  assert.equal(checkpoint.status,"drive_verified");
  assert.equal(state.uploads,1);
  assert.deepEqual(rows,[history]);
  sheets.failure = "after";
  await assert.rejects(consumer()(eventId,"owner-proof"),/lost Sheets response/);
  assert.equal(sheets.writes,1);
  const result = await consumer()(eventId,"owner-proof");
  assert.equal(result.status,"sheets_verified");
  assert.equal(result.driveFileId,checkpoint.result.driveFileId);
  assert.equal(result.fuelLitres,16.5);
  assert.deepEqual((await fileKv(journal).get(statusKey)).value.result,result);
  const beforeReplay = {...state};
  assert.deepEqual(await consumer()(eventId,"owner-proof"),result);
  assert.deepEqual(state,beforeReplay);
  assert.equal(state.uploads,1);
  assert.equal(sheets.writes,1);
  assert.equal(rows.length,2);
});

function fuelFixture() {
  const f = fixture();
  const {deps,receipt} = f;
  Object.assign(receipt,{ownerId:"fake-owner",journeyId:"fake-journey",fuelLitres:16.5});
  const receipts = new Map([[receipt.expenseId,receipt]]);
  const journey = {id:receipt.journeyId,ownerId:receipt.ownerId,actualDate:"2025-02-28",
    purpose:"=not a formula",route:"Synthetic A → B",actualKm:42.75,vehicleId:"fake-vehicle"};
  const vehicle = {id:journey.vehicleId,ownerId:receipt.ownerId,verified:true};
  const headers = ["Synthetic date","Synthetic purpose and route","Synthetic km","Synthetic litres"];
  const tabTitle = "Synthetic fuel log";
  const target = {ownerId:receipt.ownerId,spreadsheetId:"fake-sheet",sheetId:0,template:"fuel-a-d-v1",
    headerRow:2,headers,templateFingerprint:createHash("sha256").update(JSON.stringify(
      ["fuel-a-d-v1","fake-sheet",0,tabTitle,2,headers])).digest("hex")};
  const history = ["2025-02-01","Historical purpose · Historical route",12,3.5,{formulaValue:"=SUM(D1:D1)"}];
  const rows = [structuredClone(history)];
  const reservations = new Map(), metadata = new Map();
  const sheets = {failure:null,writes:0};
  const driveTransport = deps.transport;
  Object.assign(deps,{
    loadAuthorizedReceipt:async id=>receipts.get(id),
    loadFuelJourney:async(owner,id)=>owner === journey.ownerId && id === journey.id ? journey : null,
    loadVerifiedVehicle:async(owner,id)=>owner === vehicle.ownerId && id === vehicle.id ? vehicle : null,
    loadPersonalSheet:async()=>target,
    reserveSheetMarker:async(key,book,binding)=>{
      assert.equal(book,"fake-sheet");
      if (!reservations.has(key)) reservations.set(key,{id:reservations.size+1,binding});
      return reservations.get(key);
    },
    transport:async(raw,init)=>{
      const url = new URL(raw);
      if (url.origin !== "https://sheets.googleapis.com") return driveTransport(raw,init);
      assert.equal(init.redirect,"error");
      if (url.pathname === "/v4/spreadsheets/fake-sheet:getByDataFilter") {
        assert.equal(init.method,"POST");
        assert.deepEqual(JSON.parse(init.body),{includeGridData:true,dataFilters:[{gridRange:{sheetId:0,
          startRowIndex:1,endRowIndex:2,startColumnIndex:0,endColumnIndex:4}}]});
        const values = headers.map(stringValue=>({userEnteredValue:{stringValue}}));
        if (sheets.drift === "headers") [values[2],values[3]] = [values[3],values[2]];
        if (sheets.drift === "formula") values[0] = {userEnteredValue:{formulaValue:'="Synthetic date"'}};
        return Response.json({spreadsheetId:"fake-sheet",sheets:[{properties:{sheetId:0,sheetType:"GRID",
          title:sheets.drift === "title" ? "Different synthetic tab" : tabTitle},
          data:[{startRow:1,rowData:[{values}]}]}]});
      }
      if (url.pathname === "/v4/spreadsheets/fake-sheet:batchUpdate") {
        assert.equal(init.method,"POST");
        const {requests} = JSON.parse(init.body);
        assert.equal(requests.length,2);
        const [{appendCells},{createDeveloperMetadata:{developerMetadata:marker}}] = requests;
        assert.equal(appendCells.sheetId,0);
        assert.equal(appendCells.fields,"userEnteredValue");
        assert.equal(appendCells.rows.length,1);
        assert.equal(appendCells.rows[0].values.length,4);
        assert.deepEqual(marker.location,{sheetId:0});
        if (sheets.failure === "before") {sheets.failure = null; return new Response(null,{status:503});}
        if (metadata.has(marker.metadataId)) return new Response(null,{status:400});
        metadata.set(marker.metadataId,marker);
        rows.push(appendCells.rows[0].values.map(cell=>cell.userEnteredValue));
        sheets.writes++;
        if (sheets.failure === "after") {sheets.failure = null; throw new Error("synthetic lost Sheets response");}
        return Response.json({replies:[{},{}]});
      }
      assert.match(url.pathname,/^\/v4\/spreadsheets\/fake-sheet\/developerMetadata\/\d+$/);
      const marker = metadata.get(Number(url.pathname.split("/").at(-1)));
      return marker ? Response.json(marker) : new Response(null,{status:404});
    }
  });
  return {...f,receipts,journey,vehicle,target,history,rows,sheets};
}

test("fuel retries after Drive succeeds and appends kilometres once across two receipts",async()=>{
  const {deps,receipt,receipts,state,files,history,rows,sheets} = fuelFixture();
  sheets.failure = "before";
  await assert.rejects(deliverFuelReceipt(deps,receipt.expenseId),/Sheets append failed \(503\)/);
  assert.equal(state.uploads,1);
  assert.deepEqual(rows,[history]);
  sheets.failure = "after";
  await assert.rejects(deliverFuelReceipt({...deps},receipt.expenseId),/lost Sheets response/);
  assert.equal(sheets.writes,1);
  const first = await deliverFuelReceipt({...deps},receipt.expenseId);
  assert.equal(first.status,"sheets_verified");
  assert.equal(first.fuelLitres,16.5);
  assert.equal(state.uploads,1);
  const second = {...receipt,expenseId:"synthetic-second-expense",confirmedReceiptDate:"2025-04-01",fuelLitres:8.25};
  receipts.set(second.expenseId,second);
  const result = await deliverFuelReceipt(deps,second.expenseId);
  assert.equal(result.journeyId,first.journeyId);
  assert.equal(result.fuelLitres,8.25);
  assert.notEqual(result.driveFileId,first.driveFileId);
  assert.equal(files.get(files.get(first.driveFileId).parents[0]).name,"03. kovas");
  assert.equal(files.get(files.get(result.driveFileId).parents[0]).name,"04. balandis");
  assert.equal(state.uploads,2);
  assert.equal(sheets.writes,1);
  assert.deepEqual(rows,[history,[{stringValue:"2025-02-28"},{stringValue:"=not a formula · Synthetic A → B"},
    {numberValue:42.75},{numberValue:16.5}]]);
});

test("December intake of a confirmed November fuel receipt uses November and the mapped sheet once",async()=>{
  const {deps,receipt,journey,files,rows,sheets,state}=fuelFixture();
  receipt.submitted_at="2025-12-04T15:05:54Z";
  receipt.confirmedReceiptDate=journey.actualDate="2025-11-16";
  journey.actualKm=null;
  const result=await deliverFuelReceipt(deps,receipt.expenseId);
  await deliverFuelReceipt(deps,receipt.expenseId);
  assert.equal(files.get(files.get(result.driveFileId).parents[0]).name,"11. lapkritis");
  assert.equal(state.uploads,1);
  assert.equal(sheets.writes,1);
  assert.deepEqual(rows.at(-1),[{stringValue:"2025-11-16"},
    {stringValue:journey.purpose+" · "+journey.route},undefined,{numberValue:receipt.fuelLitres}]);
});

test("unrecorded distance leaves cell C blank, keeps litres in D and replays without another row",async()=>{
  const {deps,receipt,journey,rows,sheets,history}=fuelFixture();
  Object.assign(journey,{actualKm:null,routeIncludesPurpose:true,route:"Synthetic route via B"});
  journey.purpose=journey.route;
  await deliverFuelReceipt(deps,receipt.expenseId);
  await deliverFuelReceipt(deps,receipt.expenseId);
  assert.equal(sheets.writes,1);
  assert.deepEqual(rows,[history,[{stringValue:journey.actualDate},{stringValue:journey.route},undefined,{numberValue:16.5}]]);
});

test("fuel fails closed on unapproved or drifted live template before original reads or mutations",async()=>{
  for (const drift of ["headers","formula","title","fingerprint","missing"]) {
    const {deps,receipt,state,sheets,rows,history,target} = fuelFixture();
    sheets.drift = drift;
    if (drift === "fingerprint") target.templateFingerprint = "0".repeat(64);
    if (drift === "missing") delete target.templateFingerprint;
    deps.reserveSheetMarker = async()=>assert.fail("Unverified template must not reserve a row");
    await assert.rejects(deliverFuelReceipt(deps,receipt.expenseId),/fuel template fingerprint|Fuel template fingerprint/);
    assert.equal(state.reads + state.calls + sheets.writes,0);
    assert.deepEqual(rows,[history]);
  }
});

test("fuel rejects unconfirmed values and mismatched owner mappings before reading the original",async()=>{
  for (const [change,error] of [
    [({journey})=>{journey.actualDate = "2025-02-29";},/Invalid confirmed fuel journey/],
    [({journey})=>{delete journey.actualKm;},/Invalid confirmed fuel journey/],
    [({journey})=>{journey.route = " ";},/Invalid confirmed fuel journey/],
    [({receipt})=>{receipt.fuelLitres = "16.5";},/Invalid fuel receipt linkage or litres/],
    [({vehicle})=>{vehicle.verified = false;},/Vehicle not verified/],
    [({target})=>{target.ownerId = "fake-other-owner";},/No verified personal fuel sheet mapping/]
  ]) {
    const f = fuelFixture();
    change(f);
    await assert.rejects(deliverFuelReceipt(f.deps,f.receipt.expenseId),error);
    assert.equal(f.state.reads + f.state.calls + f.sheets.writes,0);
    assert.deepEqual(f.rows,[f.history]);
  }
});
import {createOriginalReceiptRuntime, createReceiptEdgeHandler} from '../../supabase/functions/receipt-workspace/runtime.mjs';

test('Edge verifies exact ownership before DB or provider and fetches only the leased original',async()=>{
  const {deps,state,receipt} = fixture();
  const [projectId,ownerId,receiptId,object,lease] = [1,2,3,4,5].map(n=>`00000000-0000-4000-8000-00000000000${n}`);
  const {publicKey,privateKey} = await webcrypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',
    hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
  const pem = Buffer.from(await webcrypto.subtle.exportKey('pkcs8',privateKey)).toString('base64');
  const api = 'https://supabase.example.test', origin = 'https://pilot.example.test';
  const googleEmail = 'synthetic@fixture.iam.gserviceaccount.com';
  const route = {routeKey:'fake-route',registryId:'fake-registry',projectId,ownerId,driveId:deps.driveId,rootId:deps.rootId};
  const paths = [], ops = [], allocations = new Map();
  let permitted = false, terminal = false, delayCheck = false;
  const handler = await createReceiptEdgeHandler({supabaseUrl:api,anonKey:'fake-anon',appOrigin:origin,
    routesJson:JSON.stringify([route]),googleEmail,googleKey:`-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,
    crypto:webcrypto,
    worker:async args => {
      assert.deepEqual([args.p_project,args.p_receipt,args.p_owner],[projectId,receiptId,ownerId]);
      ops.push(args.p_op);
      if (args.p_op === 'claim') return terminal ? null : {project_id:projectId,receipt_id:receiptId,owner_id:ownerId,
        lease_id:lease,lease_until:new Date(Date.now()+60000).toISOString(),kind:'non_fuel',route_key:route.routeKey,
        registry_external_id:route.registryId,storage_bucket:'gi-real-receipts',storage_object:object,original_base64:null,
        receipt_on:receipt.confirmedReceiptDate,mime:receipt.mimeType,size:receipt.size,sha256:receipt.sha256,drive_ref:null};
      assert.equal(args.p_lease,lease);
      if (args.p_op === 'pin') { assert.deepEqual(args.p_data,[route.driveId,route.rootId]); return true; }
      if (args.p_op === 'check') return !delayCheck;
      if (args.p_op === 'retry') return true;
      if (args.p_op === 'reserve') {
        const {key,binding,id} = args.p_data;
        if (id && !allocations.has(key)) allocations.set(key,{id,binding});
        return allocations.get(key) ?? null;
      }
      assert.equal(args.p_op,'finish');
      terminal = true;
      return true;
    },
    fetcher:async (raw,init) => {
      const url = new URL(raw);
      paths.push(url.pathname);
      assert.equal(init.redirect,'error');
      if (url.origin === api) {
        assert.equal(init.headers.authorization,'Bearer fake.owner.jwt');
        assert.equal(init.headers.apikey,'fake-anon');
        if (url.pathname === '/auth/v1/user') return Response.json({id:ownerId});
        if (url.pathname === '/rest/v1/rpc/gi_real_can_trigger_receipt') {
          assert.deepEqual(JSON.parse(init.body),{p_project:projectId,p_receipt:receiptId});
          return Response.json(permitted);
        }
        assert.equal(url.pathname,`/storage/v1/object/authenticated/gi-real-receipts/${object}`);
        assert.equal(init.method ?? 'GET','GET');
        return new Response(await receipt.readOriginal());
      }
      if (url.origin === 'https://oauth2.googleapis.com') {
        assert.equal(raw,'https://oauth2.googleapis.com/token');
        assert.equal(init.method,'POST');
        const [head,claim,sig] = init.body.get('assertion').split('.');
        const {iss,aud,iat,exp,scope,sub} = JSON.parse(Buffer.from(claim,'base64url'));
        assert.deepEqual([iss,aud,exp-iat,scope,sub],[googleEmail,raw,300,'https://www.googleapis.com/auth/drive',undefined]);
        assert.ok(await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5',publicKey,Buffer.from(sig,'base64url'),Buffer.from(`${head}.${claim}`)));
        return Response.json({token_type:'Bearer',access_token:'fake-google-access',expires_in:3600});
      }
      assert.equal(init.headers.authorization,'Bearer fake-google-access');
      return deps.transport(raw,init);
    }});
  const request = (body = {projectId,receiptId}) => new Request(`${api}/functions/v1/receipt-workspace`,{
    method:'POST',headers:{origin,authorization:'Bearer fake.owner.jwt'},body:JSON.stringify(body)});
  const disabled = await createReceiptEdgeHandler({appOrigin:origin});
  assert.equal((await disabled(request())).status,503);
  assert.equal((await handler(request({projectId,receiptId,ownerId}))).status,400);
  assert.deepEqual(paths,[]);
  assert.equal((await handler(request())).status,403);
  assert.deepEqual(ops,[]);
  assert.deepEqual(paths,['/auth/v1/user','/rest/v1/rpc/gi_real_can_trigger_receipt']);
  permitted = true;
  delayCheck = true;
  assert.equal((await (await handler(request())).json()).status,'retry');
  assert.equal(state.reads + state.calls,0);
  delayCheck = false;
  const delivered = await handler(request());
  assert.equal(delivered.status,200);
  assert.equal(delivered.headers.get('access-control-allow-origin'),origin);
  assert.deepEqual(await delivered.json(),{status:'drive_stored'});
  assert.equal((await (await handler(request())).json()).status,'not_claimed');
  assert.equal(paths.filter(p=>p==='/token').length,1);
  assert.equal(state.reads,1);
  assert.equal(state.uploads,1);
});

test('scheduled Edge delivery authenticates before claiming and reads only the scoped leased original',async()=>{
  const {deps,state,receipt} = fixture();
  const [projectId,ownerId,receiptId,object,leaseId] = [1,2,3,4,5].map(n=>`00000000-0000-4000-8000-00000000000${n}`);
  const {privateKey} = await webcrypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',
    modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
  const pem = Buffer.from(await webcrypto.subtle.exportKey('pkcs8',privateKey)).toString('base64');
  const api = 'https://supabase.example.test';
  const route = {projectId,ownerId,routeKey:'fake-recovery-route',registryId:'fake-recovery-registry',
    driveId:deps.driveId,rootId:deps.rootId};
  const paths = [], claims = [], ops = [], allocations = new Map();
  const recovery = {secret:'ab'.repeat(32),authUserId:'00000000-0000-4000-8000-000000000099',
    claimDue:async scope => {
      claims.push(scope);
      return {project_id:projectId,owner_id:ownerId,receipt_id:receiptId,lease_id:leaseId,
        lease_until:new Date(Date.now()+60000).toISOString(),kind:'non_fuel',route_key:route.routeKey,
        registry_external_id:route.registryId,storage_bucket:'gi-real-receipts',storage_object:object,
        original_base64:null,receipt_on:receipt.confirmedReceiptDate,mime:receipt.mimeType,
        size:receipt.size,sha256:receipt.sha256,drive_ref:null};
    },worker:async ({p_project,p_receipt,p_owner,p_lease,p_op,p_data}) => {
      assert.deepEqual([p_project,p_receipt,p_owner,p_lease],[projectId,receiptId,ownerId,leaseId]);
      ops.push(p_op);
      if (p_op==='pin') { assert.deepEqual(p_data,[route.driveId,route.rootId]); return true; }
      if (p_op==='check') return true;
      if (p_op==='reserve') {
        const {key,binding,id}=p_data;
        if (id) allocations.set(key,{id,binding});
        return allocations.get(key) ?? null;
      }
      assert.equal(p_op,'finish');
      assert.equal(p_data.id,allocations.get(JSON.stringify(['receipt-workspace:v1','expense',`${projectId}_${receiptId}`])).id);
      return true;
    }};
  const handler = await createReceiptEdgeHandler({supabaseUrl:api,anonKey:'fake-anon',appOrigin:'https://pilot.example.test',
    routesJson:JSON.stringify([route]),googleEmail:'synthetic@fixture.iam.gserviceaccount.com',
    googleKey:`-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,crypto:webcrypto,
    worker:async()=>assert.fail('Scheduled request must not use the direct worker'),
    fetcher:async (raw,init) => {
      const url=new URL(raw);
      paths.push(url.pathname);
      if (url.origin===api) {
        assert.equal(init.headers.apikey,'fake-anon');
        if (url.pathname==='/auth/v1/user') {
          return Response.json({id:init.headers.authorization==='Bearer fake.recovery.jwt' ? recovery.authUserId : ownerId});
        }
        assert.equal(url.pathname,`/storage/v1/object/authenticated/gi-real-receipts/${object}`);
        assert.equal(init.method ?? 'GET','GET');
        assert.equal(init.headers.authorization,'Bearer fake.recovery.jwt');
        assert.equal(init.headers['x-gi-receipt-lease'],leaseId);
        return new Response(await receipt.readOriginal());
      }
      if (raw==='https://oauth2.googleapis.com/token') {
        return Response.json({token_type:'Bearer',access_token:'fake-google-access',expires_in:3600});
      }
      assert.equal(init.headers.authorization,'Bearer fake-google-access');
      return deps.transport(raw,init);
    }});
  const request = (proof, token='fake.recovery.jwt', origin) => new Request(`${api}/functions/v1/receipt-workspace`,{method:'POST',
    headers:{'x-gi-receipt-recovery':proof,...(token?{authorization:`Bearer ${token}`}:{}),...(origin?{origin}:{})},
    body:JSON.stringify({routeKey:route.routeKey})});
  const denied = await handler(request('cd'.repeat(32)),recovery);
  assert.equal(denied.status,403);
  assert.deepEqual(await denied.json(),{status:'unauthorized'});
  assert.equal((await handler(request(recovery.secret,null),recovery)).status,401);
  assert.equal((await handler(request(recovery.secret,'fake.recovery.jwt','https://pilot.example.test'),recovery)).status,403);
  assert.deepEqual([claims,ops,paths],[[],[],[]]);
  assert.equal((await handler(request(recovery.secret,'fake.owner.jwt'),recovery)).status,403);
  assert.deepEqual([claims,ops,paths],[[],[],['/auth/v1/user']]);
  paths.length=0;
  const result = await handler(request(recovery.secret),recovery);
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{status:'drive_stored'});
  assert.deepEqual(claims,[route]);
  assert.equal(ops[0],'pin');
  assert.equal(ops.at(-1),'finish');
  assert.deepEqual(paths.slice(0,3),['/auth/v1/user',`/storage/v1/object/authenticated/gi-real-receipts/${object}`,'/token']);
  assert.equal(paths.filter(p=>p.startsWith('/storage/')).length,1);
  assert.equal(state.reads,1);
  assert.equal(state.uploads,1);
});

test('runtime scopes a private original to its owner and resumes a lost Drive acknowledgment',async()=>{
  const {deps,state,receipt} = fixture();
  const [project,owner,id,object,lease] = [1,2,3,4,5].map(n=>`00000000-0000-4000-8000-00000000000${n}`);
  const job = {project_id:project,owner_id:owner,receipt_id:id,route_key:'fake-route',registry_external_id:'fake-registry',
    kind:'non_fuel',lease_id:lease,lease_until:new Date(Date.now()+60000).toISOString(),drive_ref:null,
    receipt_on:receipt.confirmedReceiptDate,mime:receipt.mimeType,size:receipt.size,sha256:receipt.sha256,
    storage_bucket:'gi-real-receipts',storage_object:object,original_base64:null};
  const routes = new Map([['fake-route',{projectId:project,ownerId:owner,registryId:'fake-registry',
    driveId:deps.driveId,rootId:deps.rootId}]]);
  const allocations = new Map(), ops = [];
  let terminal = false, corrupt = true;
  const create = ()=>createOriginalReceiptRuntime({routes,crypto:webcrypto,transport:deps.transport,
    authorize:async (token,p,r)=>token==='fake-owner-token' && p===project && r===id ? owner : null,
    storageRead:async (bucket,path,signal)=>{
      assert.deepEqual([bucket,path],['gi-real-receipts',object]);
      assert.ok(signal instanceof AbortSignal && !signal.aborted);
      const bytes = Buffer.from(await receipt.readOriginal());
      if (corrupt) bytes[10] ^= 1;
      return bytes;
    },
    worker:async ({p_project,p_receipt,p_owner,p_lease,p_op,p_data})=>{
      assert.deepEqual([p_project,p_receipt,p_owner],[project,id,owner]);
      ops.push(p_op);
      if (p_op==='claim') {assert.equal(p_lease,null);return terminal ? null : job;}
      assert.equal(p_lease,lease);
      if (p_op==='pin') {assert.deepEqual(p_data,[deps.driveId,deps.rootId]);return true;}
      if (p_op==='check' || p_op==='retry') return true;
      if (p_op==='reserve') {
        if (p_data.id && !allocations.has(p_data.key)) allocations.set(p_data.key,{id:p_data.id,binding:p_data.binding});
        return allocations.get(p_data.key) ?? null;
      }
      assert.equal(p_op,'finish');
      assert.ok([...allocations.values()].some(entry=>entry.id===p_data.id));
      terminal = true;
      return true;
    }});
  const args = {token:'fake-owner-token',projectId:project,receiptId:id};
  assert.equal(await createOriginalReceiptRuntime()(args),'not_configured');
  assert.equal(await create()({...args,token:'fake-foreign-token'}),'unauthorized');
  assert.deepEqual(ops,[]);
  assert.equal(state.reads + state.calls,0);
  assert.equal(await create()(args),'retry');
  assert.equal(state.calls,0);
  corrupt = false;
  state.loseUpload = true;
  assert.equal(await create()(args),'retry');
  assert.equal(state.uploads,1);
  assert.equal(await create()(args),'drive_stored');
  const before = {...state};
  assert.equal(await create()(args),'not_claimed');
  assert.deepEqual(state,before);
  assert.equal(state.uploads,1);
  assert.equal(ops.filter(op=>op==='finish').length,1);
});

for (const mode of ['legacy','combined','separate']) test('production fuel runtime reconciles Drive and Sheets for '+mode+' route and purpose',async()=>{
  const short=mode!=='legacy';
  const {deps,receipt,target,state,sheets,rows,history} = fuelFixture();
  const [projectId,ownerId,receiptId,journeyId,vehicleId,leaseId] = [1,2,3,4,5,6]
    .map(n=>`00000000-0000-4000-8000-00000000000${n}`);
  const route = {projectId,ownerId,registryId:'fake-registry',driveId:deps.driveId,rootId:deps.rootId};
  const job = {project_id:projectId,owner_id:ownerId,receipt_id:receiptId,kind:'fuel',
    journey_id:journeyId,vehicle_id:vehicleId,fuel_litres:16.5,drive_ref:null,lease_id:leaseId,
    route_key:'fake-route',registry_external_id:route.registryId,
    travel:{confirmed:true,travel_on:'2025-02-28',origin:'Synthetic A',destination:'B',distance_m:42750},
    purpose:'=not a formula',receipt_on:receipt.confirmedReceiptDate,mime:receipt.mimeType,
    size:receipt.size,sha256:receipt.sha256,storage_bucket:null,storage_object:null,
    original_base64:Buffer.from(await receipt.readOriginal()).toString('base64')};
  if(short) job.travel={confirmed:true,travel_on:'2025-02-28',route:mode==='separate'?'Synthetic A via B and back':job.purpose};
  const allocations = new Map(), ops = [];
  let marker, terminal = false, approved = false;
  const runtime = ()=>createOriginalReceiptRuntime({crypto:webcrypto,routes:new Map([['fake-route',route]]),
    authorize:async token=>token==='synthetic-owner' ? ownerId : null,
    storageRead:async()=>assert.fail('Inline original must not read Storage'),
    transport:async (url,init)=>{
      if (url.endsWith(':batchUpdate')) assert.ok(job.drive_ref,'Sheets write must follow durable Drive checkpoint');
      return deps.transport(url,init);
    },
    worker:async ({p_project,p_receipt,p_owner,p_lease,p_op,p_data})=>{
      assert.deepEqual([p_project,p_receipt,p_owner],[projectId,receiptId,ownerId]);
      ops.push(p_op);
      if (p_op==='claim') return terminal ? null : {...job,lease_until:new Date(Date.now()+60000).toISOString()};
      assert.equal(p_lease,leaseId);
      if (p_op==='pin') {assert.deepEqual(p_data,[route.driveId,route.rootId]);return true;}
      if (p_op==='fuel_target') return approved ? target : null;
      if (p_op==='check' || p_op==='retry') return true;
      if (p_op==='reserve_sheet') {
        assert.equal(p_data.book,target.spreadsheetId);
        assert.match(p_data.binding,/^[a-f0-9]{64}$/);
        marker ??= {id:381,binding:p_data.binding};
        assert.equal(p_data.binding,marker.binding);
        return marker;
      }
      if (p_op==='reserve') {
        const {id,key,binding}=p_data;
        if (id && !allocations.has(key)) allocations.set(key,{id,binding});
        return allocations.get(key) ?? null;
      }
      if (p_op==='checkpoint_drive') {
        assert.equal(p_data.id,allocations.get(JSON.stringify(['receipt-workspace:v1','expense',`${projectId}_${receiptId}`])).id);
        if (job.drive_ref) assert.equal(p_data.id,job.drive_ref);
        job.drive_ref=p_data.id;
        return true;
      }
      assert.equal(p_op,'finish_sheets');
      assert.deepEqual(p_data,marker);
      assert.equal(sheets.writes,1);
      terminal=true;
      return true;
    }});
  const args = {projectId,receiptId,token:'synthetic-owner'};
  assert.equal(await runtime()({...args,token:'foreign'}),'unauthorized');
  assert.deepEqual(ops,[]);
  assert.equal(await runtime()(args),'retry');
  assert.equal(state.calls + sheets.writes,0);
  approved=true;
  sheets.failure='before';
  assert.equal(await runtime()(args),'retry');
  const checkpoint=job.drive_ref;
  assert.ok(checkpoint);
  assert.deepEqual(rows,[history]);
  sheets.failure='after';
  assert.equal(await runtime()(args),'retry');
  assert.equal(sheets.writes,1);
  assert.equal(await runtime()(args),'sheets_recorded');
  assert.equal(job.drive_ref,checkpoint);
  const before={...state};
  assert.equal(await runtime()(args),'not_claimed');
  assert.deepEqual(state,before);
  assert.equal(state.uploads,1);
  assert.equal(sheets.writes,1);
  assert.deepEqual(rows,[history,[{stringValue:'2025-02-28'},
    {stringValue:mode==='separate'?job.purpose+' · '+job.travel.route:short?job.purpose:'=not a formula · Synthetic A → B'},
    short?undefined:{numberValue:42.75},{numberValue:16.5}]]);
});

test('direct and scheduled Edge callers get operator attention, not a retry, on the fifth acknowledged failure',async()=>{
  const [projectId,ownerId,receiptId] = [1,2,3].map(n=>`00000000-0000-4000-8000-00000000000${n}`);
  const route = {projectId,ownerId,routeKey:'fake-route',registryId:'fake-registry',driveId:'fake-drive',rootId:'fake-root'};
  const {privateKey} = await webcrypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',
    modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
  const pem = Buffer.from(await webcrypto.subtle.exportKey('pkcs8',privateKey)).toString('base64');
  const api = 'https://supabase.example.test';
  for (const scheduled of [false,true]) {
    let attempts = 0, lease;
    const ops = [];
    const claim = () => {
      if (attempts === 5) return null;
      attempts++;
      lease = webcrypto.randomUUID();
      return {project_id:projectId,owner_id:ownerId,receipt_id:receiptId,lease_id:lease,
        lease_until:new Date(Date.now()+60000).toISOString(),kind:'non_fuel',route_key:route.routeKey,
        registry_external_id:route.registryId};
    };
    const work = async ({p_project,p_owner,p_receipt,p_lease,p_op}) => {
      assert.deepEqual([p_project,p_owner,p_receipt],[projectId,ownerId,receiptId]);
      if (p_op === 'claim') { assert.equal(p_lease,null); return claim(); }
      assert.equal(p_lease,lease);
      ops.push(p_op);
      if (p_op === 'pin') return false; // Inject a delivery failure before any original or provider access.
      assert.equal(p_op,'retry');
      return attempts === 5 ? 'operator_attention' : true;
    };
    const recovery = {secret:'ab'.repeat(32),authUserId:'00000000-0000-4000-8000-000000000099',
      worker:work,claimDue:async scope=>{assert.deepEqual(scope,route);return claim();}};
    const handler = await createReceiptEdgeHandler({supabaseUrl:api,anonKey:'fake-anon',appOrigin:'https://pilot.example.test',
      routesJson:JSON.stringify([route]),googleEmail:'synthetic@fixture.iam.gserviceaccount.com',
      googleKey:`-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,crypto:webcrypto,
      worker:scheduled ? async()=>assert.fail('Recovery must not use the direct worker') : work,
      fetcher:async (url,init)=>{
        if (scheduled) {
          assert.equal(url,`${api}/auth/v1/user`);
          assert.equal(init.headers.authorization,'Bearer fake.recovery.jwt');
          return Response.json({id:recovery.authUserId});
        }
        assert.equal(init.headers.authorization,'Bearer fake.owner.jwt');
        if (url === `${api}/auth/v1/user`) return Response.json({id:ownerId});
        assert.equal(url,`${api}/rest/v1/rpc/gi_real_can_trigger_receipt`);
        assert.deepEqual(JSON.parse(init.body),{p_project:projectId,p_receipt:receiptId});
        return Response.json(true);
      }});
    const invoke = () => handler(new Request(`${api}/functions/v1/receipt-workspace`,{method:'POST',
      headers:scheduled ? {'x-gi-receipt-recovery':recovery.secret,authorization:'Bearer fake.recovery.jwt'} : {authorization:'Bearer fake.owner.jwt'},
      body:JSON.stringify(scheduled ? {routeKey:route.routeKey} : {projectId,receiptId})}),recovery);
    for (let i=1;i<=5;i++) {
      const response = await invoke();
      assert.equal(response.status,i===5 ? 200 : 202);
      assert.deepEqual(await response.json(),{status:i===5 ? 'operator_attention' : 'retry'});
    }
    assert.deepEqual(await (await invoke()).json(),{status:'not_claimed'});
    assert.equal(attempts,5);
    assert.deepEqual(ops,Array.from({length:5},()=>['pin','retry']).flat());
  }
});

test("unconfigured receipt delivery fails closed; not functional acceptance",async()=>{
  await assert.rejects(deliverReceipt({}, "synthetic-expense"), /not implemented|not configured|invalid|required/i);
});

test('Receipt federation exchanges only the dedicated subject and scopes the final token to Drive', async () => {
  const {configureFederation} = await import('../../supabase/functions/receipt-workspace/runtime.mjs');
  const subject = '00000000-0000-4000-8000-000000000001';
  const audience = '//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/receipts/providers/supabase';
  const api = 'https://auth.example.test', googleEmail = 'worker@fixture.iam.gserviceaccount.com';
  let returnedSubject = subject;
  const calls = [];
  const token = configureFederation({api,googleEmail,anonKey:'example',federation:{
    subject,audience,email:'worker@example.test',password:'fixture'},fetcher:async (url, init) => {
    calls.push(url);
    const body = JSON.parse(init.body);
    assert.equal(init.redirect,'error');
    if (url === api+'/auth/v1/token?grant_type=password') {
      assert.deepEqual(body,{email:'worker@example.test',password:'fixture'});
      return Response.json({user:{id:returnedSubject},access_token:'worker.jwt.fixture'});
    }
    if (url === 'https://sts.googleapis.com/v1/token') {
      assert.equal(body.subjectToken,'worker.jwt.fixture');
      assert.equal(body.audience,audience);
      return Response.json({access_token:'federated',token_type:'Bearer'});
    }
    assert.equal(url,'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+googleEmail+':generateAccessToken');
    assert.equal(init.headers.authorization,'Bearer federated');
    assert.deepEqual(body,{scope:['https://www.googleapis.com/auth/drive'],lifetime:'600s'});
    return Response.json({accessToken:'receipt-token'});
  }});
  assert.equal(await token(),'receipt-token');
  calls.length = 0;
  returnedSubject = 'another-user';
  await assert.rejects(token(),/Wrong receipt identity/);
  assert.equal(calls.length,1);
});


test('one verified scheduler sweeps approved routes with bounded concurrency', async()=>{
  const {createReceiptEdgeHandler,receiptSweepRoutes}=await import('../../supabase/functions/receipt-workspace/runtime.mjs');
  const U=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const api='https://supabase.example.test', appOrigin='https://pilot.example.test';
  const routeList=[1,2,3].map(n=>({projectId:U(n+10),ownerId:U(n+20),routeKey:'route-'+n,
    registryId:'registry-'+n,driveId:'synthetic-drive',rootId:'synthetic-root'}));
  const map=new Map(Array.from({length:11},(_,n)=>['route-'+n,null]));
  const sets=[16,17,18].map(slot=>receiptSweepRoutes(map,slot*15*60000));
  assert.ok(sets.every(r=>r.length===4 && new Set(r).size===4));
  assert.equal(new Set(sets.flat()).size,11);
  const claims=[];let userChecks=0,active=0,peak=0,failing=false;
  const recovery={secret:'ab'.repeat(32),authUserId:U(99),
    claimDue:async route=>{
      claims.push(route);peak=Math.max(peak,++active);
      try {
        await new Promise(resolve=>setImmediate(resolve));
        if(failing && route.routeKey==='route-1')throw Error('Synthetic route failure');
        return null;
      } finally {active--;}
    },worker:async()=>assert.fail('No delivery ready')};
  const handler=await createReceiptEdgeHandler({worker:async()=>assert.fail('No user work'),
    supabaseUrl:api,anonKey:'synthetic-key',appOrigin,routesJson:JSON.stringify(routeList),
    googleEmail:'synthetic@fixture.iam.gserviceaccount.com',crypto:webcrypto,
    federation:{audience:'//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/receipts/providers/supabase',
      subject:U(81),email:'federation@example.test',password:'synthetic-only'},
    fetcher:async(url,init)=>{
      assert.equal(url,api+'/auth/v1/user');userChecks++;
      return Response.json({id:init.headers.authorization==='Bearer fake.worker.jwt'?recovery.authUserId:U(50)});
    }});
  const request=({token='fake.worker.jwt',proof=recovery.secret,input={sweep:true}}={})=>
    new Request(api+'/functions/v1/receipt-workspace',{method:'POST',
      headers:{...(token?{authorization:'Bearer '+token}:{}),...(proof?{'x-gi-receipt-recovery':proof}:{})},
      body:JSON.stringify(input)});
  for(const [input,status] of [[{token:null},401],[{proof:null},400],[{proof:'af'.repeat(32)},403],
    [{token:'fake.visitor.jwt'},403],[{input:{sweep:true,routeKey:'chosen'}},400]]){
    assert.equal((await handler(request(input),recovery)).status,status);
    assert.deepEqual(claims,[]);
  }
  userChecks=0;
  let result=await handler(request(),recovery);
  assert.equal(result.status,202);
  assert.deepEqual(await result.json(),{status:'sweep_checked'});
  assert.deepEqual(claims,routeList);
  assert.equal(userChecks,1);
  assert.equal(peak,2);
  failing=true;claims.length=0;
  result=await handler(request(),recovery);
  assert.equal(result.status,502);
  assert.deepEqual(await result.json(),{status:'sweep_incomplete'});
  assert.deepEqual(claims,routeList);
});


test('authenticated inbox submit commits once and defers the exact receipt without reusing the uploader session',async()=>{
  const {createReceiptEdgeHandler}=await import('../../supabase/functions/receipt-workspace/runtime.mjs');
  const U=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const api='https://supabase.example.test', appOrigin='https://pilot.example.test';
  const route={projectId:U(10),ownerId:U(20),routeKey:'receipt-route',
    registryId:'synthetic-registry',driveId:'synthetic-drive',rootId:'synthetic-root'};
  const args={p_project:route.projectId,p_id:U(30),p_purpose:'Synthetic purchase',
    p_route:null,p_compensation:false,p_allow_scan:true};
  const calls=[];let task,duplicate=false,committed=false,denied=false,wrongWorker=false;
  const recovery={secret:'ab'.repeat(32),authUserId:U(99),storageEmail:'recovery@example.test',
    storagePassword:'synthetic-only',worker:async job=>{
      assert.equal(job.p_owner,route.ownerId);assert.equal(job.p_receipt,args.p_id);
      assert.equal(job.p_op,'claim');calls.push('deliver-approved');return null;
    },
    claimDue:async()=>assert.fail('Exact wake must not claim any other receipt'),
    inbox:async(scope,id,lease,op)=>{
      assert.equal(committed,true);assert.deepEqual(scope,route);assert.equal(id,args.p_id);
      assert.equal(lease,null);assert.equal(op,'claim');calls.push('exact');return null;
    }};
  const handler=await createReceiptEdgeHandler({worker:async()=>assert.fail('No legacy call'),
    supabaseUrl:api,anonKey:'synthetic-key',appOrigin,routesJson:JSON.stringify([route]),
    googleEmail:'synthetic@fixture.iam.gserviceaccount.com',crypto:webcrypto,defer:p=>{task=p;},
    federation:{audience:'//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/receipts/providers/supabase',
      subject:U(81),email:'federation@example.test',password:'synthetic-only'},
    fetcher:async(url,init)=>{
      assert.ok(url.startsWith(api+'/'));
      if(url.endsWith('/auth/v1/user')){
        const recoveryCall=init.headers.authorization==='Bearer fake.worker.jwt';
        return denied&&!recoveryCall ? Response.json({}, {status:403}):Response.json({id:recoveryCall?recovery.authUserId:route.ownerId});
      }
      if(url.endsWith('/rpc/gi_receipt_inbox_submit')){
        assert.equal(init.headers.authorization,'Bearer fake.owner.jwt');
        assert.deepEqual(JSON.parse(init.body),args);committed=true;calls.push('commit');
        return Response.json({id:args.p_id,state:'queued',duplicate});
      }
      if(url.endsWith('/rpc/gi_receipt_inbox_review')){
        assert.equal(init.headers.authorization,'Bearer fake.reviewer.jwt');
        assert.equal(JSON.parse(init.body).p_id,args.p_id);calls.push('review');
        return denied ? Response.json({}, {status:403}) : Response.json('posted');
      }
      if(url.endsWith('/rpc/gi_real_project_expenses')){
        assert.deepEqual(JSON.parse(init.body),{p_id:args.p_id,p_project:route.projectId,p_after:null});
        return Response.json([{id:args.p_id,project_id:route.projectId,author_id:route.ownerId,
          delivery:{state:'submitted'}}]);
      }
      if(url.endsWith('grant_type=password')){
        assert.equal(committed,true);calls.push('signin');
        return Response.json({access_token:'fake.worker.jwt',user:{id:wrongWorker?U(50):recovery.authUserId}});
      }
      assert.equal(url,api+'/auth/v1/logout?scope=local');
      assert.equal(init.headers.authorization,'Bearer fake.worker.jwt');
      calls.push('logout');return new Response(null,{status:204});
    }});
  const submit=()=>handler(new Request(api+'/functions/v1/receipt-workspace-inbox',{method:'POST',
    headers:{origin:appOrigin,authorization:'Bearer fake.owner.jwt'},
    body:JSON.stringify({inboxSubmit:args})}),recovery);
  assert.deepEqual(await (await submit()).json(),{id:args.p_id,state:'queued',duplicate:false});
  await task;
  assert.deepEqual(calls,['commit','signin','exact','logout']);
  calls.length=0;task=undefined;duplicate=true;
  assert.equal((await submit()).status,200);assert.equal(task,undefined);assert.deepEqual(calls,['commit']);
  calls.length=0;denied=true;
  assert.equal((await submit()).status,403);assert.deepEqual(calls,[]);
  denied=false;duplicate=false;wrongWorker=true;task=undefined;
  assert.equal((await submit()).status,200);await task;
  assert.deepEqual(calls,['commit','signin','logout']);
  calls.length=0;wrongWorker=false;denied=true;task=undefined;
  const review=()=>handler(new Request(api+'/functions/v1/receipt-workspace-inbox',{method:'POST',
    headers:{origin:appOrigin,authorization:'Bearer fake.reviewer.jwt'},body:JSON.stringify({inboxReview:{
      p_project:route.projectId,p_id:args.p_id,p_date:'2026-11-16',p_cents:599,p_litres:null}})}),recovery);
  assert.equal((await review()).status,403);assert.equal(task,undefined);assert.deepEqual(calls,['review']);
  calls.length=0;denied=false;
  assert.deepEqual(await (await review()).json(),{status:'posted'});
  await task;
  assert.deepEqual(calls,['review','signin','deliver-approved','logout']);

});

for (const dynamic of [false,true]) test(dynamic
  ? 'a new project route archives an approved fuel original without invented travel data'
  : 'single submission sends one scanned synthetic original to its accounting folder',async()=>{
  const {deps,state,receipt} = fixture();
  const [projectId,ownerId,receiptId,object,leaseId] = [1,2,3,4,5].map(n=>`00000000-0000-4000-8000-00000000000${n}`);
  const {privateKey} = await webcrypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',
    modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
  const pem = Buffer.from(await webcrypto.subtle.exportKey('pkcs8',privateKey)).toString('base64');
  const api = 'https://supabase.example.test';
  const route = {projectId,ownerId,routeKey:'fake-recovery-route',registryId:'fake-recovery-registry',
    driveId:deps.driveId,rootId:deps.rootId,...(dynamic?{scanAuthorized:true,pendingSince:null}:{})};
  const kind=dynamic?'fuel':'non_fuel';
  const template=dynamic?{...route,projectId:'00000000-0000-4000-8000-000000000011',
    ownerId:'00000000-0000-4000-8000-000000000012',routeKey:'old-template'}:route;
  const paths = [], claims = [], ops = [], allocations = new Map();
  const inboxLease="00000000-0000-4000-8000-000000000098";
  let task, posted=false;
  const recovery = {secret:'ab'.repeat(32),authUserId:'00000000-0000-4000-8000-000000000099',
    storageEmail:'storage@example.test',storagePassword:'fixture-only',
    ...(dynamic?{routes:async(project,owner)=>{
      assert.deepEqual([project,owner],[projectId,ownerId]);
      return [{...route,templateRouteKey:template.routeKey}];
    }}:{}),
    claimDue:async()=>assert.fail('Must not claim an unrelated receipt'),
    scanFor:scope=>{assert.deepEqual(scope,route);return async({mime,bytes})=>{
      assert.equal(mime,receipt.mimeType);assert.deepEqual(Buffer.from(bytes),await receipt.readOriginal());
      return {uncertainty:false,category:kind,currency:'EUR',receipt_on:receipt.confirmedReceiptDate,amount_eur_cents:599,fuel_litres:null};
    };},
    inbox:async(scope,id,lease,op,data)=>{
      assert.deepEqual(scope,route);assert.equal(id,receiptId);
      if(op==='claim'){assert.equal(lease,null);return {status:'leased',project_id:projectId,owner_id:ownerId,route_key:route.routeKey,registry_id:route.registryId,id,lease:inboxLease,path:object,kind,auto_approve_own:true,requires_review:false,bytes:receipt.size,allow_scan:true,mime:receipt.mimeType,sha256:receipt.sha256};}
      assert.equal(lease,inboxLease);
      if(op==='verify')return 'verified';
      if(op==='reserve')return dynamic?'reserved_batch':'reserved';
      assert.equal(op,'post');assert.deepEqual(data,{category:kind,receipt_on:receipt.confirmedReceiptDate,amount_eur_cents:599,fuel_litres:null});posted=true;return 'posted';
    },worker:async ({p_project,p_receipt,p_owner,p_lease,p_op,p_data}) => {
      if(p_op==='claim'){
      assert.equal(posted,true);
      assert.deepEqual([p_project,p_receipt,p_owner,p_lease],[projectId,receiptId,ownerId,null]);
      claims.push(p_receipt);
      return {project_id:projectId,owner_id:ownerId,receipt_id:receiptId,lease_id:leaseId,
        lease_until:new Date(Date.now()+60000).toISOString(),kind,travel_ready:!dynamic,route_key:route.routeKey,
        registry_external_id:route.registryId,storage_bucket:'gi-real-receipts',storage_object:object,
        original_base64:null,receipt_on:receipt.confirmedReceiptDate,mime:receipt.mimeType,
        size:receipt.size,sha256:receipt.sha256,drive_ref:null};
    }
      assert.deepEqual([p_project,p_receipt,p_owner,p_lease],[projectId,receiptId,ownerId,leaseId]);
      ops.push(p_op);
      if (p_op==='pin') { assert.deepEqual(p_data,[route.driveId,route.rootId]); return true; }
      if (p_op==='check') return true;
      if (p_op==='reserve') {
        const {key,binding,id}=p_data;
        if (id) allocations.set(key,{id,binding});
        return allocations.get(key) ?? null;
      }
      assert.equal(p_op,'finish');
      assert.equal(p_data.id,allocations.get(JSON.stringify(['receipt-workspace:v1','expense',`${projectId}_${receiptId}`])).id);
      return true;
    }};
  const handler = await createReceiptEdgeHandler({supabaseUrl:api,anonKey:'fake-anon',appOrigin:'https://pilot.example.test',
    routesJson:JSON.stringify([template]),googleEmail:'synthetic@fixture.iam.gserviceaccount.com',
    googleKey:`-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,crypto:webcrypto,
    worker:async()=>assert.fail('Must not use the direct worker'),defer:p=>{task=p;},
    fetcher:async (raw,init) => {
      const url=new URL(raw);
      paths.push(url.pathname);
      if (url.origin===api) {
        assert.equal(init.headers.apikey,'fake-anon');
        if(url.pathname.endsWith('/gi_receipt_inbox_submit')) return Response.json({id:receiptId,state:'queued',duplicate:false});
        if(url.pathname==='/auth/v1/token') return Response.json({access_token:'fake.recovery.jwt',user:{id:recovery.authUserId}});
        if(url.pathname==='/auth/v1/logout') return new Response(null,{status:204});
        if (url.pathname==='/auth/v1/user') {
          return Response.json({id:init.headers.authorization==='Bearer fake.recovery.jwt' ? recovery.authUserId : ownerId});
        }
        assert.equal(url.pathname,`/storage/v1/object/authenticated/gi-real-receipts/${object}`);
        assert.equal(init.method ?? 'GET','GET');
        assert.equal(init.headers.authorization,'Bearer fake.recovery.jwt');
        assert.equal(init.headers['x-gi-receipt-lease'],posted?leaseId:inboxLease);
        return new Response(await receipt.readOriginal());
      }
      if (raw==='https://oauth2.googleapis.com/token') {
        return Response.json({token_type:'Bearer',access_token:'fake-google-access',expires_in:3600});
      }
      assert.equal(init.headers.authorization,'Bearer fake-google-access');
      return deps.transport(raw,init);
    }});
  const request=new Request(api+'/functions/v1/receipt-workspace-inbox',{method:'POST',
    headers:{origin:'https://pilot.example.test',authorization:'Bearer fake.owner.jwt'},
    body:JSON.stringify({inboxSubmit:{p_project:projectId,p_id:receiptId,p_purpose:'Synthetic cable',
      p_route:dynamic?'Synthetic A – B':null,p_compensation:false,p_allow_scan:true}})});
  const result=await handler(request,recovery);
  assert.deepEqual(await result.json(),{id:receiptId,state:'queued',duplicate:false});
  assert.ok(task);
  await task;
  assert.equal(posted,true);
  assert.deepEqual(claims,[receiptId]);
  assert.equal(ops.at(-1),'finish');
  assert.equal(state.uploads,1);
  assert.equal(paths.filter(p=>p.startsWith('/storage/')).length,2);
  assert.equal(paths.at(-1),'/auth/v1/logout');
});
