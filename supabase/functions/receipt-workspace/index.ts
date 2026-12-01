import postgres from "npm:postgres@3.4.7";
import { createReceiptEdgeHandler } from "./runtime.mjs";

const env = Deno.env.get.bind(Deno.env);
const enabled = env("GI_RECEIPT_WORKSPACE_ENABLED") === "true";
function pool(setting:string) {
  if (!enabled) return undefined;
  try {
    const dsn = env(setting);
    if (!dsn) return undefined;
    const url = new URL(dsn);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username ||
        !url.password || url.search || url.hash) return undefined;
    return postgres(dsn,{ssl:{rejectUnauthorized:true},prepare:false,max:2,connect_timeout:5,idle_timeout:20});
  } catch { return undefined; }
}
function runner(sql:ReturnType<typeof pool>) {
  if (!sql) return undefined;
  return ({p_project,p_receipt,p_owner,p_lease,p_op,p_data}: {
    p_project:string; p_receipt:string; p_owner:string; p_lease:string|null; p_op:string; p_data:unknown;
  }) => sql.begin(async tx => {
    await tx`SET LOCAL statement_timeout = '5s'`;
    const [row] = await tx`SELECT private.gi_real_run_original(
      ${p_project}::uuid, ${p_receipt}::uuid, ${p_owner}::uuid, ${p_lease}::uuid,
      ${p_op}::text, ${JSON.stringify(p_data)}::jsonb) AS result`;
    return row.result;
  });
}
const recoverySql = pool('GI_RECEIPT_RECOVERY_DSN');
const recovery = recoverySql && {
  secret:env('GI_RECEIPT_RECOVERY_SECRET'), worker:runner(recoverySql),
  storageEmail:env('GI_RECEIPT_RECOVERY_STORAGE_EMAIL'), storagePassword:env('GI_RECEIPT_RECOVERY_STORAGE_PASSWORD'),
  claimDue:({projectId,ownerId,routeKey,registryId}:{projectId:string;ownerId:string;routeKey:string;registryId:string}) =>
    recoverySql.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const [row] = await tx`SELECT private.gi_real_claim_due_original(
        ${projectId}::uuid, ${ownerId}::uuid, ${routeKey}::text, ${registryId}::text) AS result`;
      return row.result;
    })
};
const handler = await createReceiptEdgeHandler({worker:runner(pool('GI_RECEIPT_WORKER_DSN')),supabaseUrl:env('SUPABASE_URL'),
  anonKey:env('SUPABASE_ANON_KEY'),appOrigin:env('GI_RECEIPT_APP_ORIGIN'),
  routesJson:env('GI_RECEIPT_ROUTES_JSON'),googleEmail:env('GI_RECEIPT_GOOGLE_EMAIL'),
  federation:{audience:env('GI_RECEIPT_WIF_AUDIENCE'), subject:env('GI_RECEIPT_WIF_SUBJECT'),
    email:env('GI_RECEIPT_WIF_EMAIL'), password:env('GI_RECEIPT_WIF_PASSWORD')}});
Deno.serve((request:Request) => handler(request,recovery));
