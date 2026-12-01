// Production runtime implementation belongs here. Fail closed until explicitly configured.
import {deliverReceipt} from './workspace.mjs';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const providerId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

// authorize must verify the JWT with Supabase Auth and ask the owner-check RPC
// under the same JWT. worker must use the dedicated private SQL boundary.
export function createOriginalReceiptRuntime({authorize, worker, routes, storageRead, transport,
  crypto = globalThis.crypto, now = Date.now} = {}) {
  const configured = routes instanceof Map && routes.size > 0 && crypto?.subtle &&
    [authorize, worker, storageRead, transport].every(fn => typeof fn === 'function');
  return async function run({token, projectId, receiptId} = {}) {
    if (!configured) return 'not_configured';
    if (!uuid(projectId) || !uuid(receiptId)) return 'invalid_request';
    if (typeof token !== 'string' || !token) return 'unauthorized';
    const owner = await authorize(token, projectId, receiptId);
    if (!uuid(owner)) return 'unauthorized';
    let lease = null;
    const call = (op, data = null) => worker({p_project:projectId, p_receipt:receiptId,
      p_owner:owner, p_lease:lease, p_op:op, p_data:data});
    const job = await call('claim');
    if (!job) return 'not_claimed';
    if (job.project_id !== projectId || job.receipt_id !== receiptId || job.owner_id !== owner ||
        job.kind !== 'non_fuel' || !uuid(job.lease_id)) throw new Error('Invalid original delivery claim');
    lease = job.lease_id;
    const deadline = Date.parse(job.lease_until);
    const signal = () => {
      const remaining = Math.floor(deadline - now() - 2000);
      if (!Number.isFinite(remaining) || remaining < 1) throw new Error('Receipt lease budget exhausted');
      return AbortSignal.timeout(Math.min(remaining,10000));
    };
    const check = async () => {
      signal();
      if (await call('check') !== true) throw new Error('Receipt delivery scope changed');
      return signal();
    };
    try {
      const route = routes.get(job.route_key);
      if (route?.projectId !== projectId || route.ownerId !== owner ||
          route.registryId !== job.registry_external_id || ![route.driveId,route.rootId].every(providerId)) {
        throw new Error('No approved receipt route');
      }
      const {driveId,rootId} = route;
      signal();
      if (await call('pin',[driveId,rootId]) !== true) throw new Error('Receipt destination changed');
      // The expense UUID is unique only within a project.
      const expenseId = `${projectId}_${receiptId}`;
      const readOriginal = async () => {
        const requestSignal = await check();
        let bytes;
        if (job.storage_object !== null) {
          if (job.storage_bucket !== 'gi-real-receipts' || !uuid(job.storage_object) || job.original_base64 !== null) {
            throw new Error('Invalid private original reference');
          }
          bytes = await storageRead('gi-real-receipts',job.storage_object,requestSignal);
        } else {
          if (job.storage_bucket !== null || typeof job.original_base64 !== 'string' ||
              job.original_base64.length > 90000) throw new Error('Invalid inline original');
          bytes = Uint8Array.from(atob(job.original_base64),c=>c.charCodeAt(0));
        }
        const at = (start,signature) => signature.every((b,i)=>bytes[start+i]===b);
        const valid = bytes instanceof Uint8Array && (job.mime === 'application/pdf'
          ? at(0,[37,80,68,70,45]) && new TextDecoder().decode(bytes.slice(-1024)).trimEnd().endsWith('%%EOF')
          : job.mime === 'image/jpeg' ? at(0,[255,216,255]) && at(bytes.length-2,[255,217])
          : job.mime === 'image/png' && bytes.length>=45 && at(0,[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]) &&
            at(bytes.length-12,[0,0,0,0,73,69,78,68,174,66,96,130]));
        if (!valid) throw new Error('Invalid original format markers');
        return bytes;
      };
      const result = await deliverReceipt({driveId,rootId,crypto,
        loadAuthorizedReceipt:async id => id === expenseId ? {expenseId, confirmedReceiptDate:job.receipt_on,
          mimeType:job.mime, size:job.size, sha256:job.sha256, readOriginal} : null,
        transport:async (url,init) => transport(url,{...init,signal:await check()}),
        reserveDriveId:async (key,binding,generate) => {
          await check();
          const existing = await call('reserve',{key,binding});
          if (existing) return existing;
          const id = await generate();
          await check();
          return call('reserve',{key,binding,id});
        }
      },expenseId);
      if (job.drive_ref !== null && job.drive_ref !== result.driveFileId) throw new Error('Drive checkpoint mismatch');
      if (await call('finish',{id:result.driveFileId}) === true) return 'drive_stored';
      return 'unconfirmed';
    } catch {
      // Neither provider response bodies nor receipt contents leave this boundary.
      if (await call('retry').catch(()=>false) === true) return 'retry';
      return 'unconfirmed';
    }
  };
}
