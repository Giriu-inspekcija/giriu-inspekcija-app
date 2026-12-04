// Server-side receipt archive and the legacy personal travel-sheet adapter.
// Google requests must be injectable for synthetic tests. Never embed actual credentials,
// Drive IDs, user IDs, sheet IDs, or trust client-supplied identity or destination.
// Existing authorized receipt ID must determine the source and user mapping server-side.
const folderMime = "application/vnd.google-apps.folder";
const fields = "id,name,mimeType,driveId,parents,trashed,size,appProperties";
const months = "sausis vasaris kovas balandis gegužė birželis liepa rugpjūtis rugsėjis spalis lapkritis gruodis".split(" ");
const extensions = {"application/pdf":"pdf", "image/jpeg":"jpg", "image/png":"png"};
const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const normalizeName = value => value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("lt");

// Bind loadAuthorizedReceipt to the authenticated principal or scoped server event.
// It returns a confirmed snapshot and a private, version-pinned readOriginal function.
// reserveDriveId must durably insert-if-absent by key before returning the winning
// {id,binding}, even across workers. It must never overwrite or expire a reservation.
export async function deliverReceipt(deps, receiptId) {
  const {driveId, rootId, transport, loadAuthorizedReceipt, reserveDriveId, crypto = globalThis.crypto} = deps;
  if (!(driveId === null || validId(driveId)) || ![rootId, receiptId].every(validId) ||
      ![transport, loadAuthorizedReceipt, reserveDriveId].every(fn => typeof fn === "function") || !crypto?.subtle) {
    throw new Error("Receipt Workspace integration not configured or invalid receipt ID");
  }
  const receipt = await loadAuthorizedReceipt(receiptId);
  if (!receipt || receipt.expenseId !== receiptId) throw new Error("Receipt delivery not authorized");
  const {confirmedReceiptDate: date, mimeType, size, sha256, readOriginal} = receipt;
  const parsed = typeof date === "string" ? new Date(`${date}T00:00:00Z`) : new Date(NaN);
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000") ||
      !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date ||
      !Object.hasOwn(extensions, mimeType) || !Number.isInteger(size) || size < 1 || size > 10485760 ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) || typeof readOriginal !== "function") {
    throw new Error("Invalid confirmed receipt snapshot");
  }
  const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
  const source = await readOriginal();
  if (!(source instanceof Uint8Array) || source.byteLength !== size) throw new Error("Original receipt size mismatch");
  const bytes = Uint8Array.from(source);
  if (await hash(bytes) !== sha256) throw new Error("Original receipt hash mismatch");

  const shared = {supportsAllDrives:"true"};
  async function request(path, query, init, allowed = []) {
    const url = `https://www.googleapis.com${path}?${new URLSearchParams(query)}`;
    const response = await transport(url, {...init, redirect:"error"});
    if (!response.ok && !allowed.includes(response.status)) throw new Error(`Drive request failed (${response.status})`);
    return response;
  }
  async function getFile(id) {
    const result = await request(`/drive/v3/files/${id}`, {...shared, fields}, {}, [404]);
    return result.status === 404 ? null : result.json();
  }
  async function reserve(parts, attributes) {
    const key = JSON.stringify(["receipt-workspace:v1", ...parts]);
    const binding = JSON.stringify(attributes);
    const reservation = await reserveDriveId(key, binding, async () => {
      const ids = await (await request("/drive/v3/files/generateIds", {count:"1", space:"drive", type:"files"})).json();
      if (!validId(ids.ids?.[0])) throw new Error("Drive did not allocate a file ID");
      return ids.ids[0];
    });
    if (!validId(reservation?.id) || reservation.binding !== binding) throw new Error("Drive reservation mismatch");
    return reservation.id;
  }
  function inDestination(file, id, type, parent) {
    return file?.id === id && (file.driveId ?? null) === driveId && file.mimeType === type && file.trashed === false &&
      (!parent || (file.parents?.length === 1 && file.parents[0] === parent));
  }
  if (driveId !== null) {
    const drive = await (await request(`/drive/v3/drives/${driveId}`, {fields:"id"})).json();
    if (drive.id !== driveId) throw new Error("Wrong Shared Drive");
  }
  if (!inDestination(await getFile(rootId), rootId, folderMime)) throw new Error("Wrong approved receipt root");

  async function findFolder(parent, name) {
    const matches = new Set();
    const tokens = new Set();
    let pageToken;
    do {
      const page = await (await request("/drive/v3/files", {
        ...shared, ...(driveId === null ? {corpora:"user"} : {corpora:"drive",driveId}),
        includeItemsFromAllDrives:"true", pageSize:"1000",
        q:`'${parent}' in parents and trashed = false and mimeType = '${folderMime}'`,
        fields:"nextPageToken,incompleteSearch,files(id,name)", ...(pageToken ? {pageToken} : {})
      })).json();
      if (page.incompleteSearch || !Array.isArray(page.files)) throw new Error("Incomplete Drive folder search");
      for (const file of page.files) if (normalizeName(file.name) === normalizeName(name)) matches.add(file.id);
      if (matches.size > 1) throw new Error("Ambiguous Drive folder");
      pageToken = page.nextPageToken;
      if (pageToken && tokens.has(pageToken)) throw new Error("Repeated Drive page token");
      tokens.add(pageToken);
    } while (pageToken);
    const [id] = matches;
    if (matches.size && !validId(id)) throw new Error("Invalid Drive folder ID");
    return id;
  }
  async function resolveFolder(parent, name) {
    let id = await findFolder(parent, name);
    if (!id) {
      id = await reserve(["folder", driveId, parent, name], [folderMime]);
      if (!await getFile(id)) {
        await request("/drive/v3/files", shared, {
          method:"POST", headers:{"content-type":"application/json"},
          body:JSON.stringify({id, name, mimeType:folderMime, parents:[parent]})
        }, [409]);
      }
      if (await findFolder(parent, name) !== id) throw new Error("Drive folder creation not verified; retry required");
    }
    const file = await getFile(id);
    if (!inDestination(file, id, folderMime, parent) || normalizeName(file.name) !== normalizeName(name)) {
      throw new Error("Wrong Drive folder destination");
    }
    return id;
  }
  const year = await resolveFolder(rootId, `${date.slice(0, 4)} m.`);
  const mm = date.slice(5, 7);
  const month = await resolveFolder(year, `${mm}. ${months[Number(mm) - 1]}`);
  const id = await reserve(["expense", receiptId], [driveId, rootId, month, date, mimeType, size, sha256]);
  let file = await getFile(id);
  if (!file) {
    const metadata = {id, name:`${receiptId}.${extensions[mimeType]}`, mimeType, parents:[month], appProperties:{expenseId:receiptId}};
    const boundary = `receipt_${crypto.randomUUID()}`;
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`, bytes, `\r\n--${boundary}--\r\n`
    ]);
    await request("/upload/drive/v3/files", {...shared, uploadType:"multipart"}, {
      method:"POST", headers:{"content-type":`multipart/related; boundary=${boundary}`}, body
    }, [409]);
    file = await getFile(id);
  }
  if (!inDestination(file, id, mimeType, month) || file.size !== String(size) || file.appProperties?.expenseId !== receiptId) {
    throw new Error("Drive original metadata mismatch");
  }
  const stored = await request(`/drive/v3/files/${id}`, {...shared, alt:"media"});
  const downloaded = await stored.arrayBuffer();
  if (downloaded.byteLength !== size || await hash(downloaded) !== sha256) throw new Error("Drive original byte integrity mismatch");
  return {expenseId:receiptId, driveFileId:id, monthFolderId:month, monthKey:date.slice(0,7), status:"drive_verified"};
}

// Internal event consumer. authenticateConfirmation verifies a server-issued
// credential and returns its authenticated claims, never raw request fields.
// loadConfirmedReceipt returns an immutable snapshot with a lazy private reader.
// kv is a private server-side Deno.Kv-compatible store; clients cannot access its keys.
export function createReceiptConfirmationHandler(deps) {
  const {kv, authenticateConfirmation, loadConfirmedReceipt} = deps;
  if (![authenticateConfirmation, loadConfirmedReceipt, kv?.get, kv?.atomic].every(fn => typeof fn === "function")) {
    throw new Error("Receipt confirmation handler not configured");
  }
  const key = (...parts) => ["receipt-workspace:v1", ...parts];
  const get = k => kv.get(k, {consistency:"strong"});
  async function update(k, decide) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const entry = await get(k);
      const next = await decide(entry.value);
      if (next === entry.value || (await kv.atomic().check(entry).set(k,next).commit()).ok) return next;
    }
    throw new Error("Receipt journal contention; retry required");
  }
  const reserveDriveId = (id, binding, generate) => update(key("drive",id), async current =>
    current ?? {id:await generate(), binding});
  async function reserveSheetMarker(id, book, binding) {
    const markerKey = key("marker",id), counterKey = key("sheet-counter",book);
    for (let attempt = 0; attempt < 16; attempt++) {
      const marker = await get(markerKey);
      if (marker.value !== null) {
        if (marker.value.book !== book || marker.value.binding !== binding) throw new Error("Fuel journey reservation mismatch");
        return marker.value;
      }
      const counter = await get(counterKey);
      const nextId = (counter.value ?? 0) + 1;
      if (!Number.isInteger(nextId) || nextId < 1 || nextId > 2147483647) throw new Error("Sheet marker IDs exhausted");
      const value = {id:nextId, book, binding};
      const commit = await kv.atomic().check(marker,counter).set(markerKey,value).set(counterKey,nextId).commit();
      if (commit.ok) return value;
    }
    throw new Error("Sheet reservation contention; retry required");
  }
  const rank = {pending:0, drive_verified:1, sheets_verified:2};
  return async function handleConfirmation(eventId, credential) {
    const denied = () => new Error("Receipt confirmation not authorized");
    if (!validId(eventId)) throw denied();
    const event = await authenticateConfirmation(credential);
    if (event?.eventId !== eventId || event.type !== "receipt.confirmed" ||
        event.scope !== "receipt.workspace.deliver" || ![event.ownerId,event.expenseId].every(validId)) throw denied();
    const {ownerId, expenseId} = event;
    const receipt = await loadConfirmedReceipt(ownerId,expenseId);
    if (receipt?.ownerId !== ownerId || receipt.expenseId !== expenseId ||
        receipt.confirmationEventId !== eventId || receipt.confirmed !== true) throw denied();
    const {deliveryKind, confirmedReceiptDate, mimeType, size, sha256, journeyId, fuelLitres} = receipt;
    if (deliveryKind !== "original" && deliveryKind !== "fuel") throw new Error("Invalid confirmed delivery kind");
    const journalKey = key("receipt",expenseId);
    const binding = JSON.stringify([eventId, ownerId, deliveryKind, confirmedReceiptDate, mimeType, size, sha256,
      journeyId, fuelLitres, deps.driveId, deps.rootId]);
    const record = result => update(journalKey, current => {
      const status = result?.status ?? "pending";
      if (current && (current.binding !== binding || (result && current.result &&
          current.result.driveFileId !== result.driveFileId))) throw new Error("Receipt journal binding mismatch");
      return current && rank[current.status] >= rank[status] ? current : {binding,status,result:result ?? null};
    });
    const current = await record();
    const fuel = deliveryKind === "fuel";
    if (current.status === (fuel ? "sheets_verified" : "drive_verified")) return current.result;
    const scoped = {...deps, loadAuthorizedReceipt:async id => id === expenseId ? receipt : null,
      reserveDriveId, reserveSheetMarker, onDriveVerified:record};
    const result = await (fuel ? deliverFuelReceipt : deliverReceipt)(scoped,expenseId);
    return (await record(result)).result;
  };
}

// All lookups are server-side. The receipt loader must already be scoped to the
// authenticated principal or confirmation event. Reserve the marker atomically by
// journey key, with a unique positive metadata ID per spreadsheet; never recycle it.
export async function deliverFuelReceipt(deps, receiptId) {
  const {loadAuthorizedReceipt, loadFuelJourney, loadVerifiedVehicle, loadPersonalSheet,
    reserveSheetMarker, transport, crypto = globalThis.crypto} = deps;
  if (!validId(receiptId) || !crypto?.subtle || ![loadAuthorizedReceipt, loadFuelJourney,
    loadVerifiedVehicle, loadPersonalSheet, reserveSheetMarker, transport].every(fn => typeof fn === "function")) {
    throw new Error("Fuel delivery not configured or invalid receipt ID");
  }
  const receipt = await loadAuthorizedReceipt(receiptId);
  if (receipt?.expenseId !== receiptId || !validId(receipt.ownerId)) throw new Error("Receipt delivery not authorized");
  const {ownerId, journeyId, fuelLitres} = receipt;
  const positive = value => Number.isFinite(value) && value > 0;
  if (!validId(journeyId) || !positive(fuelLitres)) throw new Error("Invalid fuel receipt linkage or litres");
  const journey = await loadFuelJourney(ownerId, journeyId);
  const text = value => typeof value === "string" && value.trim().length > 0 && value.length <= 1000;
  const day = journey?.actualDate;
  const date = typeof day === "string" ? new Date(`${day}T00:00:00Z`) : new Date(NaN);
  if (journey?.id !== journeyId || journey.ownerId !== ownerId || !validId(journey.vehicleId) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("0000") || !Number.isFinite(+date) ||
      date.toISOString().slice(0, 10) !== day || !text(journey.purpose) || !text(journey.route) || (journey.actualKm !== null && !positive(journey.actualKm))) {
    throw new Error("Invalid confirmed fuel journey");
  }
  const vehicle = await loadVerifiedVehicle(ownerId, journey.vehicleId);
  if (vehicle?.id !== journey.vehicleId || vehicle.ownerId !== ownerId || vehicle.verified !== true) {
    throw new Error("Vehicle not verified for receipt owner");
  }
  const target = await loadPersonalSheet(ownerId);
  if (target?.ownerId !== ownerId || target.template !== "fuel-a-d-v1" || !validId(target.spreadsheetId) ||
      !Number.isInteger(target.sheetId) || target.sheetId < 0 || target.sheetId > 2147483647) {
    throw new Error("No verified personal fuel sheet mapping");
  }
  const {spreadsheetId, sheetId, headerRow, headers, templateFingerprint} = target;
  if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > 100 || !Array.isArray(headers) ||
      headers.length !== 4 || !headers.every(value => text(value) && value.length <= 160) ||
      new Set(headers).size !== 4 || !/^[a-f0-9]{64}$/.test(templateFingerprint ?? "")) {
    throw new Error("Missing approved fuel template fingerprint or headers");
  }
  const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify(value)))), b => b.toString(16).padStart(2, "0")).join("");
  const mask = "spreadsheetId,sheets(properties(sheetId,title,sheetType),data(startRow,startColumn,rowData(values(userEnteredValue))) )".replaceAll(" ", "");
  const snapshot = await transport(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:getByDataFilter?${new URLSearchParams({fields:mask})}`, {
    method:"POST", redirect:"error", headers:{"content-type":"application/json"},
    body:JSON.stringify({includeGridData:true,dataFilters:[{gridRange:{sheetId,
      startRowIndex:headerRow-1,endRowIndex:headerRow,startColumnIndex:0,endColumnIndex:4}}]})
  });
  if (!snapshot.ok) throw new Error(`Fuel template read failed (${snapshot.status})`);
  const book = await snapshot.json();
  const tab = book.sheets?.[0], props = tab?.properties, grid = tab?.data?.[0];
  const actual = grid?.rowData?.[0]?.values?.map(cell => cell?.userEnteredValue?.stringValue);
  if (book.spreadsheetId !== spreadsheetId || book.sheets?.length !== 1 || props?.sheetId !== sheetId ||
      props.sheetType !== "GRID" || !text(props.title) || tab.data?.length !== 1 ||
      (grid?.startRow ?? 0) !== headerRow-1 || (grid?.startColumn ?? 0) !== 0 ||
      grid.rowData?.length !== 1 || actual?.length !== 4 || actual.some((value,i) => value !== headers[i]) ||
      await hash([target.template,spreadsheetId,sheetId,props.title,headerRow,actual]) !== templateFingerprint) {
    throw new Error("Fuel template fingerprint or headers mismatch");
  }
  const description = journey.routeIncludesPurpose ? journey.route : `${journey.purpose} · ${journey.route}`;
  const cells = [day, description, journey.actualKm, fuelLitres];
  // The first confirmed append supplies the journey row. Additional originals for
  // that journey retain their own litres in their receipt snapshot, not in a second row.
  const binding = await hash([target.template, ownerId, journeyId, vehicle.id, spreadsheetId, sheetId,
    templateFingerprint, ...cells.slice(0,3)]);
  const marker = await reserveSheetMarker(JSON.stringify(["fuel-journey:v1", journeyId]), spreadsheetId, binding);
  if (!Number.isInteger(marker?.id) || marker.id < 1 || marker.id > 2147483647 || marker.binding !== binding) {
    throw new Error("Fuel journey reservation mismatch");
  }
  const drive = await deliverReceipt({...deps, loadAuthorizedReceipt:async () => receipt}, receiptId);
  await deps.onDriveVerified?.(drive);
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`;
  const metadata = {metadataId:marker.id, metadataKey:"gi_fuel_journey_v1", metadataValue:binding,
    location:{sheetId}, visibility:"PROJECT"};
  async function hasMarker() {
    const response = await transport(`${base}/developerMetadata/${marker.id}`, {redirect:"error"});
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`Sheets marker lookup failed (${response.status})`);
    const found = await response.json();
    if (found.metadataId !== metadata.metadataId || found.metadataKey !== metadata.metadataKey ||
        found.metadataValue !== binding || found.location?.sheetId !== sheetId || found.visibility !== metadata.visibility) {
      throw new Error("Sheets journey marker mismatch");
    }
    return true;
  }
  if (!await hasMarker()) {
    // Sheets applies this batch atomically. Reusing the unique metadata ID prevents
    // a second append even if two workers read 404 or the first response is lost.
    const values = cells.map(value => value === null ? {} : {
      userEnteredValue:typeof value === "number" ? {numberValue:value} : {stringValue:value}
    });
    const response = await transport(`${base}:batchUpdate`, {method:"POST", redirect:"error",
      headers:{"content-type":"application/json"}, body:JSON.stringify({requests:[
        {appendCells:{sheetId, rows:[{values}], fields:"userEnteredValue"}},
        {createDeveloperMetadata:{developerMetadata:metadata}}
      ]})
    });
    if (!response.ok) throw new Error(`Sheets append failed (${response.status}); retry required`);
    if (!await hasMarker()) throw new Error("Sheets append not verified; retry required");
  }
  return {...drive, status:"sheets_verified", journeyId, fuelLitres};
}
