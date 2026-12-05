# Full names in registration and accounting

## Behaviour

- Registration asks for a full first name and surname. Both the browser and the
  Auth profile-creation trigger validate the submitted name. Empty names, a
  single word, initials, digits and control characters are rejected.
- Unicode spaces are normalized to ordinary spaces, repeated spaces are
  collapsed and text is normalized to NFC. Diacritics, multiple names,
  hyphenated names and internal apostrophes are supported. Each name segment
  must contain at least two letters; the normalized total is at most 100
  characters. This checks formatting, not legal identity.
- Existing accounts are not automatically renamed. An active signed-in user
  can open **Mano duomenys**, correct their own name and save. An incomplete
  existing name produces a **Papildyti duomenis** reminder.
- A successful save updates the owner's display name and the existing private
  accounting-name mapping. The server chooses the owner from the authenticated
  session; the request never accepts another user's ID.
- The saved name is used in future monthly travel snapshots. Previously saved
  accounting rows and delivered receipt snapshots remain historical records.
- A failed save keeps the entered name in the form. Signing out clears the
  private form and ignores delayed responses belonging to the former session.

## Access boundaries

The own-name RPCs require a confirmed email, active registration and an allowed
current session, including for candidates and users awaiting approval. They do
not change roles, registration approval, expense membership or review rights.
Suspended, rejected, withdrawn, revoked and anonymous access is refused.
Private accounting-name rows remain inaccessible through direct client table
access. The existing verified accounting-name override takes priority when the
user opens the form.

New internal Auth accounts must also provide an appropriate full-name value.
Existing service accounts are unaffected by the signup trigger change.

## Verification and release

Focused checks cover normalization, Lithuanian and other names, initials,
length and control characters. Disposable database checks cover signup,
owner-only updates, session/account restrictions, unchanged authorization and
the name copied into a future receipt snapshot. Browser acceptance covers an
incomplete existing profile, validation before a network write, save/reload and
switching from an invalid registration form back to login.

The migration does not rewrite existing profiles or receipts. Deploy the
reviewed migration before the new public frontend. A frontend rollback can use
the preceding public build; the added own-name RPCs remain compatible with that
build. Do not delete saved identity corrections as part of a frontend rollback.
