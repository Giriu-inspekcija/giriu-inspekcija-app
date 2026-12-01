# GI v4.0 – production activation (#102)

Owner 2026-12-01: finish all already-developed functionality in one actual release; no repeat of the eight accepted V3.2 synthetic packages. Additional API reservation allowance $20. Existing live main b431c025d7d8d0f9ddf293906f04c3233f44b66d, verified public run 46571619225. Prior exact application CI 46564846123,46564846276,46564846117,46564846098 (release candidate cc52c79de12516e130b6a4b6345fe9c5cacd47bf, same application tree as squash merge). New work: actual production schema and runtime wiring only. Do not copy test fixtures into production, activate sensitive residents' data, change existing records, send or sign letters, pay expenses or use real credentials in Git. #30 remains closed. No more agent-framework work. 

## Completion requirements
- Produce reviewed schema-only migration source using the previously tested schema as basis, default closed, no synthetic fixture data. Real stable external registry IDs (validated bounded opaque identifier, exact case-sensitive uniqueness) replace artificial synthetic-only constraint; actual IDs configured outside public repo. Preserve all prior access/revocation/Storage/letter guarantees. Generate actual versioned migration via Supabase CLI and apply to disposable DB once, before separate trusted production deployment.
- Routed expense receipt date explicitly confirmed independently of travel date; fuel litres and verified vehicle/personal sheet mapping server-side, immutable snapshots, correct existing A=DATE, B=purpose+route, C=km, D=litres; no guessed values. Preserve old non-routed receipt flow and all existing tests. 
- Replace 503-only entry point with real authenticated Edge runtime. Use authorized receipt ownership and trusted server configuration, scoped worker-only SQL boundary, durable reservation/lease/retry and idempotent exact-ID Drive/Sheets writes, actual source byte integrity, terminal nonfuel delivery, safe resumption after partial success. Trigger directly on confirmed receipt submission, not hourly ChatGPT; durable bounded recovery path. Missing external configuration fails closed. No broad grants, secret or real ID in public code. Actual restricted Shared Drive and service identity remain admin configuration prerequisites. 
- Test changed integration boundaries and one exact final candidate; no reprogramming accepted functionality. Use injected fake transport only in CI. Existing production data and v3.9.0 remain untouched until trusted release review. Actual migration, private Workspace config, live controlled receipt/Sheet and scoped case/letter checks, public build verification and physical phone checks are the final completion, not a synthetic review.

## Generate and rehearse the schema migration

The canonical input is `tests/acceptance/real_case_prototype.sql` at the exact reviewed commit. From a clean release checkout, the release operator runs `supabase migration new gi_scoped_workspace`, then sets `migration` to the path of that newly generated `supabase/migrations/<timestamp>_gi_scoped_workspace.sql` file and `reviewed_head` to the reviewed commit. Populate only that new file and verify exact equality:

```sh
set -eu
: "${reviewed_head:?Set the reviewed commit}" "${migration:?Set the newly generated migration path}"
git show "${reviewed_head}:tests/acceptance/real_case_prototype.sql" > "$migration"
git show "${reviewed_head}:tests/acceptance/real_case_prototype.sql" | cmp - "$migration"
```

Keep the source transaction intact. Record the source commit, migration version, checksum, and disposable CI evidence. Do not copy fixture seeds or use a database dump as migration input. From an isolated checkout with local Supabase running, rehearse the migration chain once with `supabase db reset --local --no-seed`; verify the gate starts closed, both buckets are private, and no registry, route, or vehicle rows are seeded. Run acceptance that installs the canonical SQL itself on a separate clean disposable stack, not over the migration rehearsal. If the target already has any of these schema objects, stop for a reviewed additive reconciliation; do not replay this initial migration over them. No production apply is part of this procedure.

**Rollback:** If migration installation fails, confirm the schema transaction did not commit and check migration history before retrying. After a committed installation, pause worker triggers and polling, close `private.gi_real_case_gate` (`enabled=false` for the singleton row), and verify scoped RPC and Storage denial and no new claims. Revert to the prior compatible public build with the gate closed. Preserve migration history, queued deliveries, private originals, and letter history; do not drop schema or rewind provider writes as part of rollback. Rehearse recovery from the approved backup in isolation before any separate operator-led restore.

## Deployment handoff (to be completed with exact commands and evidence)
- Actual production backup 46576017492 succeeded; actual isolated restore of approved archive and compatibility still required. 
- Restricted Shared Drive and scoped server identity not yet configured. Previous sheet ID returned 404; verify actual current template and mapping. No backup credential reuse. 
- Prepare one v4.0 release from current main, exclude development worker, preserve closed gate until scoped controlled activation. Rollback by gate close/worker pause and compatible public build, no deletion of originals or historical records. 
