// Staged Edge Function entry point. Keep disabled until server authorization,
// verified private destination and actual migration/configuration are proven.
import { deliverReceipt } from "./workspace.mjs";
Deno.serve(async (_request: Request) => new Response(
  JSON.stringify({error:"Receipt Workspace integration not configured"}),
  {status:503,headers:{"content-type":"application/json"}}
));
