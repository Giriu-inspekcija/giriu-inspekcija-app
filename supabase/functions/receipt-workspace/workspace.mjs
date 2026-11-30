// Staged server integration candidate. Not configured and not deployed.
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
  if (![driveId, rootId, receiptId].every(validId) ||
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
    return file?.id === id && file.driveId === driveId && file.mimeType === type && file.trashed === false &&
      (!parent || (file.parents?.length === 1 && file.parents[0] === parent));
  }
  const drive = await (await request(`/drive/v3/drives/${driveId}`, {fields:"id"})).json();
  if (drive.id !== driveId) throw new Error("Wrong Shared Drive");
  if (!inDestination(await getFile(rootId), rootId, folderMime)) throw new Error("Wrong Shared Drive root");

  async function findFolder(parent, name) {
    const matches = new Set();
    const tokens = new Set();
    let pageToken;
    do {
      const page = await (await request("/drive/v3/files", {
        ...shared, corpora:"drive", driveId, includeItemsFromAllDrives:"true", pageSize:"1000",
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
  return {expenseId:receiptId, driveFileId:id, status:"drive_verified"};
}
