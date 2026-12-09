# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

FFBot is a Discord bot running as a single **Cloudflare Worker** (`worker.js`, plain ES modules, no build step, no npm dependencies) plus an optional always-on **Gateway relay** (`gateway/`, Node + discord.js, hosted on Render). Features: bump reminders for listing sites (ディス速 / DCafe / DISBOARD), a `/secure` hub of security modules (tickets, verify, lockdown, honeypot, permscan, botgroup, warn, heat, antinuke), reaction roles (`/rr`), channel permission templates (`/channelrole`), permission simulator (`/permsim`), and a gateway status command. All user-facing text, comments, commit messages and the README are in Japanese — keep that convention. This file is the one exception: it is written in English for Claude Code; keep it in English. Feature changes usually update `README.md` (command docs, the ファイル構成 tree) and this file in the same commit.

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
  - The Gateway is deployed only once a day, at 02:47 JST, and only when `gateway/` (excluding its `.md` files), `features/bump/boards.js`, `lib/discord.js`, `features/heat/score.js` or `features/antinuke/rules.js` changed. A scheduled run that GitHub delays past the 02:00–06:00 JST window skips and leaves the deploy to the next night. The Worker deploys on every merge, so it can be newer than the Gateway for a day or more: keep it compatible with the previous Gateway. If `gateway/index.js` starts importing another repo file, add it to `PATHS` in `.github/workflows/deploy-gateway.yml`. Those four shared files currently import nothing, so `PATHS` stays complete; if one of them gains an import, that file must go into `PATHS` too.
  - Run it locally from the **repo root** (`npm install --prefix gateway && node gateway/index.js`), since it imports `features/bump/boards.js`, `lib/discord.js`, `features/heat/score.js` and `features/antinuke/rules.js`. Setting `ENABLE_MESSAGE_CONTENT=1` / `ENABLE_GUILD_MEMBERS=1` without enabling that privileged intent in the Developer Portal makes login fail.

Worker env: `DISCORD_TOKEN` (secret), `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`, optional `SUBREQUEST_BUDGET` (default 35, for the free-tier 50 subrequest limit per invocation), `POLL_EVERY_MIN` (fallback cron history-poll interval in minutes, default 10; set 1 when running without the Gateway), `GATEWAY_SECRET`, `GATEWAY_HEALTH_URL`, `VERIFY_HASH_KEY` (secret; enables verify's web method, changing it orphans existing marks). Discord's Interactions Endpoint URL is `https://<worker>/interactions`. Bindings: `KV` and `DB` (D1 `ffbot`).

## Architecture

### Feature plug-in model
`worker.js` only routes; each feature lives in `features/<name>/` and is registered by one line in `features/index.js`. A feature module's `index.js` exports:

- `command` — slash command definition (spread `base` from `lib/command.js`: Manage Guild only, guild-only). Optional: `ticket`, `verify`, `lockdown`, `honeypot`, `permscan`, `botgroup`, `heat` and `antinuke` have none (their settings live under `/secure`; they only handle `ticket_` / `verify_` components; `verify` exports only `commands`, the 「再認証させる」 user context menu). A command-less feature with `gatewayTargets` must also export `key` (its name in `/internal/targets`)
- `handleCommand(i, env, ctx)` — routed by `i.data.name`
- `commands` — optional extra command definitions (e.g. user/message context menus) registered alongside `command` and also routed to `handleCommand`
- `handleAutocomplete(i, env)` — optional; returns `[{ name, value }]` for interaction type 4 (`worker.js` wraps it in a type 8 response, empty on error)
- `prefix` + `handleComponent(i, env, ctx)` — buttons/selects/modals routed by `custom_id.startsWith(prefix)`; prefixes must be unique (`ticket_`, `rr:`, `cr:`, `ps:`, `bump:` …)
- `scheduled(env, budget)` — called every minute by cron. Features run sequentially in `features` array order and share one `budget` (`budget.left` = Discord calls still allowed in this invocation; decrement as you use it). `lockdown` is first on purpose (emergency work before bump)
- `gatewayTargets(env)` — data served at `GET /internal/targets` so the Gateway can filter what it forwards
- `handleGatewayEvent(event, env, ctx)` — receives `MESSAGE_CREATE` / `MESSAGE_UPDATE` / `READY` / `REACTION_ADD` / `REACTION_REMOVE` / `MEMBER_ADD` / `HONEYPOT` / `BOT_JOIN` / `HEAT` / `HEAT_REPORT` / `NUKE` / `NUKE_MORE` / `PING`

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

### Cross-cutting rules
Keep the `ticket_` / `verify_` custom_id prefixes stable: already-posted panels depend on them. Shared panel/modal helpers are in `lib/ui.js`, the bot-can-manage-this-role check and `isStaff` in `lib/roles.js`, and `pokeGateway` (ask the Gateway to refetch `/internal/targets` after a config change) in `lib/gateway.js`. Every feature whose config affects `/internal/targets` must call it on change: the Gateway re-fetches on a miss only for bump messages (reactions, joins and honeypot posts are too frequent), otherwise it waits for its 15-min periodic refresh (this outbound refresh does not keep Render awake; the Worker's 5-min `/health` ping does). It POSTs to `/refresh` on the `GATEWAY_HEALTH_URL` host (auth: `Bearer GATEWAY_SECRET`), so the health URL must point at the Gateway itself; if the poke fails, the Gateway still refetches periodically.

When adding a permission a feature needs, also add it to `PERMS` in `lib/page.js` (the invite link).

### Other
`lib/page.js` renders the public landing page (invite link) for any unmatched route — it must not expose guild data. It also renders the privacy policy at `/privacy` (`renderPrivacy`) and the terms of service at `/terms` (`renderTerms`); both share `docHead` and `contactHtml` (operator contact from the optional `PRIVACY_CONTACT` var) and are linked from the landing page, each other and the verify page. When a feature starts storing new kinds of user data or changes retention, update the privacy policy and its `PRIVACY_UPDATED` date in the same commit; bump `TERMS_UPDATED` whenever the terms text changes.

## /secure modules

### Hub
- `features/secure/index.js` is a hub (`/secure panel`, admin-only via `isAdmin`; `panel` is the only subcommand — modules are opened from its `sc:mod` menu, so adding a module needs no command re-registration, and old subcommands still fall back to the hub) listing `MODULES`; each module supplies `summary` (one line for the overview), `open` (its edit panel) and `setup` (おまかせ導入 that creates channels/roles; shown as buttons, or as the `sc:setupsel` menu when more than 5 are uninstalled).
- Audit-log reasons use the form `/secure panel(<module name>): <action> (<user>)`.
- A module's edit panel lives with the feature (e.g. `features/ticket/panel.js`) and uses `sc:home` for its back button.
- `secureLog(env, gid, embed)` in `features/secure/store.js` posts to the guild's security log channel (KV `secure:cfg:<guild>`).
- `/secure panel` shows a bot permission check (`features/secure/check.js`, 3 Discord calls, uses permsim's calculation). The overview shares one `memo()` (`lib/memo.js`) across the permission check and every module's `summary(env, gid, once)`, so each config KV read and each Discord GET (`getJson`) happens once per render; load through `once(loader, env, gid)` in a summary rather than calling the loader directly.

### Lockdown
`features/lockdown/` stores pre-lock @everyone overwrites per channel in D1 and processes channels in batches (`core.js` `step`, guarded by a lease in `lockdown_state`), continuing from cron; release restores only the locked bits. If the channel list returns 403/404 (bot removed or lacking access) the run is aborted (remaining rows → `failed`/`stuck`) instead of retrying every minute; other errors retry next minute. Its start/release confirmation and verify's quiz both use `lib/challenge.js` (HMAC-signed custom_ids, nothing stored).

### Ticket / verify panels
Changing the ticket staff role re-assigns view permission on ticket-log and open tickets (`features/ticket/staff.js`). Ticket and verify panels remember where they were posted (`posts` in their KV config, `lib/posted.js`) and are PATCHed when their text changes. The channels holding the verify panel, the ticket panel and the honeypot get their overwrites set automatically by `lib/special.js` rules (only the listed bits change); channels with recent human posts are skipped unless forced via the panel's 🔒 button, and forced/applied channels are remembered (`permsChannel(s)`).

### Verify web method
- **Route**: `features/verify/web.js` is the only non-Discord user-facing route: `worker.js` sends `/v/*` there and sets `i.origin` on interactions to build the link. `verify_go` replies with a link to `/v/<guild>.<user>.<exp>.<sig>` (`lib/challenge.js`, 10 min, nothing stored). The page must never show guild data.
- **Signals**: the page sends a localStorage+cookie device ID and a browser fingerprint; the Worker adds the IP (IPv6 → /64) and `request.cf` (Tor = country `T1`; VPN = ASN in `asn.js`, a guess). Values are stored only as per-guild HMACs (`VERIFY_HASH_KEY`) in D1 `verify_marks` (migration 010, purged after 180 days by `scheduled`).
- **Matching**: a device-ID match, or fingerprint **and** IP together, puts the member on hold (KV `verify:pend:<guild>:<user>`) with `verify_rv:ok|ng:<user>` buttons in the security log; IP-only or fingerprint-only matches are just noted, since shared networks and identical phone models collide. The page also sends the browser timezone; `tzNote` compares its current UTC offset with `request.cf.timezone` and only adds a log line on mismatch (not stored, not a block reason).
- **Config UI**: `torPolicy`/`vpnPolicy` (block/log/allow) live in the verify config and are edited in the 「⚙️ 条件・再認証」 modal (`verify_m:age`, now at the 5-component modal limit; the panel's 5 rows are also full).
- **Re-verify**: role checks and grants shared with the button methods are in `grant.js` (`revokeRoles` is the inverse, used by `reverify.js`: the 「再認証させる」 context menu → reason modal `verify_re:<user>` strips verified roles, adds the unverified role, clears a pending (`"1"`, not `"ng"`) hold, DMs a link to `posts[0]` (body text = `reverifyText`, else `REVERIFY_TEXT`) and logs).
- **Auto re-verify**: `autoReverify` (config flag, default off) is called from warn's `issueWarning` after punishment: it acts only when the method is web, the member has no `f` row in `verify_marks` (`hasPrint`), is currently verified (`isVerified`), is in the guild and wasn't just kicked/banned; being verified is the dedupe, since the first run strips the roles. Errors are swallowed so the warning still succeeds.

### Heat (荒らし対策)
- **Why the Gateway scores**: `features/heat/` is the one place where the Gateway does more than forward: scoring every message in the Worker would burn the free tier (1 Worker request + D1 writes per message), so `gateway/heat.js` keeps per-user Heat, recent normalized text (≤300 chars, for similarity) and message IDs **in memory only** (dropped after 10 min idle; lost on restart, which is acceptable), scoring with `features/heat/score.js` (pure, shared with the Worker; keep it import-free).
- **Events**: it sends `HEAT` (punish line crossed; then resets that user and mutes them for `cooldownMin`) and `HEAT_REPORT` (report line crossed; waits 10 s to batch, at most once per `reportMin` per guild, remembers each user's peak `rep` because Heat decays during the wait).
- **Worker side**: `core.js` re-checks exempt roles and staff (`isStaff` in `lib/roles.js`, shared with honeypot), bulk-deletes the listed messages per channel, punishes with honeypot's `ACTIONS` (`warn:<points>` goes through `issueWarning`) and logs to `logChannelId` or the security log.
- **Config**: KV `heat:cfg:<guild>` (preset + `custom` = only the values that differ from the preset, see `diffCustom`), and KV `heat:guilds` holds the compiled per-guild config served via `gatewayTargets` (written only when it changes, then `pokeGateway`). The panel has a basic view and a ⚙️ advanced view (`heat_p:adv`) whose three modals (`heat_m:1|2|3`, 5 fields each, pairs typed as `a/b`) edit every point value and line; re-selecting a preset clears `custom`. Without `ENABLE_MESSAGE_CONTENT=1` content-based factors silently score 0.

### Anti-Nuke
`features/antinuke/` follows the Heat pattern for audit logs.

- **Detection (Gateway)**: the Gateway (`GuildModeration` intent; the bot needs View Audit Log, in `PERMS`) feeds `GUILD_AUDIT_LOG_ENTRY_CREATE` to `gateway/antinuke.js`, which counts per executor × kind in a sliding window **in memory**, using `features/antinuke/rules.js` (`kindsOf`, `slim`; pure and import-free, shared with the Worker). The owner, trusted users and the bot itself are skipped; admins and other bots are not. Raw `CHANNEL_DELETE` / `GUILD_ROLE_DELETE` are snapshotted from the discord.js cache before it is updated (`remember`, kept 60 s, matched by target id; role snapshots include the channel overwrites referencing the role) for a later restore. Crossing a count, or an instant kind (prune), sends `NUKE` with the actions so far. For 60 s after that (extended on each action) every action by that executor is batched every 3 s as `NUKE_MORE`.
- **Incident (Worker)**: `core.js` inserts the incident first (`INSERT OR IGNORE` on the Gateway's key dedupes resends, and lets an early `NUKE_MORE` attach), then stores the actions (≤300) in D1 `nuke_incidents` / `nuke_actions` (migration 011, purged after 30 days by `scheduled`). It then fetches the guild, the executor and the bot member to list the executor's roles at or above the bot's top role, posts one log message (`logChannelId`, else the security log; the message id is stored so `NUKE_MORE` PATCHes it) and DMs the owner (`ownerDm`).
- **Panel & config**: unlike other modules, the panel (`an_p:` / `an_m:1|2`) is usable only by the owner and trusted users, and only the owner can edit the trusted list; the hub passes `{ user }` to `open` for this. Config: KV `antinuke:cfg:<guild>` (`off` kinds, `counts` that differ from `KINDS` defaults, `window`, `qkinds`, `qRoleId`, `timeoutSec`), and KV `antinuke:guilds` holds the compiled `{ t, k, w, qr }` served via `gatewayTargets`.
- **Quarantine** (`quarantine.js`): for kinds in `qkinds` (default: the mass kinds; `danger`/`botAdd`/`guild` only log) and always for `unq`, the executor loses every role below the bot's top role (not managed), gets `qRoleId`, and is timed out for `timeoutSec` (humans only; done after the role PATCH so former admins can be timed out). A bot instead has its managed role's permissions set to 0. Removed roles and the original bot-role permissions go to D1 `nuke_quarantine` (migration 012, kept until release, merged on re-quarantine). Members above the bot are only partially quarantined: the log says so and the owner is DMed even with `ownerDm` off. The quarantined list plus `qr` reach the Gateway via `gatewayTargets` (read from D1 on each targets fetch; `pokeGateway` after every change).
  - `rules.js` `isUnquarantine` flags giving a quarantined member a role, removing `qr` or their timeout, editing or deleting `qr`, or cutting the bot role's permissions as kind `unq` (instant, not configurable). `fixUnquarantine` re-quarantines the target or resets `qr` to 0 permissions, also for `NUKE_MORE`.
  - Log buttons `an_b:rel|ok:<incident>` (owner/trusted only) release (restores roles that still exist below the bot, clears the timeout) or mark it checked. The quarantine role is created and denied per channel from the panel's ⚙️ view (`an_p:q`), reusing warn's `applyAppealRole` (now takes an audit reason).
- **Restore** (`restore.js`): the log's `an_b:rs:<incident>` replies with an ephemeral confirm whose button `an_b:rsc:<incident>:<exp>:<sig>` is HMAC-signed (`lib/challenge.js`, purpose `antinuke`, bound to guild + user, 5 min). `startRestore` sets `restore_status = 'running'` (migration 013). `restoreStep` (core.js) takes a lease (`restore_lease`), runs `runRestore` within `budget`, releases it, and PATCHes the log. It is called from the button's `waitUntil` and then from `scheduled` every minute until done; incidents still running after 7 days are abandoned, and `purgeIncidents` skips running ones.
  - `runRestore` recomputes the pending actions on each pass (up to 3 per call) and orders them by phase. The phases: recreate deleted roles → one bulk role-position PATCH → categories → channels (parents and role overwrites remapped via `restore_map` `{ r, c, pos }`) → re-apply a recreated role's overwrites on surviving channels (`wip:<newRole>:<index>` state, resumable) → revert updates (newest first, so the oldest value wins) → member roles/nick/timeout → bans → delete created channels/roles/webhooks and kick added bots → guild settings.
  - Roles changed and then deleted are recreated with the pre-change values, masked to the bot's own permissions. A 429/5xx stops the pass and leaves the action pending. Per-action results are `nuke_actions.restore_state` = `done:|fail:|skip:<text>`, shown as icons in the log.

### Honeypot
Relies on the Gateway forwarding `HONEYPOT` events (author + roles only, no content) for channels listed in KV `honeypot:channels`; its posted warning message IDs and the per-channel caught counter live in D1 `honeypot_posts` (incremented atomically, then the warning is PATCHed).

### Permscan
`features/permscan/` lists roles holding the high-risk bits in `DANGER` (bot roles and chosen roles can be excluded) and strips/restores selected bits; the selection travels in custom_ids (`permscan_p:strip:<role>:<bits base36>`), nothing but the exclusions is stored.

### Botgroup
`features/botgroup/` gives every bot a shared, permission-less cosmetic role: bots are found from their managed roles (`tags.bot_id` in `GET /guilds/{id}`) plus the member list when Server Members Intent allows it (`core.js` `detect`/`sync`); the Gateway forwards `BOT_JOIN` from bot `GUILD_MEMBER_ADD` and bot-managed `GUILD_ROLE_CREATE`, and cron re-syncs each guild once an hour. Bots already given the role are remembered (`known` in KV) so a manual removal isn't undone except by the panel's 🔄 button.

### Warn
- **Commands & permissions**: `features/warn/` is the one `/secure` module with its own commands: `/warn user reason [points]` (reason autocompletes from templates) and the context menus 「警告する」/「このメッセージで警告」 (modal `warn_m:<user>:<inGuild>[:<channel>:<message>]`), shown to Moderate Members (`default_member_permissions` 1<<40) and gated by `canWarn(i, cfg)`: admins always, otherwise members holding one of `warnRoles` if any are set (replacing the Moderate Members rule; the guild's Integrations settings must also show the commands to those roles), else Moderate Members; the panel (`warn_p:`) is admin-only.
- **Levels**: each warning is a D1 `warnings` row with a weight (1-5 points); the level is the sum of non-revoked rows newer than `expireDays`, computed at query time (no cron), and `steps` fire once when an issue crosses a threshold (highest crossed only). The DM is sent before kick/ban. Log messages carry a `warn_undo:<id>` button; revoking never undoes punishments.
- **Reuse**: `issueWarning` (`core.js`) may trigger verify's `autoReverify` (adds a 再認証 log field), and returns `{ id, level, step, failed, actionText, text }` and is reused by honeypot's `warn:<points>` actions (`channelId: null`, `source`).
- **Appeals** (`appeal.js`, D1 `warn_appeals`, one row per warning as the claim): the `warn_ap:<guild>:<warning>` button works from DMs (no `guild_id`), opens a `ticket-appeal-*` channel shaped like a ticket so `ticket_close` and `staff.js` handle it; a timed-out member gets `appealRoleId` (denied `APPEAL_DENY` on every channel via `applyAppealRole`, overridden by their member overwrite in the appeal channel) and the timeout lifted; `warn_ad:ok|ng:<warning>` accepts (revoke) or rejects (re-timeout until `timeout_until`), and `scheduled` drops the role once `timeout_until` passes without a decision. A failed removal is retried hourly via `role_retry_at` (migration 009, logged on the first failure only); never shift `timeout_until` for this, since rejection re-times-out until it.
