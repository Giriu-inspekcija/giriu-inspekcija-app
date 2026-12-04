// Shared monthly travel logs. Identity, facts, destinations and reservations are
// supplied by the private receipt worker; no client-supplied target is accepted.
import {deliverReceipt} from './workspace.mjs';

export const MONTHLY_TEMPLATE = 'fuel-monthly-a-e-v2';
export const MONTHLY_HEADERS = Object.freeze(['Data','Vardas ir pavardė','Maršrutas','Kelionės tikslas','Kuro litrai']);
const sheetMime = 'application/vnd.google-apps.spreadsheet';
const fileFields = 'id,name,mimeType,driveId,parents,trashed,appProperties';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validSheet = value => Number.isInteger(value) && value >= 0 && value <= 2147483647;
const validText = (value,max=1000) => typeof value === 'string' && value.trim().length > 0 && [...value].length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0,10) === value;
const hash = async (crypto,value) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(JSON.stringify(value)))), b=>b.toString(16).padStart(2,'0')).join('');

function api(transport) {
  return async (url,init={},allowed=[]) => {
    const response = await transport(url,{...init,redirect:'error'});
    if (!response.ok && !allowed.includes(response.status)) throw new Error(`Monthly travel provider request failed (${response.status})`);
    return response;
  };
}
const json = body => ({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});

async function headerSnapshot(request,spreadsheetId,sheetId) {
  const fields = 'spreadsheetId,sheets(properties(sheetId,title,sheetType),data(startRow,startColumn,rowData(values(userEnteredValue))))';
  const result = await (await request(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:getByDataFilter?${new URLSearchParams({fields})}`,
    json({includeGridData:true,dataFilters:[{gridRange:{sheetId,startRowIndex:0,endRowIndex:1,startColumnIndex:0,endColumnIndex:5}}]}))).json();
  const tab = result.sheets?.[0], props = tab?.properties, grid = tab?.data?.[0];
  if (result.spreadsheetId !== spreadsheetId || result.sheets?.length !== 1 || props?.sheetId !== sheetId ||
      props.sheetType !== 'GRID' || !validText(props.title) || (tab.data?.length ?? 0) > 1 ||
      (grid?.startRow ?? 0) !== 0 || (grid?.startColumn ?? 0) !== 0 || (grid?.rowData?.length ?? 0) > 1) {
    throw new Error('Monthly travel sheet structure mismatch');
  }
  const cells = grid?.rowData?.[0]?.values ?? [];
  const blank = cells.every(cell => !cell.userEnteredValue || Object.keys(cell.userEnteredValue).length === 0);
  const matches = cells.length === 5 && cells.every((cell,i) => cell.userEnteredValue?.stringValue === MONTHLY_HEADERS[i] &&
    Object.keys(cell.userEnteredValue).length === 1);
  return {title:props.title,blank,matches};
}

// acquire/start_create are durable DB operations. A native Google Workspace file
// cannot use a pre-generated Drive ID. After an uncertain create we only look up
// its saved token; we never issue another create for that month.
export async function ensureMonthlyTravelSheet({driveId,monthFolderId,monthKey,transport,monthly,crypto=globalThis.crypto}) {
  if (!(driveId === null || validId(driveId)) || !validId(monthFolderId) || !validDate(`${monthKey}-01`) ||
      ![transport,monthly].every(fn=>typeof fn === 'function') || !crypto?.subtle) throw new Error('Invalid monthly travel destination');
  const request = api(transport), scope = {monthFolderId,monthKey};
  const state = await monthly('acquire',scope);
  if (state?.status === 'busy') {
    const error = new Error('Monthly travel sheet is being prepared');
    error.code = 'MONTHLY_BUSY';
    throw error;
  }
  if (!['ready','prepare'].includes(state?.status)) throw new Error('Monthly travel destination not authorized');
  const driveQuery = {supportsAllDrives:'true',fields:fileFields};
  const getFile = async id => (await request(`https://www.googleapis.com/drive/v3/files/${id}?${new URLSearchParams(driveQuery)}`)).json();
  const inFolder = (file,id,mime,parent) => file?.id === id && file.mimeType === mime && file.trashed === false &&
    (file.driveId ?? null) === driveId && (!parent || file.parents?.length === 1 && file.parents[0] === parent);
  if (!inFolder(await getFile(monthFolderId),monthFolderId,'application/vnd.google-apps.folder')) throw new Error('Wrong monthly travel folder');
  let spreadsheetId = state.spreadsheetId, sheetId = state.sheetId;
  const title = 'Kelionės', fileTitle = `Bendras kelionių lapas – ${monthKey}`;
  const validTarget = () => validId(spreadsheetId) && validSheet(sheetId);
  if (state.status !== 'ready') {
    if (!validId(state.creationToken) || typeof state.creationStarted !== 'boolean') throw new Error('Missing monthly creation journal');
    const properties = {gi_monthly_token:state.creationToken,gi_monthly_schema:MONTHLY_TEMPLATE,gi_monthly_month:monthKey};
    const matchesProperties = file => Object.entries(properties).every(([key,value]) => file.appProperties?.[key] === value);
    if (!spreadsheetId) {
      const matches = new Map(), tokens = new Set();
      let pageToken;
      do {
        const query = {supportsAllDrives:'true',includeItemsFromAllDrives:'true',pageSize:'1000',
          ...(driveId === null ? {corpora:'user'} : {corpora:'drive',driveId}),
          q:`'${monthFolderId}' in parents and trashed = false and mimeType = '${sheetMime}' and (appProperties has { key='gi_monthly_token' and value='${state.creationToken}' } or name = '${fileTitle}')`,
          fields:`nextPageToken,incompleteSearch,files(${fileFields})`,...(pageToken ? {pageToken} : {})};
        const page = await (await request(`https://www.googleapis.com/drive/v3/files?${new URLSearchParams(query)}`)).json();
        if (page.incompleteSearch || !Array.isArray(page.files)) throw new Error('Incomplete monthly travel search');
        for (const file of page.files) {
          if (!validId(file.id) || !inFolder(file,file.id,sheetMime,monthFolderId) || !matchesProperties(file)) {
            throw new Error('Unregistered monthly travel sheet already exists');
          }
          matches.set(file.id,file);
        }
        if (matches.size > 1) throw new Error('Ambiguous monthly travel sheets');
        pageToken = page.nextPageToken;
        if (pageToken && tokens.has(pageToken)) throw new Error('Repeated monthly travel search page');
        tokens.add(pageToken);
      } while (pageToken);
      let file = matches.values().next().value;
      if (!file) {
        if (state.creationStarted || await monthly('start_create',scope) !== true) {
          throw new Error('Monthly travel creation result is pending reconciliation');
        }
        // Exactly one create attempt per persisted token, including network loss.
        file = await (await request(`https://www.googleapis.com/drive/v3/files?${new URLSearchParams(driveQuery)}`,
          json({name:fileTitle,mimeType:sheetMime,parents:[monthFolderId],appProperties:properties}))).json();
      }
      spreadsheetId = file?.id;
      if (!validId(spreadsheetId) || !inFolder(file,spreadsheetId,sheetMime,monthFolderId) || !matchesProperties(file)) {
        throw new Error('Monthly travel creation metadata mismatch');
      }
      // Persist the native file ID before another provider request.
      if (await monthly('register',{...scope,spreadsheetId,sheetId:null}) !== true) throw new Error('Monthly travel file checkpoint failed');
    }
    const file = await getFile(spreadsheetId);
    if (!inFolder(file,spreadsheetId,sheetMime,monthFolderId) || !matchesProperties(file)) throw new Error('Monthly travel file moved or replaced');
    const fields = 'spreadsheetId,sheets(properties(sheetId,title,sheetType))';
    let book = await (await request(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?${new URLSearchParams({fields})}`)).json();
    if (book.sheets === undefined) book.sheets = [];
    if (book.spreadsheetId !== spreadsheetId || !Array.isArray(book.sheets) || book.sheets.length > 1) throw new Error('Invalid new monthly workbook');
    if (!book.sheets.length) {
      // Some native creation paths begin without a tab. An explicit stable tab ID
      // makes a lost addSheet response safely recoverable by the next metadata read.
      await request(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
        json({requests:[{addSheet:{properties:{sheetId:0,title,gridProperties:{rowCount:1000,columnCount:5}}}}]}));
      book = await (await request(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?${new URLSearchParams({fields})}`)).json();
    }
    const tab = book.sheets?.[0]?.properties;
    if (book.spreadsheetId !== spreadsheetId || book.sheets?.length !== 1 || !validSheet(tab?.sheetId) || tab.sheetType !== 'GRID' ||
        (sheetId !== null && sheetId !== undefined && sheetId !== tab.sheetId)) throw new Error('Invalid monthly tab');
    sheetId = tab.sheetId;
    if (await monthly('register',{...scope,spreadsheetId,sheetId}) !== true) throw new Error('Monthly travel tab checkpoint failed');
    const header = await headerSnapshot(request,spreadsheetId,sheetId);
    if (!header.blank && !header.matches) throw new Error('Monthly travel headers changed before setup');
    // Only the header is written. Existing body cells are never cleared, resized
    // or rewritten, including after a lost setup response. Body format is set as
    // each real row is appended, avoiding formatted empty rows affecting append.
    const headerFormat = {backgroundColor:{red:0.11,green:0.25,blue:0.19},
      textFormat:{fontFamily:'Arial',fontSize:11,bold:true,foregroundColor:{red:1,green:1,blue:1}},
      wrapStrategy:'WRAP',verticalAlignment:'MIDDLE'};
    const requests = [
      {updateSpreadsheetProperties:{properties:{locale:'lt_LT',timeZone:'Europe/Vilnius'},fields:'locale,timeZone'}},
      {updateSheetProperties:{properties:{sheetId,title,gridProperties:{frozenRowCount:1}},fields:'title,gridProperties.frozenRowCount'}},
      {updateCells:{start:{sheetId,rowIndex:0,columnIndex:0},rows:[{values:MONTHLY_HEADERS.map(value=>({
        userEnteredValue:{stringValue:value},userEnteredFormat:headerFormat}))}],fields:'userEnteredValue,userEnteredFormat'}},
      {updateDimensionProperties:{range:{sheetId,dimension:'ROWS',startIndex:0,endIndex:1},properties:{pixelSize:42},fields:'pixelSize'}},
      {setBasicFilter:{filter:{range:{sheetId,startRowIndex:0,startColumnIndex:0,endColumnIndex:5}}}}
    ];
    for (const [index,pixelSize] of [115,220,400,340,110].entries()) requests.push({updateDimensionProperties:{
      range:{sheetId,dimension:'COLUMNS',startIndex:index,endIndex:index+1},properties:{pixelSize},fields:'pixelSize'}});
    await request(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,json({requests}));
    const verified = await headerSnapshot(request,spreadsheetId,sheetId);
    if (!verified.matches || verified.title !== title) throw new Error('Monthly travel setup not verified');
    const templateFingerprint = await hash(crypto,[MONTHLY_TEMPLATE,spreadsheetId,sheetId,title,1,MONTHLY_HEADERS]);
    const target = {...scope,spreadsheetId,sheetId,title,headerRow:1,headers:[...MONTHLY_HEADERS],templateFingerprint};
    if (await monthly('ready',target) !== true) throw new Error('Monthly travel destination not committed');
    return {...target,template:MONTHLY_TEMPLATE};
  }
  if (!validTarget() || state.headerRow !== 1 || !Array.isArray(state.headers) || state.headers.length !== 5 ||
      state.headers.some((value,i)=>value !== MONTHLY_HEADERS[i]) || !/^[a-f0-9]{64}$/.test(state.templateFingerprint ?? '')) {
    throw new Error('Invalid approved monthly travel target');
  }
  if (!inFolder(await getFile(spreadsheetId),spreadsheetId,sheetMime,monthFolderId)) throw new Error('Wrong approved monthly travel file');
  const header = await headerSnapshot(request,spreadsheetId,sheetId);
  if (!header.matches || header.title !== state.title ||
      await hash(crypto,[MONTHLY_TEMPLATE,spreadsheetId,sheetId,header.title,1,MONTHLY_HEADERS]) !== state.templateFingerprint) {
    throw new Error('Monthly travel fingerprint or headers mismatch');
  }
  return {...scope,spreadsheetId,sheetId,title:header.title,headerRow:1,headers:[...MONTHLY_HEADERS],
    template:MONTHLY_TEMPLATE,templateFingerprint:state.templateFingerprint};
}

export async function deliverMonthlyFuelReceipt(deps,receiptId) {
  const {loadAuthorizedReceipt,loadMonthlyFacts,reserveSheetMarker,monthly,transport,crypto=globalThis.crypto} = deps;
  if (!validId(receiptId) || !crypto?.subtle || ![loadAuthorizedReceipt,loadMonthlyFacts,reserveSheetMarker,monthly,transport].every(fn=>typeof fn === 'function')) {
    throw new Error('Monthly receipt delivery not configured');
  }
  const receipt = await loadAuthorizedReceipt(receiptId);
  if (receipt?.expenseId !== receiptId || !validId(receipt.ownerId)) throw new Error('Monthly receipt delivery not authorized');
  const facts = await loadMonthlyFacts(receipt.ownerId,receiptId);
  if (!facts || !validDate(facts.receiptDate) || facts.receiptDate !== receipt.confirmedReceiptDate ||
      !validText(facts.fullName,200) || !validText(facts.route,500) || !validText(facts.purpose,2000) ||
      !(facts.litres === null || Number.isFinite(facts.litres) && facts.litres > 0)) throw new Error('Invalid confirmed monthly travel facts');
  const cells = [facts.receiptDate,facts.fullName,facts.route,facts.purpose,facts.litres];
  const drive = await deliverReceipt({...deps,loadAuthorizedReceipt:async()=>receipt},receiptId);
  await deps.onDriveVerified?.(drive);
  const target = await ensureMonthlyTravelSheet({...deps,monthFolderId:drive.monthFolderId,monthKey:drive.monthKey});
  const {spreadsheetId,sheetId,templateFingerprint} = target;
  const binding = await hash(crypto,[MONTHLY_TEMPLATE,receipt.ownerId,receiptId,spreadsheetId,sheetId,templateFingerprint,...cells]);
  const marker = await reserveSheetMarker(JSON.stringify(['fuel-receipt-monthly:v2',receiptId]),spreadsheetId,binding);
  if (!Number.isInteger(marker?.id) || marker.id < 1 || marker.id > 2147483647 || marker.binding !== binding) throw new Error('Monthly receipt marker reservation mismatch');
  const request = api(transport), base = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`;
  const metadata = {metadataId:marker.id,metadataKey:'gi_fuel_receipt_monthly_v2',metadataValue:binding,location:{sheetId},visibility:'PROJECT'};
  async function hasMarker() {
    const response = await request(`${base}/developerMetadata/${marker.id}`,{},[404]);
    if (response.status === 404) return false;
    const found = await response.json();
    if (found.metadataId !== marker.id || found.metadataKey !== metadata.metadataKey || found.metadataValue !== binding ||
        found.location?.sheetId !== sheetId || found.visibility !== 'PROJECT') throw new Error('Monthly receipt marker mismatch');
    return true;
  }
  if (!await hasMarker()) {
    const values = cells.map(value=>({...(value === null ? {} : {userEnteredValue:typeof value === 'number' ? {numberValue:value} : {stringValue:value}}),
      userEnteredFormat:{textFormat:{fontFamily:'Arial',fontSize:11},wrapStrategy:'WRAP',verticalAlignment:'TOP',
        ...(typeof value === 'number' ? {numberFormat:{type:'NUMBER',pattern:'0.###'},horizontalAlignment:'RIGHT'} : {})}}));
    // Sheets validates the whole batch atomically. A unique metadata ID prevents
    // duplicate rows across concurrent retries or an acknowledged write lost in transit.
    await request(`${base}:batchUpdate`,json({requests:[
      {appendCells:{sheetId,rows:[{values}],fields:'userEnteredValue,userEnteredFormat'}},
      {createDeveloperMetadata:{developerMetadata:metadata}}
    ]}));
    if (!await hasMarker()) throw new Error('Monthly travel append not verified');
  }
  return {...drive,status:'sheets_verified',spreadsheetId,sheetId,templateFingerprint,fuelLitres:facts.litres};
}
