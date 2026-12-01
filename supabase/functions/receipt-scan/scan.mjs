// Disabled staging placeholder. Implement an injectable fail-closed OCR handler.
export function createReceiptScanHandler(){return async()=>Response.json({status:'not_configured'},{status:503});}
