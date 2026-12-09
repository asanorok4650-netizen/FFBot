# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

FFBot is a Discord bot running as a single **Cloudflare Worker** (`worker.js`, plain ES modules, no build step, no npm dependencies) plus an optional always-on **Gateway relay** (`gateway/`, Node + discord.js, hosted on Render). Features: bump reminders for listing sites (ディス速 / DCafe / DISBOARD), a `/secure` hub of security modules (tickets, verify, lockdown, honeypot, permscan, botgroup, warn), reaction roles (`/rr`), channel permission templates (`/channelrole`), permission simulator (`/permsim`), and a gateway status command. All user-facing text, comments, commit messages and the README are in Japanese — keep that convention. This file is the one exception: it is written in English for Claude Code; keep it in English. Feature changes usually update `README.md` (command docs, the ファイル構成 tree) and this file in the same commit.

## Commands

There is no test suite, linter, or bundler. Quick sanity check before committing (syntax of every file, then load the whole Worker module graph so broken imports/exports surface):

```sh
for f in $(git ls-files '*.js' '*.mjs'); do node --check "$f" || echo "FAIL $f"; done
node -e 'import("./worker.js").then(m => console.log(Object.keys(m.default)))'   # → [ 'scheduled', 'fetch' ]
```

- Deploy the Worker: `npx wrangler deploy` (config in `wrangler.toml`; cron runs every minute; `keep_vars = true` preserves dashboard vars)
- Tail logs: `npx wrangler tail`
- Register slash commands (only needed when a `command.js` changes): `DISCORD_TOKEN=... DISCORD_APP_ID=... npm run register` — also available as the manual GitHub Action "Register Discord commands"
- New D1 database: `wrangler d1 execute ffbot --remote --file=schema.sql`
- Existing D1 database: apply unapplied files in `migrations/` in order (`--file=migrations/00N-*.sql`). When changing the schema, update **both** `schema.sql` and add a new numbered migration (and the list in `schema.sql`'s header comment).
- Gateway setup, deploys and verification are documented in `gateway/README.md` (Render settings, env vars, the daily deploy workflow and its first-time setup). What matters when changing code:
  - The Gateway is deployed only once a day, at 02:47 JST, and only when `gateway/` (excluding its `.md` files), `features/bump/boards.js` or `lib/discord.js` changed. A scheduled run that GitHub delays past the 02:00–06:00 JST window skips and leaves the deploy to the next night. The Worker deploys on every merge, so it can be newer than the Gateway for a day or more: keep it compatible with the previous Gateway. If `gateway/index.js` starts importing another repo file, add it to `PATHS` in `.github/workflows/deploy-gateway.yml`.
  - Run it locally from the **repo root** (`npm install --prefix gateway && node gateway/index.js`), since it imports `features/bump/boards.js` and `lib/discord.js`. Setting `ENABLE_MESSAGE_CONTENT=1` / `ENABLE_GUILD_MEMBERS=1` without enabling that privileged intent in the Developer Portal makes login fail.

Worker env: `DISCORD_TOKEN` (secret), `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`, optional `SUBREQUEST_BUDGET` (default 35, for the free-tier 50 subrequest limit per invocation), `POLL_EVERY_MIN` (fallback cron history-poll interval in minutes, default 10; set 1 when running without the Gateway), `GATEWAY_SECRET`, `GATEWAY_HEALTH_URL`, `VERIFY_HASH_KEY` (secret; enables verify's web method, changing it orphans existing marks). Discord's Interactions Endpoint URL is `https://<worker>/interactions`. Bindings: `KV` and `DB` (D1 `ffbot`).

## Architecture

### Feature plug-in model
`worker.js` only routes; each feature lives in `features/<name>/` and is registered by one line in `features/index.js`. A feature module's `index.js` exports:

- `command` — slash command definition (spread `base` from `lib/command.js`: Manage Guild only, guild-only). Optional: `ticket`, `verify`, `lockdown`, `honeypot`, `permscan` and `botgroup` have none (their settings live under `/secure`; they only handle `ticket_` / `verify_` components). A command-less feature with `gatewayTargets` must also export `key` (its name in `/internal/targets`)
- `handleCommand(i, env, ctx)` — routed by `i.data.name`
- `commands` — optional extra command definitions (e.g. user/message context menus) registered alongside `command` and also routed to `handleCommand`
- `handleAutocomplete(i, env)` — optional; returns `[{ name, value }]` for interaction type 4 (`worker.js` wraps it in a type 8 response, empty on error)
- `prefix` + `handleComponent(i, env, ctx)` — buttons/selects/modals routed by `custom_id.startsWith(prefix)`; prefixes must be unique (`ticket_`, `rr:`, `cr:`, `ps:`, `bump:` …)
- `scheduled(env, budget)` — called every minute by cron. Features run sequentially in `features` array order and share one `budget` (`budget.left` = Discord calls still allowed in this invocation; decrement as you use it). `lockdown` is first on purpose (emergency work before bump)
- `gatewayTargets(env)` — data served at `GET /internal/targets` so the Gateway can filter what it forwards
- `handleGatewayEvent(event, env, ctx)` — receives `MESSAGE_CREATE` / `MESSAGE_UPDATE` / `READY` / `REACTION_ADD` / `REACTION_REMOVE` / `MEMBER_ADD` / `HONEYPOT` / `BOT_JOIN` / `PING`

Typical file split per feature: `command.js` (definition), `index.js` (entry/handlers), `store.js` (persistence), `core.js` (pure logic), `realtime.js` (gateway event handling).

### Interaction handling
`lib/interactions.js` verifies the Ed25519 signature and provides `json` / `reply` (ephemeral, no mentions). Discord requires a response within 3 s, so slow work uses a deferred response (`{type: 5}` for commands, `{type: 6}` for component updates) and continues in `ctx.waitUntil(...)`, then edits the original with `editOriginal(i, body)` from `lib/discord.js` (a string body becomes ephemeral-safe content). `waitUntil` is cut off ~30 s after the response. All Discord REST calls go through `dc()` (merges extra headers such as `X-Audit-Log-Reason`, and omits Content-Type for `FormData` uploads). Free-tier Workers allow ~50 subrequests per invocation, so prefer one list call (e.g. `GET /guilds/{id}/channels`, `GET /guilds/{id}` which includes roles + owner_id) over per-item fetches.

### Storage split
- **KV**: low-write config (`cfg` for bump settings, ticket config/cooldowns/open-ticket lists/locks). KV is eventually consistent and non-atomic.
- **D1**: anything needing atomicity. `bump_state` uses a conditional upsert (`INSERT ... ON CONFLICT DO UPDATE ... WHERE phase = 'watching' AND last_seen < ?`, `claimBump`) so that Gateway events (CREATE + UPDATE) and the cron poll can race on the same bump and only one wins — this was moved off KV because duplicate thank-you messages were sent. `/rr` and `/channelrole` tables are also in D1 (see `schema.sql` comments for each table's meaning).

### Bump detection (two paths)
1. **Realtime**: Gateway (`gateway/index.js`) forwards board-bot messages to `POST /internal/gateway` (auth: `Bearer GATEWAY_SECRET`); `features/bump/realtime.js` handles them.
2. **Fallback cron**: `features/bump/notify.js` polls channel history each minute within a subrequest `budget`, state machine `watching → cooldown → notifying` (claim with `claimed_at`, reclaimable after 2 min).
Board definitions (bot ID, keyword, cooldown, command mention) live in `features/bump/boards.js` and are shared with the Gateway. Detection searches `textOf(m)` (JSON of content + embeds + components) so board message format differences don't matter.

The Worker cron also pings `GATEWAY_HEALTH_URL` every 5 min to keep the Render free instance awake.

### /secure modules
`features/secure/index.js` is a hub (`/secure panel`, admin-only via `isAdmin`; `panel` is the only subcommand — modules are opened from its `sc:mod` menu, so adding a module needs no command re-registration, and old subcommands still fall back to the hub) listing `MODULES`; each module supplies `summary` (one line for the overview), `open` (its edit panel) and `setup` (おまかせ導入 that creates channels/roles; shown as buttons, or as the `sc:setupsel` menu when more than 5 are uninstalled). Audit-log reasons use the form `/secure panel(<module name>): <action> (<user>)`. A module's edit panel lives with the feature (e.g. `features/ticket/panel.js`) and uses `sc:home` for its back button. `secureLog(env, gid, embed)` in `features/secure/store.js` posts to the guild's security log channel (KV `secure:cfg:<guild>`). `/secure panel` shows a bot permission check (`features/secure/check.js`, 3 Discord calls, uses permsim's calculation). The overview shares one `memo()` (`lib/memo.js`) across the permission check and every module's `summary(env, gid, once)`, so each config KV read and each Discord GET (`getJson`) happens once per render; load through `once(loader, env, gid)` in a summary rather than calling the loader directly.

- **Lockdown** (`features/lockdown/`) stores pre-lock @everyone overwrites per channel in D1 and processes channels in batches (`core.js` `step`, guarded by a lease in `lockdown_state`), continuing from cron; release restores only the locked bits. If the channel list returns 403/404 (bot removed or lacking access) the run is aborted (remaining rows → `failed`/`stuck`) instead of retrying every minute; other errors retry next minute. Its start/release confirmation and verify's quiz both use `lib/challenge.js` (HMAC-signed custom_ids, nothing stored).
- **Verify web method** (`features/verify/web.js`, the only non-Discord user-facing route: `worker.js` sends `/v/*` there and sets `i.origin` on interactions to build the link): `verify_go` replies with a link to `/v/<guild>.<user>.<exp>.<sig>` (`lib/challenge.js`, 10 min, nothing stored). The page sends a localStorage+cookie device ID and a browser fingerprint; the Worker adds the IP (IPv6 → /64) and `request.cf` (Tor = country `T1`; VPN = ASN in `asn.js`, a guess). Values are stored only as per-guild HMACs (`VERIFY_HASH_KEY`) in D1 `verify_marks` (migration 010, purged after 180 days by `scheduled`). A device-ID match, or fingerprint **and** IP together, puts the member on hold (KV `verify:pend:<guild>:<user>`) with `verify_rv:ok|ng:<user>` buttons in the security log; IP-only or fingerprint-only matches are just noted, since shared networks and identical phone models collide. `torPolicy`/`vpnPolicy` (block/log/allow) live in the verify config and are edited in the 「⚙️ 認証の条件」 modal. Role checks and grants shared with the button methods are in `grant.js`. The page must never show guild data.
- **Honeypot** relies on the Gateway forwarding `HONEYPOT` events (author + roles only, no content) for channels listed in KV `honeypot:channels`; its posted warning message IDs and the per-channel caught counter live in D1 `honeypot_posts` (incremented atomically, then the warning is PATCHed).
- **Ticket / verify**: Changing the ticket staff role re-assigns view permission on ticket-log and open tickets (`features/ticket/staff.js`). Ticket and verify panels remember where they were posted (`posts` in their KV config, `lib/posted.js`) and are PATCHed when their text changes. The channels holding the verify panel, the ticket panel and the honeypot get their overwrites set automatically by `lib/special.js` rules (only the listed bits change); channels with recent human posts are skipped unless forced via the panel's 🔒 button, and forced/applied channels are remembered (`permsChannel(s)`).
- **Permscan** (`features/permscan/`) lists roles holding the high-risk bits in `DANGER` (bot roles and chosen roles can be excluded) and strips/restores selected bits; the selection travels in custom_ids (`permscan_p:strip:<role>:<bits base36>`), nothing but the exclusions is stored.
- **Botgroup** (`features/botgroup/`) gives every bot a shared, permission-less cosmetic role: bots are found from their managed roles (`tags.bot_id` in `GET /guilds/{id}`) plus the member list when Server Members Intent allows it (`core.js` `detect`/`sync`); the Gateway forwards `BOT_JOIN` from bot `GUILD_MEMBER_ADD` and bot-managed `GUILD_ROLE_CREATE`, and cron re-syncs each guild once an hour. Bots already given the role are remembered (`known` in KV) so a manual removal isn't undone except by the panel's 🔄 button.
- **Warn** (`features/warn/`) is the one `/secure` module with its own commands: `/warn user reason [points]` (reason autocompletes from templates) and the context menus 「警告する」/「このメッセージで警告」 (modal `warn_m:<user>:<inGuild>[:<channel>:<message>]`), shown to Moderate Members (`default_member_permissions` 1<<40) and gated by `canWarn(i, cfg)`: admins always, otherwise members holding one of `warnRoles` if any are set (replacing the Moderate Members rule; the guild's Integrations settings must also show the commands to those roles), else Moderate Members; the panel (`warn_p:`) is admin-only. Each warning is a D1 `warnings` row with a weight (1-5 points); the level is the sum of non-revoked rows newer than `expireDays`, computed at query time (no cron), and `steps` fire once when an issue crosses a threshold (highest crossed only). The DM is sent before kick/ban. Log messages carry a `warn_undo:<id>` button; revoking never undoes punishments. `issueWarning` (`core.js`) returns `{ id, level, step, failed, actionText, text }` and is reused by honeypot's `warn:<points>` actions (`channelId: null`, `source`).
  - **Appeals** (`appeal.js`, D1 `warn_appeals`, one row per warning as the claim): the `warn_ap:<guild>:<warning>` button works from DMs (no `guild_id`), opens a `ticket-appeal-*` channel shaped like a ticket so `ticket_close` and `staff.js` handle it; a timed-out member gets `appealRoleId` (denied `APPEAL_DENY` on every channel via `applyAppealRole`, overridden by their member overwrite in the appeal channel) and the timeout lifted; `warn_ad:ok|ng:<warning>` accepts (revoke) or rejects (re-timeout until `timeout_until`), and `scheduled` drops the role once `timeout_until` passes without a decision. A failed removal is retried hourly via `role_retry_at` (migration 009, logged on the first failure only); never shift `timeout_until` for this, since rejection re-times-out until it.

### Cross-cutting rules
Keep the `ticket_` / `verify_` custom_id prefixes stable: already-posted panels depend on them. Shared panel/modal helpers are in `lib/ui.js`, the bot-can-manage-this-role check in `lib/roles.js`, and `pokeGateway` (ask the Gateway to refetch `/internal/targets` after a config change) in `lib/gateway.js`. Every feature whose config affects `/internal/targets` must call it on change: the Gateway re-fetches on a miss only for bump messages (reactions, joins and honeypot posts are too frequent), otherwise it waits for its 15-min periodic refresh (this outbound refresh does not keep Render awake; the Worker's 5-min `/health` ping does). It POSTs to `/refresh` on the `GATEWAY_HEALTH_URL` host (auth: `Bearer GATEWAY_SECRET`), so the health URL must point at the Gateway itself; if the poke fails, the Gateway still refetches periodically.

When adding a permission a feature needs, also add it to `PERMS` in `lib/page.js` (the invite link).

### Other
`lib/page.js` renders the public landing page (invite link) for any unmatched route — it must not expose guild data.
