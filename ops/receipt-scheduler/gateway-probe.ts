// Disposable CI only. No DB, payment, storage, or provider call.
Deno.serve(async (req: Request) => {
  const valid = req.method === 'POST' &&
    /^[a-f0-9]{64}$/.test(req.headers.get('x-gi-receipt-recovery') ?? '') &&
    await req.text() === '{"sweep":true}';
  return new Response(null, {status: valid ? 204 : 403});
});
