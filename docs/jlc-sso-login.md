# เข้าสู่ระบบด้วย JLC SSO

Updated: 2026-12-08. Owner decision: staff (admin / manager / member) sign in with JLC SSO; agencies keep username + password.

## How it works

- `GET /api/auth/sso/start` redirects to `https://sso.jlcgroup.co/oauth/authorize` with a signed 10-minute `state` and an httpOnly nonce cookie.
- `GET /api/auth/sso/callback` checks state + cookie, exchanges the code server-side (client secret never reaches the browser), reads `/oauth/userinfo`, and redirects to `/sso/complete`.
- Users are matched only by `users.sso_id` (SSO `sub`). The app never guesses a match from names or usernames.
  - Linked user: gets the same app JWT as password login (lifetime `SSO_JWT_EXPIRES_IN`, default 12h).
  - Unknown user: a new `pending` member is created with no password and no brands; an admin approves it on the Users page as before.
  - Inactive users and agency accounts are refused.
  - SSO answers 404 for people without access to this app, which shows "no access".
- `POST /api/auth/sso/link-start` (signed in with a password) links the current row to the SSO account. `users.id` stays the same, so roles, brands, teams, reviewer assignments and history stay with the person.
- Admin: the Users page shows link status and can unlink (`DELETE /api/users/:id/sso`).
- Roles, brands and teams stay in KOL. Exception: SSO app role `SUPERUSER` (set in SSO admin) makes the person a KOL admin on SSO sign-in or link. It only promotes; removing admin is done on the Users page.

## Settings

Set `SSO_BASE_URL`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `SSO_REDIRECT_URI`, `AUTH_PASSWORD_MODE` and optionally `SSO_JWT_EXPIRES_IN` in the production `.env` (see `server/.env.example`). If any of the first four are missing, the SSO button is hidden and password login works for everyone.

| `AUTH_PASSWORD_MODE` | Effect |
|---|---|
| `all` | Linking period: password login for every role, plus the SSO button and a banner asking staff to link |
| `agency_only` | Password login, self-registration, password change and username change are closed for staff; agencies are unchanged |

## Rollout

1. Run `node scripts/migrate-sso.cjs` (preview), then `node scripts/migrate-sso.cjs --apply`. The migration is additive: three nullable columns, a partial unique index, and `password_hash` becomes nullable. Existing rows are not changed. Production readiness requires `users.sso_id`, so a deploy before the migration stops at the build gate and the old version keeps running.
2. Register the private OAuth client in JLC SSO with the redirect URI above, then grant the staff who use KOL.
3. Add the settings with `AUTH_PASSWORD_MODE=all`, then deploy and restart.
4. Staff link their accounts. Track who is left with the Users page filter "ยังไม่ผูก JLC SSO".
5. Owner approves the switch: set `AUTH_PASSWORD_MODE=agency_only` and restart.

Rollback: set `AUTH_PASSWORD_MODE=all` and restart. No code revert is needed; keep the new columns.

## Pitfall

After step 5, staff who never linked will get a new pending account when they sign in with SSO, not their old account. Fix it by unlinking the new row and deleting it, then have the person sign in with their password once while the mode is temporarily `all` and link. Alternatively, ask for an admin "link to this account" tool if this happens often.
