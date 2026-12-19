# Tilexam — later-phase ideas

This file is deliberately separate from the current Mini App phase.  The
current implementation creates a Telegram profile automatically, stores
progress in Telegram Serverless SQLite, and keeps questions in Turso.  Nothing
below grants a permission or changes the live admin panel by itself.

## Phase 2 — controlled member numbers

The automatic public account ID and the admin-assigned member number are
different concepts:

- **Automatic account ID:** the approved format is a collision-checked,
  non-sequential six-digit number (100000–999999) generated from a server-only
  keyed HMAC candidate and persisted in `telegram_profiles`. It is an identifier,
  not a login credential.  The
  backend always resolves the platform-verified Telegram identity to its stored
  account row; a browser-supplied account ID is never sufficient for access.
- **Member number:** a separate unique numeric value such as `121212121`.
  It is intended for a controlled top-admin approval workflow, not for the
  automatic account-ID generator.

Proposed workflow (not shipped yet):

1. A student requests a member number through an authenticated Mini App or bot
   flow.  The request stores `memberNumberStatus = 'requested'` and the requested
   value; it does not approve itself.
2. A top admin reviews the request in a server-authorized admin surface.  The
   backend checks uniqueness, validates the numeric format, records the reviewer
   and timestamp, and only then sets `memberNumberStatus = 'approved'`.
3. The profile displays the member number only after approval.  Changing or
   revoking a number is an audited top-admin operation.
4. Verify the unique constraint in the reviewed migration and add an audit log
   before enabling writes.  The current schema reserves the fields, but there is
   intentionally no public request/approval endpoint and no browser-local role
   check to bypass.

Do not use the old browser-local `MX.Auth.isAdmin()` or localStorage as proof of
approval.  Do not put the universal account-ID secret in this workflow or in a
Mini App response.

## Phase 3 — Telegram-native RBAC

Proposed role names are **officer**, **sergeant** (the earlier spelling
“seargent” should be normalized in UI copy), and **vice commander**, with the
existing configured `ADMIN_ID` acting as the initial top admin.  These are
administrative roles, not XP levels or any future cosmetic rank feature. No
active-time/rank feature is shipped in the current phase.

Before implementation, agree on the exact permission matrix:

| Capability | Student | Officer | Sergeant | Vice commander | Top admin |
| --- | --- | --- | --- | --- | --- |
| Solve questions and view own progress | yes | yes | yes | yes | yes |
| View question-bank counts | no | proposed | proposed | proposed | yes |
| Review member-number requests | no | no | no | proposed | yes |
| Approve/revoke member numbers | no | no | no | no | yes |
| Manage officers/sergeants | no | no | no | proposed | yes |
| Manage vice commanders/top admins | no | no | no | no | yes |
| Publish/edit question bank | no | proposed | proposed | proposed | yes |
| View another user's private Telegram ID/chat ID | no | no | no | no | only if explicitly required |

Implementation requirements for that phase:

- Store roles and role grants in Serverless SQLite, with a server-side audit
  record for every grant/revoke.
- Check the verified `ctx.initData.user` and the stored role in every endpoint;
  hiding a button in `tg.html` or `admin.html` is not authorization.
- Make top-admin approval a two-person/confirmation flow if the operation is
  destructive, and prevent the last top admin from being locked out.
- Keep the universal secret and Turso write token server-side.  Never accept a
  role, member number, XP total, correctness value, or Telegram ID from the
  browser as authoritative input.
- Migrate existing browser-local admin data only through an explicit, reviewed
  script; do not implicitly import or rewrite production data.

## Phase 4 — admin-panel enhancements

Ideas to design after the server-authorized role model exists:

- A Telegram-linked admin overview with profile search by automatic account ID
  or approved member number, attempt totals, XP/level, and recent activity.
- A member-number request queue with approve/reject/revoke actions and an audit
  trail.
- Granular question-bank publishing permissions, validation previews, and a
  record of who published each change.
- Server-side officer/sergeant/vice-commander management, replacing the current
  browser-local demo admin credentials and optional browser write-token flow.
- Export/reporting tools with explicit privacy review; private Telegram IDs and
  chat IDs should remain outside ordinary admin list responses.

## Current-phase boundaries

- Cloudflare Pages remains the static frontend host.
- Telegram Serverless remains the only Mini App backend path.
- Turso remains the question bank; Telegram profiles, attempts, XP, and levels
  use `sdk/db` SQLite.
- Active-time tracking and cosmetic ranks were dropped for now at the user's
  direction. There is no heartbeat endpoint or browser activity timer. Any future
  revival needs new product confirmation and must remain separate from RBAC.
- The current admin overview is read-only and guarded by the configured
  `ADMIN_ID`; it is not a role-management panel.
- No deployment, production migration, credential rotation, or live-data import
  is implied by these ideas.
