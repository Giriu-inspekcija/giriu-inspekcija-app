const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export async function sweep(env, send = fetch) {
  const { SUPABASE_ORIGIN, SUPABASE_PUBLIC_KEY, RECOVERY_ACCOUNT, RECOVERY_PASSWORD, RECOVERY_USER_ID, RECOVERY_PROOF } = env;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(SUPABASE_ORIGIN ?? '') ||
      !SUPABASE_PUBLIC_KEY || !RECOVERY_ACCOUNT || !RECOVERY_PASSWORD ||
      !UUID.test(RECOVERY_USER_ID ?? '') || !/^[a-f0-9]{64}$/.test(RECOVERY_PROOF ?? '')) {
    return 'invalid_configuration';
  }
  // Workerd does not enable redirect:'error' by default. Manual mode never
  // follows redirects, and every non-2xx response below is rejected.
  const opts = { method:'POST', redirect:'manual', cache:'no-store' };
  const apikey = SUPABASE_PUBLIC_KEY;
  const grant = await send(SUPABASE_ORIGIN + '/auth/v1/token?grant_type=password', {
    ...opts, headers:{apikey, 'content-type':'application/json'},
    body:JSON.stringify({ email:RECOVERY_ACCOUNT, password:RECOVERY_PASSWORD }),
    signal:AbortSignal.timeout(8000),
  });
  if (!grant.ok) return 'login_failed';
  const session = await grant.json();
  if (typeof session.access_token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(session.access_token) ||
      !Number.isFinite(session.expires_in) || session.expires_in < 90 || session.expires_in > 3600) return 'unexpected_session';
  const authorization = 'Bearer ' + session.access_token;
  let outcome = 'identity_mismatch';
  try {
    if (session.user?.id === RECOVERY_USER_ID) {
      const result = await send(SUPABASE_ORIGIN + '/functions/v1/receipt-workspace-inbox', {
        ...opts, headers:{apikey, authorization, 'content-type':'application/json', 'x-gi-receipt-recovery':RECOVERY_PROOF},
        body:JSON.stringify({sweep:true}), signal:AbortSignal.timeout(50000),
      });
      outcome = result.ok ? 'ok' : 'sweep_failed';
    }
  } finally {
    const revoked = await send(SUPABASE_ORIGIN + '/auth/v1/logout?scope=local', {
      ...opts, headers:{apikey,authorization}, signal:AbortSignal.timeout(8000),
    });
    if (!revoked.ok) throw new Error('receipt_scheduler: session_cleanup_failed');
  }
  return outcome;
}
export default {
  async scheduled(_event, env) {
    let code;
    try { code = await sweep(env); } catch { code = 'request_failed'; }
    if (code !== 'ok') throw new Error('receipt_scheduler: ' + code);
  },
};
