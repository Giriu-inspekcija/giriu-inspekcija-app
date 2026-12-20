import * as reading from "./reading.mjs";
import postgres from "npm:postgres@3.4.7";
import { createReceiptEdgeHandler } from "./runtime.mjs";
import { createSchedulerGate } from "./scheduler-gate.mjs";
import { createInboxScanSelector } from "./inbox.mjs";
import { createReceiptWorker } from "./database.mjs";
import { createOpenAIReceiptScanner, readPilot, PILOT_MODEL } from "../receipt-scan/scan.mjs";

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
const recoverySql = pool('GI_RECEIPT_RECOVERY_DSN');
const scannerKey=env('RECEIPT_SCAN_OPENAI_API_KEY'), scannerModel=env('RECEIPT_SCAN_OPENAI_MODEL');
const pilot=readPilot(env('RECEIPT_SCAN_PILOT'));
const scan=env('RECEIPT_SCAN_ENABLED')==='true'&&scannerKey&&scannerModel===PILOT_MODEL&&pilot
  ? createOpenAIReceiptScanner({reading,apiKey:scannerKey,model:scannerModel,fetchImpl:globalThis.fetch.bind(globalThis),reportFailure:(kind:string)=>console.warn('gi_receipt_ocr_provider_failure',kind)})
  : undefined;
const scanFor=createInboxScanSelector(scan,pilot);

const recovery = recoverySql && {
  secret:env('GI_RECEIPT_RECOVERY_SECRET'), worker:createReceiptWorker(recoverySql),
  scanFor,
  routes: (projectId:string|null=null,ownerId:string|null=null) => recoverySql.begin(async tx => {
    await tx`SET LOCAL statement_timeout = '5s'`;
    const [row] = await tx`SELECT private.gi_receipt_routes(${projectId}::uuid,${ownerId}::uuid) AS result`;
    return row.result;
  }),
  inbox: (route:{projectId:string;ownerId:string;routeKey:string;registryId:string},id:string|null,lease:string|null,op:string,data:unknown) =>
    recoverySql.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const payload = data===null ? null : tx.json(data as never);
      const [row] = await tx`SELECT private.gi_receipt_inbox_worker(
        ${route.projectId}::uuid, ${route.ownerId}::uuid, ${route.routeKey}::text, ${route.registryId}::text,
        ${id}::uuid,${lease}::uuid,${op}::text,${payload}::jsonb) AS result`;
      return row.result;
    }),
  authUserId:env('GI_RECEIPT_RECOVERY_AUTH_USER_ID'),
  storageEmail:env('GI_RECEIPT_RECOVERY_STORAGE_EMAIL'), storagePassword:env('GI_RECEIPT_RECOVERY_STORAGE_PASSWORD'),
  claimDue:({projectId,ownerId,routeKey,registryId}:{projectId:string;ownerId:string;routeKey:string;registryId:string}) =>
    recoverySql.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const [row] = await tx`SELECT private.gi_real_claim_due_original(
        ${projectId}::uuid, ${ownerId}::uuid, ${routeKey}::text, ${registryId}::text) AS result`;
      return row.result;
    })
};
const handler = await createReceiptEdgeHandler({worker:createReceiptWorker(pool('GI_RECEIPT_WORKER_DSN')),supabaseUrl:env('SUPABASE_URL'),
  anonKey:env('SUPABASE_ANON_KEY'),appOrigin:env('GI_RECEIPT_APP_ORIGIN'),
  routesJson:env('GI_RECEIPT_ROUTES_JSON'),googleEmail:env('GI_RECEIPT_GOOGLE_EMAIL'),
  defer:(p:Promise<unknown>)=>(globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil: (p:Promise<unknown>)=>void } }).EdgeRuntime?.waitUntil(p),
  federation:{audience:env('GI_RECEIPT_WIF_AUDIENCE'), subject:env('GI_RECEIPT_WIF_SUBJECT'),
    email:env('GI_RECEIPT_WIF_EMAIL'), password:env('GI_RECEIPT_WIF_PASSWORD')}});
Deno.serve(createSchedulerGate({handler,recovery,supabaseUrl:env('SUPABASE_URL'),anonKey:env('SUPABASE_ANON_KEY'),
  schedulerUserId:env('GI_RECEIPT_CRON_UID'),proofHash:env('GI_RECEIPT_CRON_PROOF_SHA256')}));
