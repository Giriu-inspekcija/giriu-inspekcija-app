// Disabled staging placeholder. Not deployed. Implement secure scan entrypoint.
Deno.serve(()=>Response.json({status:'not_configured'},{status:503}));
