import test from "node:test";
import assert from "node:assert/strict";
import {createHash, webcrypto} from "node:crypto";
import {MONTHLY_HEADERS, MONTHLY_TEMPLATE, ensureMonthlyTravelSheet, deliverMonthlyFuelReceipt}
  from "../supabase/functions/receipt-workspace/monthly.mjs";
import {createOriginalReceiptRuntime} from "../supabase/functions/receipt-workspace/runtime.mjs";

const FOLDER = "application/vnd.google-apps.folder";
const SPREADSHEET = "application/vnd.google-apps.spreadsheet";
const EXPECTED_HEADERS = ["Data", "Vardas ir pavardė", "Maršrutas", "Kelionės tikslas", "Kuro litrai"];
const digest = value => createHash("sha256").update(value).digest("hex");
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
};

// A synthetic Google provider. Native Sheets intentionally reject client-chosen
// file IDs; original uploads and folders retain their existing reserved IDs.
function googleFixture() {
  const driveId = "synthetic-info-drive";
  const rootId = "synthetic-accounting-root";
  const state = {
    calls: [], nativeCreates: 0, originalUploads: 0, originalReads: 0,
    rowWrites: 0, initializationWrites: 0, generatedIds: 0, addSheetCalls: 0,
    loseCreateResponse: false, loseInitializationResponse: false,
    loseAppendResponse: false, failAppendBefore: false,
    newBooksWithoutTab: false, omitEmptySheets: false, loseAddSheetResponse: false,
    incompleteSearch: false, hiddenNativeSearches: 0, createGate: null, createEntered: null,
  };
  const folder = (id, name, parent) => ({id, name, mimeType: FOLDER,
    driveId, parents: parent ? [parent] : [], trashed: false});
  const files = new Map([
    [rootId, folder(rootId, "Buhalterija")],
    ["synthetic-year-2026", folder("synthetic-year-2026", "2026 m.", rootId)],
    ["synthetic-month-2026-11", folder("synthetic-month-2026-11", "11. lapkritis", "synthetic-year-2026")],
    ["synthetic-month-2026-12", folder("synthetic-month-2026-12", "12. gruodis", "synthetic-year-2026")],
  ]);
  const books = new Map(), media = new Map(), receipts = new Map();
  const driveReservations = new Map(), markerReservations = new Map();
  let nativeSequence = 0;

  function addReceipt(id, overrides = {}) {
    const bytes = Buffer.from(`%PDF-1.4\nSynthetic receipt ${id}\n%%EOF\n`);
    const receipt = {
      expenseId: id, ownerId: "synthetic-owner-one", projectId: "synthetic-project-one",
      confirmedReceiptDate: "2026-11-30", journeyId: "synthetic-shared-journey",
      fuelLitres: 16.5, mimeType: "application/pdf", size: bytes.length,
      sha256: digest(bytes), readOriginal: async () => { state.originalReads++; return bytes; },
      ...overrides,
    };
    receipts.set(id, receipt);
    return receipt;
  }

  function sheetSnapshot(book, includeGridData = true, endRow = 2) {
    if (!book.sheet) return {spreadsheetId: book.id, properties: structuredClone(book.properties),
      ...(state.omitEmptySheets ? {} : {sheets: []})};
    return {spreadsheetId: book.id, properties: structuredClone(book.properties),
      sheets: [{properties: structuredClone(book.sheet), ...(includeGridData ? {
        data: [{startRow: 0, startColumn: 0,
          rowData: [book.headers, ...book.rows].slice(0, endRow).map(values => ({values: structuredClone(values)}))}],
      } : {})}]};
  }

  async function transport(raw, init = {}) {
    const {origin, pathname, searchParams: query} = new URL(raw);
    const method = init.method ?? "GET";
    state.calls.push({origin, pathname, method});
    assert.equal(init.redirect, "error", "Google requests must not follow redirects");
    if (origin === "https://www.googleapis.com") {
      if (pathname === `/drive/v3/drives/${driveId}`) return Response.json({id: driveId});
      if (pathname === "/drive/v3/files/generateIds") {
        return Response.json({ids: [`synthetic-reserved-${++state.generatedIds}`]});
      }
      assert.equal(query.get("supportsAllDrives"), "true");
      if (pathname === "/drive/v3/files" && method === "GET") {
        assert.equal(query.get("corpora"), "drive");
        assert.equal(query.get("driveId"), driveId);
        assert.equal(query.get("includeItemsFromAllDrives"), "true");
        const q = query.get("q") ?? "";
        const parent = /'([^']+)' in parents/.exec(q)?.[1];
        const type = /mimeType\s*=\s*'([^']+)'/.exec(q)?.[1];
        const properties = [...q.matchAll(/appProperties has\s*\{\s*key\s*=\s*'([^']+)'\s+and\s+value\s*=\s*'([^']+)'\s*\}/g)];
        const alternativeName = /or name\s*=\s*'([^']+)'/.exec(q)?.[1];
        let matches = [...files.values()].filter(file => !file.trashed &&
          (!parent || file.parents.includes(parent)) && (!type || file.mimeType === type) &&
          (properties.every(([, key, value]) => file.appProperties?.[key] === value) ||
            alternativeName !== undefined && file.name === alternativeName));
        if (type === SPREADSHEET && state.hiddenNativeSearches > 0) {
          state.hiddenNativeSearches--;
          matches = [];
        }
        return Response.json({files: matches, incompleteSearch: state.incompleteSearch});
      }
      if (pathname === "/drive/v3/files" && method === "POST") {
        const body = JSON.parse(init.body);
        assert.equal(body.parents.length, 1);
        assert.equal(files.get(body.parents[0])?.mimeType, FOLDER);
        if (body.mimeType === FOLDER) {
          assert.match(body.id, /^synthetic-reserved-/);
          if (files.has(body.id)) return new Response(null, {status: 409});
          files.set(body.id, {...body, driveId, trashed: false});
          return Response.json({id: body.id});
        }
        assert.equal(body.mimeType, SPREADSHEET);
        assert.equal(Object.hasOwn(body, "id"), false, "Native Sheets do not accept pre-generated file IDs");
        assert.ok(body.appProperties && Object.keys(body.appProperties).length > 0,
          "A native Sheet needs recoverable creation metadata");
        assert.equal(body.appProperties.gi_monthly_schema, "fuel-monthly-a-e-v2");
        assert.match(body.appProperties.gi_monthly_token, /^[\w-]+$/);
        assert.match(body.appProperties.gi_monthly_month, /^\d{4}-\d{2}$/);
        state.nativeCreates++;
        state.createEntered?.resolve();
        if (state.createGate) await state.createGate.promise;
        const id = `synthetic-monthly-book-${++nativeSequence}`;
        files.set(id, {...body, id, driveId, trashed: false});
        books.set(id, {id, properties: {title: body.name},
          sheet: state.newBooksWithoutTab ? null :
            {sheetId: 0, title: "Sheet1", sheetType: "GRID", gridProperties: {rowCount: 1000, columnCount: 26}},
          headers: [], rows: [], markers: new Map(), formatting: []});
        if (state.loseCreateResponse) {
          state.loseCreateResponse = false;
          throw new Error("Synthetic lost native Sheet creation response");
        }
        return Response.json(files.get(id));
      }
      if (pathname === "/upload/drive/v3/files" && method === "POST") {
        assert.equal(query.get("uploadType"), "multipart");
        const boundary = init.headers["content-type"].split("boundary=")[1];
        const body = Buffer.from(await init.body.arrayBuffer());
        const prefix = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`;
        const middle = `\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`;
        const suffix = `\r\n--${boundary}--\r\n`;
        const split = body.indexOf(middle);
        assert.equal(body.subarray(0, prefix.length).toString(), prefix);
        assert.equal(body.subarray(-suffix.length).toString(), suffix);
        assert.ok(split > prefix.length);
        const file = JSON.parse(body.subarray(prefix.length, split).toString());
        assert.match(file.id, /^synthetic-reserved-/);
        if (files.has(file.id)) return new Response(null, {status: 409});
        const bytes = body.subarray(split + middle.length, -suffix.length);
        files.set(file.id, {...file, driveId, trashed: false, size: String(bytes.length)});
        media.set(file.id, bytes);
        state.originalUploads++;
        return Response.json({id: file.id});
      }
      assert.match(pathname, /^\/drive\/v3\/files\/[\w-]+$/);
      const id = pathname.split("/").at(-1);
      const file = files.get(id);
      if (!file) return new Response(null, {status: 404});
      return query.get("alt") === "media" ? new Response(media.get(id)) : Response.json(file);
    }

    assert.equal(origin, "https://sheets.googleapis.com");
    const matched = /^\/v4\/spreadsheets\/([\w-]+)(.*)$/.exec(pathname);
    assert.ok(matched, "All Sheets calls address an existing native file");
    const [, id, suffix] = matched;
    const book = books.get(id);
    if (!book) return new Response(null, {status: 404});
    if (suffix === "" && method === "GET") return Response.json(sheetSnapshot(book, query.get("includeGridData") === "true"));
    if (suffix === ":getByDataFilter") {
      assert.equal(method, "POST");
      const body = JSON.parse(init.body);
      assert.equal(body.includeGridData, true);
      assert.equal(body.dataFilters.length, 1);
      const range = body.dataFilters[0].gridRange;
      assert.equal(range.sheetId, book.sheet.sheetId);
      assert.equal(range.startRowIndex, 0);
      assert.ok([1, 2].includes(range.endRowIndex));
      assert.equal(range.startColumnIndex, 0);
      assert.equal(range.endColumnIndex, 5);
      return Response.json(sheetSnapshot(book, true, range.endRowIndex));
    }
    if (/^\/developerMetadata\/\d+$/.test(suffix)) {
      const marker = book.markers.get(Number(suffix.split("/").at(-1)));
      return marker ? Response.json(marker) : new Response(null, {status: 404});
    }
    assert.equal(suffix, ":batchUpdate");
    assert.equal(method, "POST");
    const {requests} = JSON.parse(init.body);
    assert.ok(Array.isArray(requests) && requests.length > 0);
    const append = requests.find(request => request.appendCells)?.appendCells;
    const addSheet = requests.find(request => request.addSheet)?.addSheet;
    const markers = requests.flatMap(request => request.createDeveloperMetadata ? [request.createDeveloperMetadata.developerMetadata] : []);
    // Validate the entire batch before applying any part, as the real API does.
    if (markers.some(marker => book.markers.has(marker.metadataId))) return new Response(null, {status: 400});
    if (addSheet) {
      state.addSheetCalls++;
      if (book.sheet?.sheetId === addSheet.properties.sheetId) return new Response(null, {status: 400});
      assert.equal(addSheet.properties.sheetId, 0, "An empty native file gets the recoverable stable tab ID");
      assert.equal(book.sheet, null);
    }
    if (append && state.failAppendBefore) {
      state.failAppendBefore = false;
      return new Response(null, {status: 503});
    }
    if (append) {
      assert.equal(requests.length, 2, "Row and unique marker must be committed atomically");
      assert.equal(markers.length, 1);
      assert.equal(append.sheetId, book.sheet.sheetId);
      assert.equal(append.rows.length, 1);
      assert.equal(append.rows[0].values.length, EXPECTED_HEADERS.length);
      assert.equal(append.fields, "userEnteredValue,userEnteredFormat");
    }
    for (const request of requests) {
      if (request.appendCells) {
        book.rows.push(structuredClone(request.appendCells.rows[0].values));
        state.rowWrites++;
      } else if (request.addSheet) {
        book.sheet = {...structuredClone(request.addSheet.properties), sheetType: "GRID"};
      } else if (request.createDeveloperMetadata) {
        const marker = request.createDeveloperMetadata.developerMetadata;
        book.markers.set(marker.metadataId, structuredClone(marker));
      } else if (request.updateSpreadsheetProperties) {
        Object.assign(book.properties, structuredClone(request.updateSpreadsheetProperties.properties));
      } else if (request.updateSheetProperties) {
        const properties = structuredClone(request.updateSheetProperties.properties);
        if (properties.gridProperties) properties.gridProperties = {...book.sheet.gridProperties, ...properties.gridProperties};
        Object.assign(book.sheet, properties);
      } else if (request.updateCells) {
        const update = request.updateCells;
        assert.equal(update.rows.length, 1, "Initialization must not rewrite historical rows");
        assert.equal(update.start?.rowIndex ?? update.range?.startRowIndex, 0);
        book.headers = structuredClone(update.rows[0].values);
      } else if (request.repeatCell || request.updateDimensionProperties ||
                 request.autoResizeDimensions || request.setBasicFilter) {
        book.formatting.push(structuredClone(request));
      } else {
        assert.fail(`Unexpected Sheets mutation: ${Object.keys(request).join(", ")}`);
      }
    }
    if (append) {
      if (state.loseAppendResponse) {
        state.loseAppendResponse = false;
        throw new Error("Synthetic lost monthly append response");
      }
    } else if (addSheet) {
      if (state.loseAddSheetResponse) {
        state.loseAddSheetResponse = false;
        throw new Error("Synthetic lost addSheet response");
      }
    } else {
      state.initializationWrites++;
      if (state.loseInitializationResponse) {
        state.loseInitializationResponse = false;
        throw new Error("Synthetic lost monthly initialization response");
      }
    }
    return Response.json({replies: requests.map(() => ({}))});
  }

  const deps = {
    driveId, rootId, crypto: webcrypto, transport,
    loadAuthorizedReceipt: async id => receipts.get(id),
    reserveDriveId: async (key, binding, generate) => {
      if (!driveReservations.has(key)) {
        driveReservations.set(key, Promise.resolve().then(async () => ({id: await generate(), binding})));
      }
      return driveReservations.get(key);
    },
    reserveSheetMarker: async (key, book, binding) => {
      if (!markerReservations.has(key)) markerReservations.set(key, {id: markerReservations.size + 1, book, binding});
      const marker = markerReservations.get(key);
      assert.equal(marker.book, book, "A retry cannot silently change its monthly book");
      return marker;
    },
  };
  return {deps, state, files, books, media, receipts, markerReservations, addReceipt};
}

function monthlyFixture() {
  const f = googleFixture();
  const months = new Map(), facts = new Map(), checkpoints = [], monthlyCalls = [];
  let tokenSequence = 0;
  const keyOf = data => `${data.monthFolderId}/${data.monthKey}`;

  function client(workerId) {
    return async (op, data) => {
      monthlyCalls.push({workerId, op, data: structuredClone(data)});
      assert.match(data.monthKey, /^\d{4}-\d{2}$/);
      assert.equal(f.files.get(data.monthFolderId)?.mimeType, FOLDER);
      const key = keyOf(data);
      let record = months.get(key);
      if (op === "acquire") {
        if (!record) {
          record = {status: "prepare", creationToken: `synthetic-creation-token-${++tokenSequence}`,
            creationStarted: false, spreadsheetId: null, sheetId: null, templateFingerprint: null,
            headerRow: 1, owner: workerId};
          months.set(key, record);
        }
        if (record.status !== "ready" && record.owner !== workerId) return {status: "busy"};
        return structuredClone(record);
      }
      assert.ok(record, "A month must be acquired before modifying its durable target");
      assert.equal(record.owner, workerId, "Only the current month lease can provision a target");
      if (op === "start_create") {
        if (record.creationStarted) return false;
        record.creationStarted = true;
        return true;
      }
      if (op === "register") {
        if (record.spreadsheetId) assert.equal(data.spreadsheetId, record.spreadsheetId);
        assert.ok(f.books.has(data.spreadsheetId));
        record.spreadsheetId = data.spreadsheetId;
        if (data.sheetId !== null) {
          assert.ok(Number.isInteger(data.sheetId));
          record.sheetId = data.sheetId;
        }
        return true;
      }
      assert.equal(op, "ready");
      assert.equal(data.spreadsheetId, record.spreadsheetId);
      assert.equal(data.sheetId, record.sheetId);
      assert.equal(data.headerRow, 1);
      assert.deepEqual(data.headers, EXPECTED_HEADERS);
      assert.equal(data.title, "Kelionės");
      assert.equal(data.templateFingerprint, digest(JSON.stringify([
        "fuel-monthly-a-e-v2", data.spreadsheetId, data.sheetId, data.title, 1, EXPECTED_HEADERS,
      ])));
      Object.assign(record, structuredClone(data), {status: "ready"});
      return true;
    };
  }

  function addFuelReceipt(id, receiptOverrides = {}, factOverrides = {}) {
    const receipt = f.addReceipt(id, receiptOverrides);
    facts.set(id, {receiptDate: receipt.confirmedReceiptDate, fullName: "Ąžuolas Žemaitis",
      route: "Vilnius → Šilėnai → Vilnius", purpose: "Savanorių veikla", litres: receipt.fuelLitres,
      ...factOverrides});
    return receipt;
  }

  Object.assign(f.deps, {
    monthly: client("worker-one"),
    loadMonthlyFacts: async (ownerId, receiptId) => {
      assert.equal(ownerId, f.receipts.get(receiptId)?.ownerId);
      return structuredClone(facts.get(receiptId));
    },
    onDriveVerified: async result => {
      assert.ok(f.files.has(result.driveFileId));
      checkpoints.push(structuredClone(result));
    },
  });
  const ensure = (overrides = {}) => ensureMonthlyTravelSheet({driveId: f.deps.driveId,
    monthFolderId: "synthetic-month-2026-11", monthKey: "2026-11", crypto: webcrypto,
    transport: f.deps.transport, monthly: f.deps.monthly, ...overrides});
  return {...f, months, facts, checkpoints, monthlyCalls, client, addFuelReceipt, ensure};
}

test("monthly travel uses five columns and one receipt-date book across owners and projects", async () => {
  assert.equal(MONTHLY_TEMPLATE, "fuel-monthly-a-e-v2");
  assert.deepEqual(MONTHLY_HEADERS, EXPECTED_HEADERS);
  const f = monthlyFixture();
  const first = f.addFuelReceipt("project-one_receipt-one", {submittedAt: "2026-12-05T12:00:00Z"});
  const second = f.addFuelReceipt("project-two_receipt-two", {projectId: "synthetic-project-two",
    ownerId: "synthetic-owner-two", confirmedReceiptDate: "2026-11-02", journeyDate: "2026-12-01"},
  {fullName: "Rūta Petrauskaitė"});
  const november = await deliverMonthlyFuelReceipt(f.deps, first.expenseId);
  const sameMonth = await deliverMonthlyFuelReceipt(f.deps, second.expenseId);
  assert.equal(november.status, "sheets_verified");
  assert.equal(sameMonth.spreadsheetId, november.spreadsheetId);
  assert.equal(november.monthKey, "2026-11");
  assert.equal(november.monthFolderId, "synthetic-month-2026-11");
  assert.equal(f.state.nativeCreates, 1);
  assert.deepEqual(f.files.get(november.spreadsheetId).parents, [november.monthFolderId]);
  assert.deepEqual(f.files.get(november.driveFileId).parents, [november.monthFolderId]);
  assert.deepEqual(f.books.get(november.spreadsheetId).rows.map(row => row[0].userEnteredValue),
    [{stringValue: "2026-11-30"}, {stringValue: "2026-11-02"}]);

  for (const date of ["2026-12-31", "2027-01-01"]) {
    const receipt = f.addFuelReceipt(`project-one_receipt-${date}`, {confirmedReceiptDate: date});
    const result = await deliverMonthlyFuelReceipt(f.deps, receipt.expenseId);
    assert.equal(result.monthKey, date.slice(0, 7));
    assert.notEqual(result.spreadsheetId, november.spreadsheetId);
    assert.deepEqual(f.files.get(result.spreadsheetId).parents, [result.monthFolderId]);
    const year = f.files.get(f.files.get(result.monthFolderId).parents[0]);
    assert.equal(year.name, `${date.slice(0, 4)} m.`);
  }
  assert.equal(f.state.nativeCreates, 3);
  assert.equal(f.state.originalUploads, 4);
});

test("simultaneous first receipts lease one monthly native Sheet and reuse its target", {timeout: 5000}, async () => {
  const f = monthlyFixture();
  f.state.createGate = deferred();
  f.state.createEntered = deferred();
  const first = f.ensure();
  try {
    await Promise.race([f.state.createEntered.promise, first.then(() => assert.fail("Creation was not held"))]);
    await assert.rejects(f.ensure({monthly: f.client("worker-two")}), error => error.code === "MONTHLY_BUSY");
    assert.equal(f.state.nativeCreates, 1);
  } finally {
    f.state.createGate.resolve();
  }
  const target = await first;
  const later = await f.ensure({monthly: f.client("worker-two")});
  assert.equal(later.spreadsheetId, target.spreadsheetId);
  assert.equal(f.months.size, 1);
  assert.equal(f.state.nativeCreates, 1);
});

test("lost native creation acknowledgement reconciles its token and never blindly creates again", async () => {
  const f = monthlyFixture();
  f.state.loseCreateResponse = true;
  await assert.rejects(f.ensure(), /lost native Sheet creation response/);
  assert.equal(f.state.nativeCreates, 1);
  assert.equal([...f.months.values()][0].creationStarted, true);
  f.state.hiddenNativeSearches = 1;
  await assert.rejects(f.ensure());
  assert.equal(f.state.nativeCreates, 1, "An uncertain creation cannot be retried as a fresh create");
  const target = await f.ensure();
  assert.equal(target.spreadsheetId, [...f.books.keys()][0]);
  assert.equal(f.state.nativeCreates, 1);
  assert.equal([...f.months.values()][0].status, "ready");
  assert.equal(f.files.get(target.spreadsheetId).appProperties.gi_monthly_month, "2026-11");
});

test("a lost initialization acknowledgement keeps the registered file and its existing rows", async () => {
  const f = monthlyFixture();
  f.state.loseInitializationResponse = true;
  await assert.rejects(f.ensure(), /lost monthly initialization response/);
  const record = [...f.months.values()][0];
  assert.ok(record.spreadsheetId, "Persist the returned file ID before initializing Sheets");
  const book = f.books.get(record.spreadsheetId);
  const historical = [{userEnteredValue: {stringValue: "2026-11-01"}},
    {userEnteredValue: {stringValue: "Istorinis vardas"}}, {userEnteredValue: {stringValue: "A → B"}},
    {userEnteredValue: {stringValue: "Ankstesnė kelionė"}}, {userEnteredValue: {numberValue: 3.125}}];
  book.rows.push(structuredClone(historical));
  const target = await f.ensure();
  assert.equal(target.spreadsheetId, record.spreadsheetId);
  assert.equal(f.state.nativeCreates, 1);
  assert.deepEqual(book.rows, [historical]);
  assert.deepEqual(book.headers.map(cell => cell.userEnteredValue?.stringValue), EXPECTED_HEADERS);
});

test("an empty native workbook with omitted sheets recovers a lost addSheet acknowledgement without adding again", async () => {
  const f = monthlyFixture();
  Object.assign(f.state, {newBooksWithoutTab: true, omitEmptySheets: true, loseAddSheetResponse: true});
  await assert.rejects(f.ensure(), /lost addSheet response/);
  const record = [...f.months.values()][0];
  assert.ok(record.spreadsheetId, "The native file ID is durable before adding its first tab");
  assert.equal(record.sheetId, null, "The lost response has not yet acknowledged the new tab");
  assert.equal(f.books.get(record.spreadsheetId).sheet.sheetId, 0);
  assert.equal(f.state.addSheetCalls, 1);
  assert.equal(f.state.initializationWrites, 0);
  const target = await f.ensure();
  assert.equal(target.spreadsheetId, record.spreadsheetId);
  assert.equal(target.sheetId, 0);
  assert.equal(f.state.nativeCreates, 1);
  assert.equal(f.state.addSheetCalls, 1, "Retry must discover the existing stable tab through metadata GET");
  assert.equal(f.state.initializationWrites, 1);
  assert.equal([...f.months.values()][0].status, "ready");
  assert.deepEqual(f.books.get(target.spreadsheetId).headers.map(cell => cell.userEnteredValue?.stringValue), EXPECTED_HEADERS);
});

test("an acknowledged Drive original and lost row acknowledgement retry without duplicate rows", async () => {
  const f = monthlyFixture();
  const receipt = f.addFuelReceipt("project-one_receipt-lost-ack");
  f.state.loseAppendResponse = true;
  await assert.rejects(deliverMonthlyFuelReceipt(f.deps, receipt.expenseId), /lost monthly append response/);
  assert.equal(f.checkpoints.length, 1, "The original must be durably acknowledged before the Sheets append");
  assert.equal(f.state.rowWrites, 1);
  const results = await Promise.all([
    deliverMonthlyFuelReceipt({...f.deps}, receipt.expenseId),
    deliverMonthlyFuelReceipt({...f.deps, monthly: f.client("worker-two")}, receipt.expenseId),
  ]);
  assert.ok(results.every(result => result.status === "sheets_verified"));
  assert.equal(results[0].driveFileId, f.checkpoints[0].driveFileId);
  assert.equal(results[0].spreadsheetId, results[1].spreadsheetId);
  assert.equal(f.state.originalUploads, 1);
  assert.equal(f.state.rowWrites, 1);
  assert.equal(f.markerReservations.size, 1);
  assert.deepEqual([...f.markerReservations.keys()],
    [JSON.stringify(["fuel-receipt-monthly:v2", receipt.expenseId])]);
});

test("two genuine fuel purchases for the same journey retain both litres and immutable row bindings", async () => {
  const f = monthlyFixture();
  const first = f.addFuelReceipt("project-one_receipt-first");
  const second = f.addFuelReceipt("project-one_receipt-second", {fuelLitres: 8.25});
  assert.equal(first.journeyId, second.journeyId);
  const target = await deliverMonthlyFuelReceipt(f.deps, first.expenseId);
  await deliverMonthlyFuelReceipt(f.deps, second.expenseId);
  const book = f.books.get(target.spreadsheetId);
  assert.deepEqual(book.rows.map(row => row[4].userEnteredValue), [{numberValue: 16.5}, {numberValue: 8.25}]);
  assert.equal(f.state.rowWrites, 2);
  assert.equal(f.markerReservations.size, 2);
  const before = structuredClone(book.rows);
  for (const patch of [{fullName: "Kitas patvirtintas vardas"}, {litres: 99.125}]) {
    const saved = structuredClone(f.facts.get(first.expenseId));
    Object.assign(f.facts.get(first.expenseId), patch);
    await assert.rejects(deliverMonthlyFuelReceipt(f.deps, first.expenseId));
    f.facts.set(first.expenseId, saved);
    assert.deepEqual(book.rows, before, "A changed snapshot cannot mutate or duplicate a committed row");
  }
  await deliverMonthlyFuelReceipt(f.deps, first.expenseId);
  assert.equal(f.state.rowWrites, 2);
});

test("drifted headers, formulas, title or fingerprint stop a monthly append", async () => {
  for (const drift of ["headers", "formula", "title", "fingerprint"]) {
    const f = monthlyFixture();
    const receipt = f.addFuelReceipt(`project-one_receipt-drift-${drift}`);
    const target = await f.ensure();
    const book = f.books.get(target.spreadsheetId);
    if (drift === "headers") [book.headers[1], book.headers[2]] = [book.headers[2], book.headers[1]];
    if (drift === "formula") book.headers[0] = {userEnteredValue: {formulaValue: '="Data"'}};
    if (drift === "title") book.sheet.title = "Kitas lapas";
    if (drift === "fingerprint") [...f.months.values()][0].templateFingerprint = "0".repeat(64);
    await assert.rejects(deliverMonthlyFuelReceipt(f.deps, receipt.expenseId));
    assert.equal(f.state.rowWrites, 0);
    assert.equal(f.markerReservations.size, 0);
  }
});

test("literal Lithuanian text and optional litres need no vehicle, personal Sheet or kilometres", async () => {
  const f = monthlyFixture();
  const receipt = f.addFuelReceipt("project-one_receipt-literal", {journeyId: null, fuelLitres: null},
    {fullName: "=Ąžuolas Žemaitis", route: "+Vilnius → Šilėnai", purpose: "@Savanorių veikla", litres: null});
  const result = await deliverMonthlyFuelReceipt(f.deps, receipt.expenseId);
  const book = f.books.get(result.spreadsheetId);
  assert.equal(result.fuelLitres, null);
  assert.deepEqual(book.rows[0].map(cell => cell.userEnteredValue), [
    {stringValue: "2026-11-30"}, {stringValue: "=Ąžuolas Žemaitis"},
    {stringValue: "+Vilnius → Šilėnai"}, {stringValue: "@Savanorių veikla"}, undefined,
  ]);
  const precise = f.addFuelReceipt("project-one_receipt-precise", {journeyId: null, fuelLitres: 12.345});
  await deliverMonthlyFuelReceipt(f.deps, precise.expenseId);
  assert.deepEqual(book.rows[1][4].userEnteredValue, {numberValue: 12.345});
  assert.equal(book.sheet.gridProperties.frozenRowCount, 1);
  assert.equal(book.properties.locale, "lt_LT");
  assert.equal(book.properties.timeZone, "Europe/Vilnius");
  assert.ok(book.rows.every(row => row.every(cell => cell.userEnteredFormat.wrapStrategy === "WRAP")));
  assert.equal(book.rows[1][4].userEnteredFormat.numberFormat.type, "NUMBER");
});

test("trusted ready targets may lack creation metadata but wrong folders and ambiguous recovery fail closed", async () => {
  const f = monthlyFixture();
  const target = await f.ensure();
  delete f.files.get(target.spreadsheetId).appProperties;
  assert.equal((await f.ensure()).spreadsheetId, target.spreadsheetId);
  f.files.get(target.spreadsheetId).parents = ["synthetic-month-2026-12"];
  await assert.rejects(f.ensure());
  assert.equal(f.state.nativeCreates, 1);
  assert.equal(f.state.rowWrites, 0);

  const ambiguous = monthlyFixture();
  ambiguous.state.loseCreateResponse = true;
  await assert.rejects(ambiguous.ensure());
  const created = [...ambiguous.files.values()].find(file => file.mimeType === SPREADSHEET);
  ambiguous.files.set("synthetic-duplicate-book", {...structuredClone(created), id: "synthetic-duplicate-book"});
  await assert.rejects(ambiguous.ensure());
  assert.equal(ambiguous.state.nativeCreates, 1);
  assert.equal(ambiguous.state.initializationWrites, 0);
});

test("unconfirmed dates, blank facts and nonnumeric litres fail before original or external writes", async () => {
  for (const patch of [{receiptDate: "2026-12-01"}, {fullName: " "}, {route: " "},
    {purpose: " "}, {litres: "16.5"}, {litres: -1}]) {
    const f = monthlyFixture();
    const receipt = f.addFuelReceipt("project-one_receipt-invalid", {}, patch);
    await assert.rejects(deliverMonthlyFuelReceipt(f.deps, receipt.expenseId));
    assert.equal(f.state.originalReads, 0);
    assert.equal(f.state.originalUploads, 0);
    assert.equal(f.state.nativeCreates, 0);
    assert.equal(f.state.rowWrites, 0);
  }
});

async function monthlyRuntimeFixture() {
  const f = monthlyFixture();
  const [projectId, ownerId, receiptId, scopeId] = [1, 2, 3, 4]
    .map(value => `00000000-0000-4000-8000-00000000000${value}`);
  const expenseId = `${projectId}_${receiptId}`;
  const receipt = f.addFuelReceipt(expenseId, {projectId, ownerId, journeyId: null, fuelLitres: null});
  const route = {projectId, ownerId, registryId: "synthetic-monthly-registry",
    driveId: f.deps.driveId, rootId: f.deps.rootId};
  const facts = f.facts.get(expenseId);
  const job = {
    project_id: projectId, owner_id: ownerId, receipt_id: receiptId,
    kind: "fuel", travel_mode: "monthly_v2", travel_ready: false,
    journey_id: null, vehicle_id: null, fuel_litres: null, drive_ref: null,
    route_key: "synthetic-monthly-route", registry_external_id: route.registryId,
    receipt_on: receipt.confirmedReceiptDate, mime: receipt.mimeType,
    size: receipt.size, sha256: receipt.sha256, storage_bucket: null, storage_object: null,
    original_base64: Buffer.from(await receipt.readOriginal()).toString("base64"),
    monthly: {template: MONTHLY_TEMPLATE, scopeId, driveId: route.driveId, rootId: route.rootId,
      monthKey: facts.receiptDate.slice(0, 7), date: facts.receiptDate, fullName: facts.fullName,
      route: facts.route, purpose: facts.purpose, litres: facts.litres},
  };
  f.state.originalReads = 0;
  const allocations = new Map(), ops = [];
  const runtimeState = {terminal: false, attempts: 0, retries: 0, deferred: 0, storageReads: 0};
  let marker;
  const worker = async ({p_project, p_receipt, p_owner, p_lease, p_op, p_data}) => {
    assert.deepEqual([p_project, p_receipt, p_owner], [projectId, receiptId, ownerId]);
    ops.push(p_op);
    if (p_op === "claim") {
      assert.equal(p_lease, null);
      if (runtimeState.terminal) return null;
      runtimeState.attempts++;
      job.lease_id = webcrypto.randomUUID();
      return {...job, lease_until: new Date(Date.now() + 60000).toISOString()};
    }
    assert.equal(p_lease, job.lease_id);
    if (p_op === "pin") {
      assert.deepEqual(p_data, [route.driveId, route.rootId]);
      return true;
    }
    if (p_op === "check") return true;
    if (p_op === "reserve") {
      const {id, key, binding} = p_data;
      if (id && !allocations.has(key)) allocations.set(key, {id, binding});
      return allocations.get(key) ?? null;
    }
    if (p_op === "checkpoint_drive") {
      assert.equal(p_data.id, allocations.get(JSON.stringify(["receipt-workspace:v1", "expense", expenseId])).id);
      if (job.drive_ref) assert.equal(p_data.id, job.drive_ref);
      job.drive_ref = p_data.id;
      return true;
    }
    if (p_op === "monthly_reserve_sheet") {
      assert.ok(job.drive_ref);
      assert.ok(f.books.has(p_data.book));
      assert.match(p_data.binding, /^[a-f0-9]{64}$/);
      const reserved = await f.deps.reserveSheetMarker(
        JSON.stringify(["fuel-receipt-monthly:v2", expenseId]), p_data.book, p_data.binding);
      marker = {id: reserved.id, binding: reserved.binding};
      return marker;
    }
    if (p_op === "monthly_finish_sheets") {
      assert.deepEqual(p_data, marker);
      assert.equal(f.state.rowWrites, 1);
      assert.ok([...f.books.values()].some(book => book.markers.get(marker.id)?.metadataValue === marker.binding));
      runtimeState.terminal = true;
      return true;
    }
    if (p_op.startsWith("monthly_")) {
      assert.ok(job.drive_ref, "No monthly provider work before the durable original checkpoint");
      return f.client(job.lease_id)(p_op.slice("monthly_".length), p_data);
    }
    if (p_op === "defer_monthly") {
      runtimeState.deferred++;
      runtimeState.attempts--;
      return true;
    }
    assert.equal(p_op, "retry");
    runtimeState.retries++;
    return true;
  };
  const runtime = createOriginalReceiptRuntime({crypto: webcrypto,
    routes: new Map([[job.route_key, route]]),
    authorize: async token => token === "synthetic-monthly-owner-proof" ? ownerId : null,
    storageRead: async () => {
      runtimeState.storageReads++;
      assert.fail("An inline original must not read Storage");
    },
    transport: async (url, init) => {
      assert.ok(init.signal instanceof AbortSignal, "Every provider call needs the checked receipt lease");
      const request = new URL(url);
      if (request.origin === "https://sheets.googleapis.com" && request.pathname.endsWith(":batchUpdate")) {
        assert.ok(job.drive_ref, "Sheet setup and append both follow the durable original checkpoint");
      }
      return f.deps.transport(url, init);
    }, worker,
  });
  return {...f, job, route, ops, runtimeState, runtime,
    args: {projectId, receiptId, token: "synthetic-monthly-owner-proof"}};
}

test("monthly_v2 runtime with no vehicle or journey recovers a lost append and becomes terminal", async () => {
  const f = await monthlyRuntimeFixture();
  assert.equal(f.job.travel_ready, false);
  assert.equal(f.job.journey_id, null);
  assert.equal(f.job.vehicle_id, null);
  f.state.loseAppendResponse = true;
  assert.equal(await f.runtime(f.args), "retry");
  const checkpoint = f.job.drive_ref;
  assert.ok(checkpoint);
  assert.equal(f.runtimeState.retries, 1);
  assert.equal(f.runtimeState.terminal, false);
  assert.equal(f.state.rowWrites, 1);
  assert.ok(f.ops.indexOf("checkpoint_drive") < f.ops.indexOf("monthly_acquire"));
  assert.equal(await f.runtime(f.args), "sheets_recorded");
  assert.equal(f.job.drive_ref, checkpoint);
  assert.equal(f.state.originalUploads, 1);
  assert.equal(f.state.rowWrites, 1);
  assert.equal(f.runtimeState.terminal, true);
  assert.equal(f.runtimeState.storageReads, 0);
  assert.equal(f.ops.includes("fuel_target"), false, "Monthly work must not require a legacy personal mapping");
  const providerCalls = f.state.calls.length;
  assert.equal(await f.runtime(f.args), "not_claimed");
  assert.equal(f.state.calls.length, providerCalls);
});

test("monthly runtime rejects a snapshot outside its approved root before provider access", async () => {
  const f = await monthlyRuntimeFixture();
  f.job.monthly.rootId = "synthetic-other-accounting-root";
  assert.equal(await f.runtime(f.args), "retry");
  assert.deepEqual(f.ops, ["claim", "retry"]);
  assert.equal(f.runtimeState.storageReads, 0);
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.state.originalUploads + f.state.nativeCreates + f.state.rowWrites, 0);
  assert.equal(f.job.drive_ref, null);
});

test("monthly runtime defers a busy month without consuming a retry attempt or duplicating the original", async () => {
  const f = await monthlyRuntimeFixture();
  const competingWorker = f.client("synthetic-competing-month-lease");
  await competingWorker("acquire", {monthFolderId: "synthetic-month-2026-11", monthKey: "2026-11"});
  assert.equal(await f.runtime(f.args), "retry");
  assert.equal(f.runtimeState.deferred, 1);
  assert.equal(f.runtimeState.retries, 0);
  assert.equal(f.runtimeState.attempts, 0);
  assert.equal(f.ops.at(-1), "defer_monthly");
  assert.ok(f.job.drive_ref);
  assert.equal(f.state.originalUploads, 1);
  assert.equal(f.state.nativeCreates + f.state.rowWrites, 0);
  await f.ensure({monthly: competingWorker});
  assert.equal(await f.runtime(f.args), "sheets_recorded");
  assert.equal(f.state.originalUploads, 1);
  assert.equal(f.state.nativeCreates, 1);
  assert.equal(f.state.rowWrites, 1);
  assert.equal(f.runtimeState.retries, 0);
  assert.equal(f.runtimeState.attempts, 1);
});
