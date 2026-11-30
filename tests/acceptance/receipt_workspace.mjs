import test from "node:test";
import assert from "node:assert/strict";
import {createHash, webcrypto} from "node:crypto";

function fixture() {
  const folderMime = "application/vnd.google-apps.folder";
  const original = Buffer.from([37, 80, 68, 70, 0, 255, 13, 10]);
  const state = {drive:"fake-drive", loseUpload:false, reads:0, calls:0, uploads:0, folderWrites:0};
  const folder = (id,name,parent,driveId="fake-drive") => ({id,name,parents:parent ? [parent] : [],driveId,mimeType:folderMime,trashed:false});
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
    driveId:"fake-drive", rootId:"fake-root", crypto:webcrypto,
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
        assert.equal(q.get("corpora"),"drive");
        assert.equal(q.get("driveId"),"fake-drive");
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
        files.set(metadata.id,{...metadata,driveId:"fake-drive",trashed:false,size:String(bytes.length)});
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
    await assert.rejects(deliverReceipt(deps,receipt.expenseId),scenario === "month" ? /Ambiguous Drive folder/ : /Wrong Shared Drive/);
    assert.equal(state.uploads + state.folderWrites,0);
  }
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
import {deliverReceipt} from "../../supabase/functions/receipt-workspace/workspace.mjs";
test("unconfigured receipt delivery fails closed; not functional acceptance",async()=>{
  await assert.rejects(deliverReceipt({}, "synthetic-expense"), /not implemented|not configured|invalid|required/i);
});
