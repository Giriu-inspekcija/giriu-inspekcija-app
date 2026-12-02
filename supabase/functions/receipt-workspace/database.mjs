// Keep the real Postgres.js boundary shared by interactive and recovery calls.
// Let the driver serialize JSON once; a pre-stringified value would become a
// JSON string when PostgreSQL infers the jsonb parameter type.
export function createReceiptWorker(sql) {
  if (!sql) return undefined;
  return ({p_project, p_receipt, p_owner, p_lease, p_op, p_data}) =>
    sql.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const [row] = await tx`SELECT private.gi_real_run_original(
        ${p_project}::uuid, ${p_receipt}::uuid, ${p_owner}::uuid, ${p_lease}::uuid,
        ${p_op}::text, ${tx.json(p_data)}::jsonb) AS result`;
      return row.result;
    });
}
