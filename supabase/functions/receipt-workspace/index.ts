import postgres from "npm:postgres@3.4.7";
import { createReceiptEdgeHandler } from "./runtime.mjs";

const env = Deno.env.get.bind(Deno.env);
const enabled = env("GI_RECEIPT_WORKSPACE_ENABLED") === "true";
const worker = (() => {
  if (!enabled) return undefined;
  try {
    const dsn = env("GI_RECEIPT_WORKER_DSN");
    if (!dsn) return undefined;
    const url = new URL(dsn);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username ||
        !url.password || url.search || url.hash) return undefined;
    const sql = postgres(dsn, {ssl:{rejectUnauthorized:true}, prepare:false, max:2,
      connect_timeout:5, idle_timeout:20});
    return async ({p_project,p_receipt,p_owner,p_lease,p_op,p_data}: {
      p_project:string; p_receipt:string; p_owner:string; p_lease:string|null; p_op:string; p_data:unknown;
    }) => sql.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const [row] = await tx`SELECT private.gi_real_run_original(
        ${p_project}::uuid, ${p_receipt}::uuid, ${p_owner}::uuid, ${p_lease}::uuid,
        ${p_op}::text, ${JSON.stringify(p_data)}::jsonb) AS result`;
      return row.result;
    });
  } catch { return undefined; }
})();

Deno.serve(await createReceiptEdgeHandler({worker, supabaseUrl:env("SUPABASE_URL"),
  anonKey:env("SUPABASE_ANON_KEY"), appOrigin:env("GI_RECEIPT_APP_ORIGIN"),
  routesJson:env("GI_RECEIPT_ROUTES_JSON"), googleEmail:env("GI_RECEIPT_GOOGLE_EMAIL"),
  googleKey:env("GI_RECEIPT_GOOGLE_PRIVATE_KEY")}));
