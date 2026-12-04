const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const states = new Set(['queued','processing','review','posted','declined']);

/** Intake RPC owns authorization, idempotency, confirmation and durable persistence.
 *  Called only after the Edge route has verified the submitting user's session. */
export async function commitReceiptThenKickoff({ input, submit, defer, kickoff }) {
  if (input === null || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== 6 || !uuid(input.p_project) || !uuid(input.p_id) ||
      typeof input.p_purpose !== 'string' || (input.p_route !== null && typeof input.p_route !== 'string') ||
      typeof input.p_compensation !== 'boolean' || typeof input.p_allow_scan !== 'boolean')
    return { status: 400, result: { status: 'invalid_request' } };

  const result = await submit(input);
  if (!result || !uuid(result.id) || !states.has(result.state) ||
      typeof result.duplicate !== 'boolean' || (!result.duplicate && result.id !== input.p_id))
    return { status: 502, result: { status: 'unconfirmed' } };

  // Scheduling is best-effort; losing the Edge instance does not undo intake.
  // Concurrent submissions/retries can process only this exact receipt via its DB lease.
  if (!result.duplicate && result.state === 'queued' &&
      typeof defer === 'function' && typeof kickoff === 'function') {
    try {
      defer(Promise.resolve().then(() => kickoff({projectId:input.p_project, receiptId:result.id})).catch(() => undefined));
    } catch { /* The private queue remains the source of truth for recovery. */ }
  }
  const response={id:result.id,state:result.state,duplicate:result.duplicate};
  if(typeof result.approved==='boolean')response.approved=result.approved;
  if(['approved','pending','declined'].includes(result.approval_state))response.approval_state=result.approval_state;
  return {status:200,result:response};
}
