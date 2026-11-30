import test from "node:test";
import assert from "node:assert/strict";
import {deliverReceipt} from "../../supabase/functions/receipt-workspace/workspace.mjs";
test("unconfigured receipt delivery fails closed; not functional acceptance",async()=>{
  await assert.rejects(deliverReceipt({}, "synthetic-expense"), /not implemented|not configured|invalid|required/i);
});
