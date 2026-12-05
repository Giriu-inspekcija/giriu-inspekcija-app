# Technical accounts and the people directory

Receipt automation uses dedicated Supabase Auth identities. The ordinary signup
trigger also creates a pending `gi_profiles` row for each of these identities,
which used to expose them as registrations awaiting human membership approval.

## Classification

The operator-maintained `private.gi_system_accounts` registry separates technical
identities from people. It grants no permissions and has no client write API.
The initial migration resolves these existing, confirmed pending accounts by
their exact email addresses; it never hardcodes generated Auth user IDs.

| Account | Technical purpose |
| --- | --- |
| `gi-receipt-cron@giriuinspekcija.invalid` | Scheduled receipt queue processing |
| `receipts-recovery@giriuinspekcija.lt` | Scoped access to original receipt files during processing and recovery |
| `receipts-tech@giriuinspekcija.lt` | Receipt integration technical identity |

These accounts retain their Auth identities, pending profiles and current worker
permissions. They are excluded from the staff people query, member email lookup
and the actionable registration count in navigation. Their own profiles remain
readable. The existing session gate and all ordinary membership rules remain.

No frontend/cache release is needed: the current app reads the filtered query
when its data refreshes. Ordinary registrations, including unverified users,
remain in the directory under the same rules as before.

## Provisioning another technical identity

After verifying its operational purpose and configuring the required narrow
worker permissions, an operator registers its Auth UUID and purpose in
`private.gi_system_accounts` using a privileged database connection. Classification
must be explicit; do not infer it from missing names, address patterns or
user-editable signup metadata. Do not approve technical identities as volunteers
or reject their registrations just to remove the cards.

Deleting a registry entry restores directory visibility without changing the
underlying Auth user or worker access. This is the narrow operational rollback;
schema rollback is unnecessary for a mistaken classification.

## Verification

`tests/acceptance/system_accounts.mjs` runs from the existing disposable
navigation database fixture. It covers staff and self visibility, real
registrations, the navigation count, protected registry writes, and unchanged
identity/membership/receipt scope. No production receipt or paid OCR call is
needed. After hosted application, verify the live staff query and count while
keeping account records and receipt-reader grants unchanged.
