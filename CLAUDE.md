# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

FFBot is a Discord bot running as a single **Cloudflare Worker** (`worker.js`, plain ES modules, no build step, no npm dependencies) plus an optional always-on **Gateway relay** (`gateway/`, Node + discord.js, hosted on Render). Features: bump reminders for listing sites (ディス速 / DCafe / DISBOARD), a `/secure` hub of security modules (tickets, verify, lockdown, honeypot, permscan, botgroup, warn, heat, antinuke, joingate, joinraid, roleguard), reaction roles (`/rr`), reaction polls (`/poll`), channel permission templates (`/channelrole`), permission simulator (`/permsim`), and a gateway status command. All user-facing text, comments, commit messages and the README are in Japanese — keep that convention. This file is the one exception: it is written in English for Claude Code; keep it in English. Feature changes usually update `README.md` (command docs, the ファイル構成 tree) and this file in the same commit.

## Commands

There is no test suite, linter, or bundler. Quick sanity check before committing (syntax of every file, then load the whole Worker module graph so broken imports/exports surface):

```sh
for f in $(git ls-files '*.js' '*.mjs'); do node --check "$f" || echo "FAIL $f"; done
node -e 'import("./worker.js").then(m => console.log(Object.keys(m.default)))'   # → [ 'scheduled', 'fetch' ]
```

To check logic without Discord, import it from a throwaway script: the shared `score.js` / `rules.js` files are pure, and `createHeat` / `createAntinuke` / `createJoins` in `gateway/` take injected `send`, `guilds`, `now` and `setTimer` (no `npm install` needed).

- Deploy the Worker: `npx wrangler deploy` (config in `wrangler.toml`; cron runs every minute; `keep_vars = true` preserves dashboard vars)
- Tail logs: `npx wrangler tail`
- Register slash commands (only needed when a `command.js` changes): `DISCORD_TOKEN=... DISCORD_APP_ID=... npm run register` — also available as the manual GitHub Action "Register Discord commands"
- New D1 database: `wrangler d1 execute ffbot --remote --file=schema.sql`
- Existing D1 database: apply unapplied files in `migrations/` in order (`--file=migrations/00N-*.sql`). When changing the schema, update **both** `schema.sql` and add a new numbered migration (and the list in `schema.sql`'s header comment). Migrations are applied by hand, but the Worker deploys on every merge: apply a new migration **before** merging, and keep it compatible with the Worker version still running.
- Gateway setup, deploys and verification are documented in `gateway/README.md` (Render settings, env vars, the daily deploy workflow and its first-time setup). What matters when changing code:
  - The Gateway is deployed only once a day, at 02:47 JST, and only when `gateway/` (excluding its `.md` files), `features/bump/boards.js`, `lib/discord.js`, `features/heat/score.js`, `features/antinuke/rules.js`, `features/joingate/rules.js` or `features/roleguard/rules.js` changed. A scheduled run that GitHub delays past the 02:00–06:00 JST window skips and leaves the deploy to the next night. The Worker deploys on every merge, so it can be newer than the Gateway for a day or more: keep it compatible with the previous Gateway. If `gateway/index.js` starts importing another repo file, add it to `PATHS` in `.github/workflows/deploy-gateway.yml`. Those six shared files currently import nothing, so `PATHS` stays complete; if one of them gains an import, that file must go into `PATHS` too.
  - Run it locally from the **repo root** (`npm install --prefix gateway && node gateway/index.js`), since it imports the shared files above. Setting `ENABLE_MESSAGE_CONTENT=1` / `ENABLE_GUILD_MEMBERS=1` without enabling that privileged intent in the Developer Portal makes login fail.

Worker env: `DISCORD_TOKEN` (secret), `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`, optional `SUBREQUEST_BUDGET` (default 35, for the free-tier 50 subrequest limit per invocation), `POLL_EVERY_MIN` (fallback cron history-poll interval in minutes, default 10; set 1 when running without the Gateway), `GATEWAY_SECRET`, `GATEWAY_HEALTH_URL`, `VERIFY_HASH_KEY` (secret; enables verify's web method, changing it orphans existing marks), `PRIVACY_CONTACT` (operator contact shown on `/privacy` and `/terms`; never commit it). Discord's Interactions Endpoint URL is `https://<worker>/interactions`. Bindings: `KV` and `DB` (D1 `ffbot`).

## Architecture

### Feature plug-in model
`worker.js` only routes; each feature lives in `features/<name>/` and is registered by one line in `features/index.js`. A feature module's `index.js` exports:

- `command` — slash command definition (spread `base` from `lib/command.js`: Manage Guild only, guild-only; some override `default_member_permissions`: `/secure` Administrator, `/channelrole` and `/permsim` Manage Channels + Manage Roles, `/warn` Moderate Members, `/poll` none). Optional: `ticket`, `verify`, `lockdown`, `honeypot`, `permscan`, `botgroup`, `heat`, `antinuke`, `joingate`, `joinraid` and `roleguard` have none (their settings live under `/secure`; they only handle `ticket_` / `verify_` components; `verify` exports only `commands`, the 「再認証させる」 user context menu). A command-less feature with `gatewayTargets` must also export `key` (its name in `/internal/targets`)
- `handleCommand(i, env, ctx)` — routed by `i.data.name`
- `commands` — optional extra command definitions (e.g. user/message context menus) registered alongside `command` and also routed to `handleCommand`
- `handleAutocomplete(i, env)` — optional; returns `[{ name, value }]` for interaction type 4 (`worker.js` wraps it in a type 8 response, empty on error)
- `prefix` + `handleComponent(i, env, ctx)` — buttons/selects/modals routed by `custom_id.startsWith(prefix)`; prefixes must be unique (`ticket_`, `rr:`, `cr:`, `ps:`, `bump:` …)
- `scheduled(env, budget)` — called every minute by cron. Features run sequentially in `features` array order and share one `budget` (`budget.left` = Discord calls still allowed in this invocation; decrement as you use it). `lockdown` is first on purpose (emergency work before bump)
- `gatewayTargets(env)` — data served at `GET /internal/targets` so the Gateway can filter what it forwards
- `handleGatewayEvent(event, env, ctx)` — receives `MESSAGE_CREATE` / `MESSAGE_UPDATE` / `READY` / `REACTION_ADD` / `REACTION_REMOVE` / `MEMBER_ADD` / `HONEYPOT` / `BOT_JOIN` / `HEAT` / `HEAT_REPORT` / `NUKE` / `NUKE_MORE` / `JOIN_GATE` / `JOIN_RAID` / `JOIN_RAID_MORE` / `ROLE_GUARD` / `PING`

Typical file split per feature: `command.js` (definition), `index.js` (entry/handlers), `store.js` (persistence), `core.js` (pure logic), `realtime.js` (gateway event handling).

### Interaction handling
`lib/interactions.js` verifies the Ed25519 signature and provides `json` / `reply` (ephemeral, no mentions). Discord requires a response within 3 s, so slow work uses a deferred response (`{type: 5}` for commands, `{type: 6}` for component updates) and continues in `ctx.waitUntil(...)`, then edits the original with `editOriginal(i, body)` from `lib/discord.js` (a string body becomes ephemeral-safe content). `waitUntil` is cut off ~30 s after the response. All Discord REST calls go through `dc()` (merges extra headers such as `X-Audit-Log-Reason`, and omits Content-Type for `FormData` uploads). Free-tier Workers allow ~50 subrequests per invocation, so prefer one list call (e.g. `GET /guilds/{id}/channels`, `GET /guilds/{id}` which includes roles + owner_id) over per-item fetches.

### Storage split
- **KV**: low-write config (`cfg` for bump settings, ticket config/cooldowns/open-ticket lists/locks). KV is eventually consistent and non-atomic.
- **D1**: anything needing atomicity. `bump_state` uses a conditional upsert (`INSERT ... ON CONFLICT DO UPDATE ... WHERE phase = 'watching' AND last_seen < ?`, `claimBump`) so that Gateway events (CREATE + UPDATE) and the cron poll can race on the same bump and only one wins — this was moved off KV because duplicate thank-you messages were sent. `/rr` and `/channelrole` tables are also in D1 (see `schema.sql` comments for each table's meaning).

### Bump detection (two paths)
1. **Realtime**: Gateway (`gateway/index.js`) forwards board-bot messages to `POST /internal/gateway` (auth: `Bearer GATEWAY_SECRET`); `features/bump/realtime.js` handles them. `READY` (Gateway start or reconnect) immediately polls every guild's history to catch bumps missed while it was down.
2. **Fallback cron**: `features/bump/notify.js` polls channel history each minute within a subrequest `budget`, state machine `watching → cooldown → notifying` (claim with `claimed_at`, reclaimable after 2 min).
Board definitions (bot ID, keyword, cooldown, command mention) live in `features/bump/boards.js` and are shared with the Gateway. Detection searches `textOf(m)` (JSON of content + embeds + components) so board message format differences don't matter.

The Worker cron also pings `GATEWAY_HEALTH_URL` every 5 min to keep the Render free instance awake.

### Cross-cutting rules
Keep the `ticket_` / `verify_` custom_id prefixes stable: already-posted panels depend on them. Shared panel/modal helpers are in `lib/ui.js`, the bot-can-manage-this-role check and `isStaff` in `lib/roles.js`, and `pokeGateway` (ask the Gateway to refetch `/internal/targets` after a config change) in `lib/gateway.js`. Every feature whose config affects `/internal/targets` must call it on change: the Gateway re-fetches on a miss only for bump messages (reactions, joins and honeypot posts are too frequent), otherwise it waits for its 15-min periodic refresh (this outbound refresh does not keep Render awake; the Worker's 5-min `/health` ping does). It POSTs to `/refresh` on the `GATEWAY_HEALTH_URL` host (auth: `Bearer GATEWAY_SECRET`), so the health URL must point at the Gateway itself; if the poke fails, the Gateway still refetches periodically. The poke round-trips through Render (up to 10 s), so never await it before an interaction response (use `ctx.waitUntil`), and in event handlers send it once, after the log message.

When adding a permission a feature needs, also add it to `PERMS` in `lib/page.js` (the invite link).

### Other
`lib/page.js` renders the public landing page (invite link) for any unmatched route — it must not expose guild data. It also renders the privacy policy at `/privacy` (`renderPrivacy`) and the terms of service at `/terms` (`renderTerms`); both share `docHead` and `contactHtml` (operator contact from the optional `PRIVACY_CONTACT` var) and are linked from the landing page, each other and the verify page. When a feature starts storing new kinds of user data or changes retention, update the privacy policy and its `PRIVACY_UPDATED` date in the same commit; bump `TERMS_UPDATED` whenever the terms text changes.

## /poll

- The only command visible to everyone (no `default_member_permissions`); who may create polls is `canCreate` in `features/poll/config.js` (KV `poll:cfg:<g>`, set by `/poll settings`, Manage Guild only). Managing a poll (its 「⚙️ 管理」 button) is for the creator or Manage Guild.
- Reactions reach it through `/rr`'s forwarding: `features/rr/index.js` `gatewayTargets` appends `openPollIds` to `rr.messageIds`, so opening, closing or reopening a poll must call `pokeGateway`. The Gateway adds `roles` (member roles) to `REACTION_ADD`; an older Gateway omits it and `votes.js` falls back to one member GET.
- Votes are D1 `poll_votes`, ordered by `at` (the Gateway's receive time, strictly increasing, sent as `event.at`; the Worker processes events in parallel, so arrival order is not click order). Removals keep the row as `active = 0` and an event older than the row's `at` is ignored, so a late, older ADD cannot resurrect a vote. `addVote` is one batch (upsert, deactivate all but the newest `max_choices`, mark `dirty`); the bot then deletes the dropped reactions, re-checking `isVote` before each attempt (`react`'s `guard`) so a reaction re-added during a 429 wait is not removed. An older Gateway sends no `at`; the Worker's receive time is used.
- Live results are not re-rendered per vote: votes set `polls.dirty` and `scheduled` re-renders at most once a minute (and closes polls past `closes_at`). Closed polls are purged 30 days after closing (stated in the privacy policy).

## /secure modules

Each module's details (flow, custom_ids, KV keys, D1 tables, Discord call counts) are in the Japanese header comments of its files; read those before changing a module. What follows are the rules that span files.

### Hub
- `features/secure/index.js` lists `MODULES`; each supplies `summary` / `open` / `setup`. Adding a module needs no command re-registration (modules open from the `sc:mod` menu; `panel` is the only subcommand). A module's panel lives in its own `panel.js` and uses `sc:home` as its back button.
- In `summary(env, gid, once)` load through `once(loader, env, gid)` (`lib/memo.js`), never the loader directly: the overview shares one memo across all summaries and the permission check (`check.js`).
- Security log: `secureLog` in `features/secure/store.js`. Modules with their own log channel fall back to it.

### Lockdown
Batched via `core.js` `step` under a lease in `lockdown_state`, continued by cron. Its confirmation and verify's quiz and web links use `lib/challenge.js` (HMAC-signed custom_ids / URL tokens, nothing stored), as does antinuke's restore confirm.

### Ticket / verify
- `lib/posted.js` remembers where panels were posted and PATCHes them; `lib/special.js` sets the overwrites of the verify, ticket and honeypot channels (forced channels are remembered as `permsChannel(s)`).
- Verify's web method (`features/verify/web.js`, `/v/*`) is the only non-Discord user-facing page besides `lib/page.js`, and must never show guild data. It stores only per-guild HMACs (`VERIFY_HASH_KEY`) in D1 `verify_marks`, purged by `scheduled`. Retention is stated in the privacy policy.
- The verify panel's 5 rows and the 「⚙️ 条件・再認証」 modal's 5 fields are both full: new settings need a new view.
- `autoReverify` is called from warn's `issueWarning` and swallows its errors so the warning still succeeds.

### Heat and Anti-Nuke (Gateway-side counting)
Both count in Gateway memory, not the Worker, to stay in the free tier: `gateway/heat.js` with `features/heat/score.js`, and `gateway/antinuke.js` with `features/antinuke/rules.js`. The two shared files are pure and import-free and trigger the Gateway deploy. State is lost on restart by design. The Worker gets only threshold crossings (`HEAT` / `HEAT_REPORT`, `NUKE` / `NUKE_MORE`). The compiled per-guild config (KV `heat:guilds`, `antinuke:guilds`, plus antinuke's quarantined list read from D1) is served through `gatewayTargets`, so every change must call `pokeGateway`.
- Heat skips staff in the Gateway (`isStaffCached` in `gateway/index.js`, the same rule as `isStaff` in `lib/roles.js`; keep the two in sync); the Worker re-checks.
- Heat config stores only the values that differ from the preset (`diffCustom`). Without `ENABLE_MESSAGE_CONTENT=1` content-based factors score 0.
- Anti-Nuke's panel is for the owner and trusted users only (not admins); the hub passes `{ user }` to `open` for this. Its incidents are deduped by `INSERT OR IGNORE` on the Gateway's key, and hold at most `MAX_ACTIONS` actions (in `rules.js`, so the Gateway stops sending past it). Quarantine is in `quarantine.js`. Kind `ow` (overwrite changes) counts distinct channels, not entries (`countOf`); overwrite changes FFBot makes for `/channelrole` / `/permsim` are counted against the panel user, whose ID ends the audit-log reason (`applyMode` in `features/channelrole/core.js` ↔ `onBehalfOf` in `rules.js`; change both together). Undoing a quarantine by hand is detected as kind `unq` (`isUnquarantine`) and reversed (`fixUnquarantine`). Restore (`restore.js`) runs in ordered phases, a few actions per call, under `restore_lease`, continued by cron; results go to `nuke_actions.restore_state`.

### Join Gate and Anti-Join Raid
Two modules sharing one Gateway-side path, the same pattern as Heat: `gateway/joins.js` with the pure, import-free `features/joingate/rules.js` (gate checks and the per-guild join Heat), on raw `GUILD_MEMBER_ADD` (needs `ENABLE_GUILD_MEMBERS=1`). The Worker gets only `JOIN_GATE` (batched failures), `JOIN_RAID` (line crossed) and `JOIN_RAID_MORE` (batched joins during a raid). Both configs are compiled into one KV key `joingate:guilds` (`{ g, r }` per guild) by `features/joingate/targets.js`, served as `joingate` in `/internal/targets`; saving either module's config must call `pokeGateway` when it changes. Nothing about joiners is stored: the raid state is KV `joinraid:active:<g>` with a TTL equal to the response duration (no cron), and later joins are appended to the log message itself. While that state lists `verify`, the verify button, quiz answer and web page refuse (`verifyPaused` in `features/joinraid/state.js`). The invite pause uses `incident-actions` and needs Manage Guild (in `PERMS`). The optional 3σ baseline (`baseline` / `spikeOf` / `ofBase` in `rules.js`, per-guild per-minute counts kept 6 h in `gateway/joins.js`) both subtracts the normal join rate from the Heat and adds spike points; its constants were tuned with 24 h simulated traffic (README has the numbers), so re-run such a simulation before changing them.

### Role guard
Lets only the guild owner grant chosen roles (plus, with `admin` on, every non-managed role with Administrator). The Gateway runs `guardOf` (`features/roleguard/rules.js`, pure and import-free) on every `GUILD_AUDIT_LOG_ENTRY_CREATE` for guilds in KV `roleguard:guilds` (served as `roleguard` in `/internal/targets`; saving calls `pokeGateway`) and sends `ROLE_GUARD` only for a non-owner `$add` of a guarded role (`kind: grant`) or a non-owner role create/update that gains Administrator (`kind: perm`). The Worker (`core.js`) re-fetches the guild, re-checks owner and guarded-ness, then removes the role or strips only the Administrator bit, logs to `secureLog` and DMs the owner (KV-throttled to once a minute). FFBot's own grants are reverted too (so `/rr` / verify can't be used to bypass it), except those whose audit reason starts with Anti-Nuke's `隔離の解除` / `巻き戻し` (`ALLOWED_SELF` in `rules.js` ↔ the reasons in `features/antinuke/quarantine.js` `release` and `restore.js`; change them together). Its own removals are `$remove` / permission losses, so they never trigger it again. Like Anti-Nuke, the panel is owner-only (the hub passes `{ user }`). Nothing is stored besides config.

### Honeypot / Permscan / Botgroup
- Honeypot's caught counter is incremented atomically in D1 `honeypot_posts`. Its decoy (`decoy.js`: daily rename, post-and-delete) derives its times from a hash of channel + JST date, so nothing is written per run; `saveHc` keeps the KV `honeypot:decoy` list that `scheduled` reads each minute. Its punishments (`ACTIONS`, including `warn:<points>`) are reused by Heat.
- Permscan stores nothing but exclusions; the selection travels in custom_ids.
- Botgroup remembers bots already given the role (`known`) so a manual removal isn't undone.

### Warn
- The only `/secure` module with its own commands (`/warn`, two context menus); who may use them is decided by `canWarn` in `core.js`, which can differ from the commands' Discord visibility.
- `issueWarning` (`core.js`) is the shared entry point, also used by honeypot and Heat (`warn:<points>`). The level is computed at query time, so there is no expiry cron.
- Appeals (`appeal.js`) reuse the ticket machinery: their channel is shaped like a ticket so `ticket_close` and `features/ticket/staff.js` handle it.
