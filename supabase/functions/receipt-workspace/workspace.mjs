// Staged server integration candidate. Not configured and not deployed.
// Google requests must be injectable for synthetic tests. Never embed actual credentials,
// Drive IDs, user IDs, sheet IDs, or trust client-supplied identity or destination.
// Existing authorized receipt ID must determine the source and user mapping server-side.
export async function deliverReceipt(_dependencies, _receiptId) {
  throw new Error("Receipt Workspace integration not implemented");
}
