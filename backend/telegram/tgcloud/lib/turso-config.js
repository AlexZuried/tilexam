/* Turso question-bank credentials + server-only identity/admin configuration.
   ----------------------------------------------------------------------------
   THIS FILE IS COMMITTED WITH EMPTY VALUES. Keep real values out of git.
   For a local deploy, fill the five constants below and tell git to ignore
   your local edits:

     1. Fill the two Turso constants (docs/turso.md, section 1):
          TURSO_DATABASE_URL  <- turso db show tilexam --http-url
          TURSO_AUTH_TOKEN    <- turso db tokens create tilexam   (WRITE token)
     2. Set ADMIN_ID to YOUR canonical numeric Telegram user id - send /id to
        the bot and it replies with the number. Only this user sees question
        counts; leave it empty locally and nobody is an admin.
     3. Set ACCOUNT_ID_SECRET to a random value of at least 32 UTF-8 bytes
        (for example, openssl rand -hex 32). It is never sent to the Mini App.
     4. Set MINI_APP_URL to https://app<app_id>.tgcloud.ai/ using the public
        app ID from the CLI token (the exact URL is printed by tgcloud push).
     5. Run: git update-index --skip-worktree tgcloud/lib/turso-config.js
     6. From the repository root, deploy code + same-origin static hosting and
        review the additive SQLite migration separately:
          npm run tg:push
          npm run tg:migrate
        (to pull future repo updates of this file first run:
         git update-index --no-skip-worktree tgcloud/lib/turso-config.js)

   For CI, .github/workflows/telegram-deploy.yml instead copies this project to
   runner temp and renders Turso/admin/account secrets plus the derived public
   MINI_APP_URL there; the CLI token stays in the environment. The preparation
   script refuses to write inside the checkout. Telegram modules have no
   process.env, so runtime values necessarily exist in the deployed server-only
   module. Never enable CLI debug/diff logging in CI.

   Secret values are never shipped to the browser, embedded in the Mini App, or
   intentionally committed. */

export const TURSO_DATABASE_URL = '';   // e.g. 'https://tilexam-<org>.turso.io'
export const TURSO_AUTH_TOKEN   = '';   // WRITE token - server-side only
export const ADMIN_ID           = '';   // numeric Telegram user id of the top admin

/* Universal server-only key for non-sequential numeric account-ID candidates.
 * Generate a random value with `openssl rand -hex 32` and fill it locally before
 * pushing.  Never put this value in frontend code, a Mini App response, or git.
 * Existing IDs are stored in SQLite; rotation affects only future candidates
 * and must still be planned rather than performed during a normal deploy. */
export const ACCOUNT_ID_SECRET  = '';

/* Public same-origin Mini App URL, NOT a secret. It must be the Telegram static
 * origin (https://app<app_id>.tgcloud.ai/), not a Cloudflare Pages origin:
 * Telegram.Serverless.call posts /api/<name> on the page's own host. CI derives
 * this value from the public app ID in CLI_ACCESS_TOKEN without rendering the
 * token secret. For a local deploy, copy the exact URL printed by tgcloud push. */
export const MINI_APP_URL      = '';

/* Additive catalog storage is opt-in. "legacy" reads papers/questions and does
 * not reference the nullable attempt marks/score columns. Before selecting
 * "normalized", complete the reviewed backup/staging checks, dual-write import,
 * and additive Serverless migration for telegram_sessions plus attempt
 * marks/score. Normalized mode then reads the catalog tables and snapshots the
 * same marking rules used by the frontend. Legacy rows are never deleted. */
export const QUESTION_STORAGE = 'legacy';

/* True only when tgUser is the configured admin. Count visibility is gated
   on this in every endpoint and handler; with ADMIN_ID empty nobody is an
   admin, so counts stay hidden from everyone. */
export function isAdmin(tgUser) {
  return !!ADMIN_ID && String(tgUser && tgUser.id) === String(ADMIN_ID);
}
