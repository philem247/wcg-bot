# Roadmap: safer sending, multi-platform, WhatsApp risk notice

Started 2026-12-08. Update the **Status** lines as work lands. Multiple WhatsApp
numbers are deliberately **out of scope for now**.

## Why

- Baileys is an unofficial WhatsApp client. WhatsApp can restrict or ban the
  number at any time, and it bans on send **rate** and on user reports.
- Platforms with official bot APIs (Telegram, Discord, Slack) carry no ban risk.
  Moving there is the real fix; slower, more human sending buys time on WhatsApp.
- The suggestion that prompted this: sell it as an all-platform bot, tell
  WhatsApp users about the risk up front, tighten anti-spam pacing.

## Order

**Priorities as of 2026-12-23:** own spelling audio (section 6) is one of the
top priorities, paused until the owner says to start.

**Priority change 2026-12-09:** build TicTacToe (item 0) first. Everything
below it is paused until it ships.

0. TicTacToe with rolling marks (item 0)
1. Slower, more human sending (item 1)
2. Adapter split in the router (item 2, stage A)
3. Telegram adapter (stage B)
4. WhatsApp risk notice (item 3), before anything is sold
5. Discord adapter (stage C)
6. Slack only if someone asks (stage D)

Commit each step on its own, tests passing.

---

## 0. TicTacToe (rolling marks)

**Status:** built 2026-12-09 in two steps. The first version (any member opens a
1v1 lobby) was replaced the same day by the admin-gated tournament format in the
"Revision" section below, which is what is in the code now. A winning move on
move 30 counts as a win, not a draw, and illegal or occupied-cell moves are
ignored silently.

### Why it is built this way

Classic TicTacToe mostly ends in draws, and a perfect bot can never lose. So
the game uses **rolling marks**: each player may have only **3 marks** on the
board. Placing a 4th removes that player's oldest mark, and the board shows
which mark will vanish next. The board keeps changing until someone lines up
three, so draws basically cannot happen. A **30-move cap** ends any stalled
game; the cap result is a draw with no leaderboard points.

### Structure (same pattern as Scramble)

- `engine/tictactoe.js`: pure logic, no clock or randomness of its own (time
  via `now`, randomness via `random`). Exposes `state`, `join(player, at)`,
  `submit(player, text, at)`, `tick(at)`, `end(at)`. Emits events such as
  `ttt_lobby`, `ttt_start`, `ttt_move`, `ttt_over`, `ttt_terminated`.
- `transport/router.js`: `/ttt` command (start, join, bot, end, stats), added
  to `KNOWN_COMMANDS`, the help text and the leaderboard hook, wired like
  Scramble. One game per chat, as for every other game.
- `transport/render.js`: events to text. Board is a 3x3 emoji grid (1-9 for
  free cells, X and O for marks, a distinct look for the mark about to vanish).
  Board events use kind `turn` so stale boards coalesce in the outbox.
- README command table, tests for the engine, router wiring and the bot.

### Rules decided

- **Anyone can start** a game. It expires after **60 s** with no opponent.
- Commands: `/ttt` opens a lobby, `/ttt join` joins it, `/ttt bot` plays the
  bot, `/ttt end` (the starter or an admin), `/ttt stats`.
- Moves are the digits 1-9, only heard while a game is running and only from
  the player whose turn it is. A player cannot play themselves.
- **45 s per move**; a missed move forfeits.
- **Easy bot opponent in version one**: wins if it can, blocks if it must,
  otherwise plays randomly, so it can be beaten.
- Result recorded like other games: winner 1st, loser 2nd.
- **Vanishing marks are shown two ways:** each player's oldest mark is drawn
  faded (X becomes the thin cross, O becomes the round button), and a line
  under the board names them, for example "Fading next: (thin X) at 1,
  (round button) at 2". Both players' oldest marks are shown, since each
  vanishes on its owner's next move.

### Revision: admin-gated tournament format (decided 2026-12-09)

Replaces the "anyone can start" and `/ttt join` lobby rules above. Status:
built 2026-12-09, uncommitted until the owner commits. Tests pass, not yet
tried on the live bot. The tournament is not persisted, so a bot restart drops
a running one. There is no `/ttt status`. Pairing and bye code is now
duplicated a third time (`engine/tictactoeTournament.js`).

- **Every command is admin-gated**, as everywhere in this bot (the global
  "only admins can use bot commands" gate blocks all `/commands` for other
  members). The `/ttt` exemption from that gate is **removed**, so `/ttt`,
  `/ttt bot`, `/ttt end` and `/ttt stats` all need a group admin, owner or
  global admin. Players only type plain `join` and the digits 1-9.
- **Registration.** `/ttt` opens a **30 s** window; players type `join` (plain
  text, no prefix). The admin does not have to play.
- **2 to 16 entrants** play a single-elimination bracket with random pairings
  and byes; with exactly 2 it is a one-match bracket. Fewer than 2 closes the
  registration. Cap 16 entrants.
- `/ttt stats [all]` now shows the champion titles board, like `/tourney stats`.
- **Matches** are the rolling-marks game, one at a time. If a match hits the
  30-move cap it is replayed once with the first move swapped, then a coin flip.
- **Advancing is automatic**, with a **10 s pause** between matches so players
  can read who plays next.
- **Result:** the champion gets a title recorded in `tournament_wins` with type
  `ttt` (titles, not leaderboard points). Single games vs the bot stay
  unrecorded.
- **Build note:** follow `engine/wordleTournament.js` for registration, byes and
  pairing. That duplicates the bracket code a third time; extracting a shared
  helper is a later cleanup, not part of this change.

### Revision 2: drop rolling marks, trivia decides draws (decided 2026-12-09)

Replaces rolling marks, faded marks, the "Fading next" line and the 30-move
cap. Reason: after live play the faded marks were hard to read (they looked like
different pieces, both players' marks faded at once, the rule was implicit), and
the final board wrongly showed the winner's oldest mark faded. Status: built
2026-12-09, uncommitted until the owner commits; tests pass, not yet tried on the
live bot. The tiebreak question comes from the mixed bank and is marked asked for
the group; if the whole mixed pool were ever exhausted it recycles the group's
history like `/trivia` does.

- **Classic rules.** 3x3, three in a row wins, a mark stays once placed. Random
  first mover (cross moves first). 45 s per move, a missed move forfeits. Plain
  board, no symbols to decode.
- **A drawn board goes to sudden death:** one multiple-choice trivia question
  from the mixed bank (respecting the group's asked-question history). Only the
  two players can answer. First correct answer wins; a wrong answer loses on the
  spot (no guessing); if nobody answers within 20 s a coin flip decides.
- **Against the bot:** the human answers alone. Correct wins, wrong or no
  answer means the bot wins. Bot games stay unrecorded.
- **Tournament matches** use the same rule. The old "replay with swapped first
  move, then coin flip" rule is removed.
- Admin gating, 30 s registration, 2 to 16 entrants, 10 s pause between matches,
  champion titles and `/ttt stats` are unchanged.

### Later ideas (not in version one)

- Winner stays on: after a game the bot asks for the next challenger, which
  makes it a group game.
- Connect Four, reusing most of this structure.
- TicTacToe matches inside the tournament bracket.

---

## 1. Slower, more human sending

**Status:** done 2026-12-08 (uncommitted until the owner commits). Gap 1500 ms
+/-500 jitter, global 2/s, concurrency 2, typing presence, burst merge and fair
rotation, env vars in `.env.example` and the README. The `wa.js` typing code has
no automated test (no socket mock), so watch it on the live bot.
**Files:** `transport/outbox.js`, `transport/wa.js`, `config.js`, `README.md`,
`transport/outbox.test.js`

Today (`createOutbox` defaults): `perChatGapMs = 400`, `globalPerSecond = 8`,
`maxConcurrent = 4`. No jitter, no typing indicator.

### Changes

- **Per-chat gap** 400 ms -> about 1500 ms, plus random jitter of +/-500 ms per
  send, so the rhythm is not fixed.
- **Global cap** 8 -> 2 messages a second. `maxConcurrent` 4 -> 2.
- **Typing presence** before each plain text send in `wa.js` `send()`:
  `composing`, a short wait scaled to text length (about 300 ms plus a few ms
  per character, capped near 1.2 s), then the send, then `paused`. Skipped for
  reactions and images. A presence failure must never fail the send.
- **Env vars** with the new defaults, documented in the README config table:
  `OUTBOX_PER_CHAT_GAP_MS`, `OUTBOX_GLOBAL_PER_SECOND`.
- Games stay playable: answer timers run independently of send pacing.

### Burst handling

A burst is several messages queued for one chat at once, for example the answer
reveal, the scoreboard and the next question. With the slower pacing that takes
seconds and can starve other chats. The fix has three parts:

1. **Merge queued plain texts.** When a chat has two or more due messages that
   are plain text (no image, no reaction, no quoted reply), send them as one
   message joined by a blank line, up to about 1500 characters. Never merge
   `turn` messages, because turn coalescing relies on them staying separate.
   Fewer sends means a lower rate and a more human pattern.
2. **Fair rotation.** `pickNext` walks the queue map in insertion order, so the
   earliest chats always win once the global rate is low. Rotate the starting
   chat after each dispatch so every chat gets a turn.
3. **Keep the existing shedding.** Cosmetic messages are already dropped when a
   chat has more than 5 queued, and `turn` messages already coalesce to the
   newest. Do not change these.

### Tests

- Update `outbox.test.js` for the new defaults.
- Jitter stays within bounds.
- Two queued plain texts become one send; a `turn`, image or reaction is never
  merged; the merged text keeps order and respects the length cap.
- Rotation: with a low global rate, a later chat is served before an earlier
  chat gets a second send.

---

## 2. Multi-platform support

### Stage A: adapter split (nothing user-visible changes)

**Status:** built and confirmed working on the live bot
2026-12-23.

- `transport/platform-wa.js` holds the WhatsApp identity rules: owner and admin
  checks, `@lid` to phone resolution, tagged users, mention IDs, group admin
  lookup. `createRouter` takes it as `platform` (WhatsApp by default).
- **No database migration** (decided 2026-12-23, replaces the `wa:` prefix
  plan). WhatsApp IDs stay as they are, since they already end in `@g.us`,
  `@s.whatsapp.net` or `@lid`. Only new platforms use a prefix (`tg:`, `dc:`).
- Left for Stage B: converting `*bold*` and `@mentions` when sending, and
  moving the owner and admin number display in `/admins` behind the adapter.
  Adapter methods must not use `this`.
- Engines, database, rendering and pacing are unchanged.

### Stage B: Telegram

**Status:** B1 built and confirmed working on Telegram
2026-12-23 (owner tested on their PC). B2 built (Logo Quiz, Guess the Flag,
Spelling Bee, photos, voice messages, reactions, backticks), confirmed working 2026-12-23. Deployed to the server and working.

Decided: commands and game starts are **admins only**, as on WhatsApp. Built in
**two parts**, each tested before the next.

- **B1:** connect, commands, text games, player names, admin checks.
- **B2:** images (logo, flag), spelling audio, reactions.
- **Database backup** (2026-12-24, built, not yet confirmed live): weekly and on
  `/backup`, sent to the owner on Telegram, without WhatsApp keys. Restore steps in README.

Shape:

- One process, shared games map and database. Telegram starts only when a bot
  token is set. Library: grammY. Its own outbox with its own pacing.
- Chat and user IDs stored as `tg:...`, so leaderboards stay separate.

To handle:

- Names: mentions need the player's name, stored so it survives a restart.
- Formatting: convert `*bold*` and `_italic_` when sending, escaping the rest.
- Admins: Telegram group admins (including anonymous ones) plus owner and global
  admins by Telegram user ID.
- `/promote`, `/demote`, `/ban`, `/unban`: reply to the person's message.
- Strip the `@botname` suffix from commands.
- Pacing: about 20 messages a minute per group (check the current Telegram limit).
- Audio: send spelling clips under a neutral filename, or the word is shown.
- Reactions: only a fixed emoji set is allowed, so the tick may need changing.
- Leave the WhatsApp risk notice and WhatsApp welcome out of Telegram.

Access control (decided 2026-12-23, Telegram only for now, part of B1):

- Groups need approval. Added by the owner or a global admin: approved
  automatically. Added by anyone else: the bot posts one line with the group ID
  and messages the owner. Nothing else works there until approved.
- `/approve <id> [days]` (no days means permanent), `/unapprove <id>`,
  `/groups` with expiry dates. When an approval lapses the bot says so once.
- Direct messages: owner and global admins only. Others get one line on Start,
  then are ignored.
- Payment is taken by hand for now. **Before charging:** replace the unlicensed
  spelling clips and the non-commercial Alan voice, and check Telegram's payment
  terms (digital services may have to be paid in Telegram Stars).

Protecting WhatsApp:

- A Telegram error must not stop the WhatsApp side.
- The WhatsApp traffic watchdog must ignore Telegram games.
- A switch to turn WhatsApp off, so Telegram can be tested locally without a
  second login on the same session.

Owner's setup: `/newbot` in BotFather, privacy mode off with `/setprivacy`, token
in `.env`, a test group with the bot added.

Follow-up after first live test (2026-12-23), built and confirmed:

- Owner commands in /help; /approve, /unapprove, /groups in private chat only.
- Inline buttons for approval. The owner's own additions are approved at once,
  with a message offering 30 days, forever or remove.
- Unapprove or reject: the bot says goodbye and leaves. On expiry it stays.
- Command suggestions, reply to the owner's Start, expiry reminder, startup
  message, keep data when a group becomes a supergroup.

Still to do:

- Bot profile in BotFather: description, about text, picture.
- Database backups: done 2026-12-24. Own privacy policy: skipped for now by the owner (Telegram standard bot policy applies).

### Stage C: Discord

**Status:** C1 built 2026-12-25, tests pass, confirmed working on Discord (owner tested on their PC).
Servers the owner or a global admin owns are approved at once; all others wait,
since seeing who added the bot would need the View Audit Log permission.
`/admin` lists only admins seen since the last restart (listing members needs
another privileged intent). C2 (logos, flags, spelling audio, reactions) built
and confirmed working. Deployed to the server and working, memory under
350 MB (2026-12-25).

Shape:

- Same single process. discord.js. Starts only when a token is set, with a
  `DISCORD_ENABLED` off switch like Telegram. Its own outbox and pacing.
- Commands are **native slash commands** (Discord's `/` menu), passed to the
  existing router as text. Extra words go in one box (`/wcg start`). `/ban`,
  `/unban`, `/promote`, `/demote` take a user picker (slash commands cannot
  reply to a message). Each command must be acknowledged within 3 seconds.
- Players type `join`, digits and answers as normal messages (needs the
  Message Content Intent; Discord requires approval for it once a bot is large).
- Admins: members with "Manage Server", plus owner and global admins by Discord
  user ID.
- **Each channel is its own "group"** (game and leaderboard), IDs prefixed
  `dc:`. **Approval is per server**, with the same buttons, expiry days,
  `/approve`, `/unapprove` and `/groups` as Telegram. Alerts go to the owner by
  Discord DM.
- To handle: WhatsApp `*bold*` must be sent as `**bold**`; send spelling clips
  under a neutral filename; a Discord error must not stop the other platforms;
  the WhatsApp traffic watchdog must ignore Discord games.

Built in **two parts**, each tested before the next:

- **C1:** connect, commands, text games, admin checks, server approval.
- **C2:** logos, flags, spelling audio, reactions.

Memory: the panel showed 250 to 380 MB in use with WhatsApp and Telegram
(2026-12-25). Discord is estimated at 40 to 80 MB more (not measured). Keep
discord.js caches small, measure on the owner's PC before deploying, and
upgrade the server if the total nears 450 MB.

Owner's setup before testing C1: create the application and bot in the Discord
Developer Portal, turn on Message Content Intent, put the token and owner user
ID in `.env`, invite the bot to a test server.

### Stage D: Slack

**Status:** not started, low priority. Only if someone asks.

### Decisions (2026-12-08)

- **One process** runs all platforms. Each platform gets its **own send pacing**
  (the 2 msg/s cap is WhatsApp-only; Telegram and Discord allow far more). Keep
  the design splittable into separate processes later.
- **Leaderboards separate per platform.** No cross-platform account linking.
- **Hosting model: the owner hosts one bot for everyone** (one Telegram bot, one
  Discord bot that communities invite). Upgrade the server as communities join.
  Customer self-hosting stays possible, since the code works either way.
- **Build order:** WhatsApp (unchanged), then Telegram, then Discord. Slack only
  if someone asks. WhatsApp keeps working exactly as today throughout.
- **Check memory before adding Discord**, and raise RAM when needed.

### Current server (bot-hosting.net panel)

512 MB RAM, 25% CPU (a quarter of one core), 2 GB storage. RAM and CPU can be
raised later. Measured here: loading the question bank costs about 36 MB, the
bare process about 80 MB. Estimate: Telegram adds roughly 30-60 MB, discord.js
more. The real limit is CPU: the database calls are synchronous and have stalled
the event loop before, and in one process a stall pauses every platform. Not yet
checked: whether bot-hosting.net's rules allow WhatsApp bots.

---

## 3. WhatsApp risk notice

**Status:** built 2026-12-23, uncommitted, tests pass. Added to /help, a new
bot-added-to-group welcome and the README; no auto-join code exists. The
welcome is not yet tried live, and no sales page exists yet

Plain text for the owner to review, not legal wording. Place it in:

- the README,
- the `/help` text and the welcome message when the bot joins a group,
- any page or message used to sell the bot.

It should say:

- WhatsApp support uses an unofficial connection, so the number can be
  restricted or banned.
- The other platforms do not have this risk.
- Rules: only run the bot in groups where an admin added it, never auto-join
  groups.

A real T&C document is for the owner or someone qualified to word.

---

## 4. Connection hardening and the WhatsApp logouts (2026-12-14)

**Status:** code done and committed, tests pass, **not yet tried on the live
bot**. Nothing here is on the roadmap order above; it came from the owner asking
why the bot disconnects prematurely. Review only, no new feature work started.

### Where it came from

The owner got `sessionManager.js` from another bot author (Zenon, "Xmd" bot,
Baileys 7, multi-user, controlled through a Telegram bot) and asked how to use
it. It was **not** dropped in: it is tied to Telegram user IDs, his own
`zenon-engine`, and one process holding many WhatsApp numbers. Only ideas were
ported into `transport/wa.js`.

### Main observation (read this first)

The server copy of `wcg.db` had **6 rows in `wa_dead_sessions`**, from about
2026-12-07 to 2026-12-11, gaps from 1.4 hours to 2 days. Each row is a 401
`loggedOut` that **WhatsApp's server sent** (Baileys `socket.js` turns a
`failure reason=401` node into `loggedOut`). Reconnect bugs cannot cause that.
That copy also held only an unregistered creds row and no Signal keys, so it
needs a fresh pairing, and about 66 of its 72 MB is free pages (a `VACUUM`
would reclaim it). The timing overlaps the anti-spam pacing experiments, but the
cause is unproven. The new `detail=` in the close log is meant to settle it.

### Changed in `transport/wa.js` (tests in `transport/wa.test.js`, 40 pass)

- **`cachedGroupMetadata`** is now supplied (`getGroupMeta`, 5 min cache, cap
  500, cleared on `group-participants.update` and `groups.update`). Baileys
  calls it on every group send; without it each send made a network
  `groupMetadata` query. `getGroupAdmins` now uses the same cache.
- **Own sends are cached** for `getMessage`, so retry receipts for messages we
  sent can be re-encrypted. Before, only inbound messages were cached and the
  retry was silently skipped.
- **`resolveWaVersion`**: web version first (`fetchLatestWaWebVersion`), Baileys'
  GitHub list second, 6 h cache, refetched after a 405 close. Before: fetched
  once per process, never refreshed.
- **Reconnect**: `nextFailStreak` / `failBackoffDelay` give 3 s, 6 s, 12 s ...
  capped at 60 s for repeated quick failures (a connection up 30 s or more
  resets it); 440 keeps its own existing backoff; 405 waits at least 10 s. A
  reconnect attempt that throws is now retried (`scheduleReconnect`); before it
  was an unhandled rejection and the bot stayed dead. `shutdown()` clears the
  timer.
- **IPv4-first DNS** (`dns.setDefaultResultOrder('ipv4first')`) for container
  hosts. Baileys' keepalive closes with 408 after 35 s of no received data, so
  a bad network path shows up as 408s.
- **Diagnostics**: `describeCloseData` appends `detail=<WhatsApp's attrs>` to
  the Disconnected and Logged out log lines.
- Not changed on purpose: browser string (only used at pairing), `MARK_ONLINE`,
  the watchdogs, the `loggedOut` wipe-and-exit.

### Deliberately not taken from Zenon's file

- Wiping the session folder on 403 or badSession (can destroy a good session).
- The `❉` prefix, small-caps rewriting and emoji replacement (his branding, not
  an anti-ban measure). His "nobody got banned" claim is anecdotal: his bots
  run on personal numbers answering occasional commands, ours is a game bot
  sending a lot into groups.
- Multi-user session maps and per-user limits.

### What Zenon's Telegram part actually is

His Telegram bot is only a **pairing panel**: a person sends their phone number,
his program calls `requestPairingCode`, the bot returns the code, the person
enters it in WhatsApp Linked Devices, and their own number then runs his bot.
The WhatsApp link is the same Baileys connection we use, so it adds no
stability or ban protection. It lets many people link their own numbers, which
is the "multiple WhatsApp numbers" item under "Not now". It is **not** Stage B
(a real Telegram games bot on the official API); do not confuse the two.

### Session-ID sites (levanter-style)

We already have the core of it: after pairing, `connect()` prints a base64
`SESSION_ID` (`store/auth.js` `encodeCreds`) that goes into `.env` or the panel
and is loaded on boot, with `wa_dead_sessions` blocking reuse of a logged-out
one. What such sites add is a web page that does the pairing for you and hands
the string over. Only worth building if customers will pair numbers; for one
number the existing flow already works. A site would hold the creds briefly, so
it must be run by the owner and close its pairing socket before the bot starts.

### Follow-up 2026-12-14 (later): "connected but never receives" and the Baileys upgrade

**Status:** committed and pushed (`294af77`), tests pass, **deployed
2026-12-14 ~22:57 and confirmed working live: the bot responds to commands
again, no re-pair needed.** Done after the live logs showed the bot sending
fine but receiving nothing from other people.

**Live result:** with `WA_LOG_LEVEL=error` the first minute after boot logged a
burst of `failed to decrypt message: no sender key record` (all `skmsg`, group
messages, mostly `@lid` participants). That was the real fault, hidden before
because the baileys logger was silent: the bot had no sender keys for those
members. Baileys 7.2.2 sends retry requests and the keys are re-learned as
people chat, so it self-heals without re-linking. One `SyntaxError: Unexpected
non-whitespace character after JSON at position 15` was logged ~17 s after
connect (source not identified; stack was truncated by the panel; not our own
`JSON.parse` calls, which catch their own errors; likely a baileys newsletter
mex notification or app-state parse). It happened once and is non-fatal; if it
recurs, capture the `msg` field at the end of the log line.

**Evidence (from server logs, both wcg-bot and goalnotif-bot on the same
number, 3 linked devices incl. Levanter, which does not have the problem):**
`inbound 5m` showed only `byType=append` echoes of the bot's own sends and
`SILENT 5m` after reconnects, in groups that are always active, with
`decryptFails=0`. Reconnects (428 connectionClosed every 25-40 min) did not
fix it. `MARK_ONLINE=true` and `WA_LOG_LEVEL=error` made no difference (the
owner set them in the env file; whether the panel applied them was not
confirmed). Note `decryptFails=0` proves nothing: it only counted libsignal
console lines, and baileys reports "failed to decrypt message" through its own
logger, which is silent by default.

**Cause (best evidence, not proven):** we ran `baileys 7.0.0-rc14` (Jul 2026).
Upstream issue WhiskeySockets/Baileys #2908 is the same symptom (socket open,
outbound works, `messages.upsert` never fires, rc14) and is still open; #2901
(rc13/rc14 rebuild Signal sessions with contacts on nearly every send, group
sender keys then fail to decrypt) was fixed on master on 2026-12-11. Levanter
uses its own private Baileys fork, not npm rc14, which likely explains why it
works on the same number. 7.0.2 and 7.2.2 are also security releases (handshake
certificate check, retry receipts, remote crashes, link-preview SSRF).

**Change:** `baileys` 7.0.0-rc14 -> **7.2.2**, `libsignal` override removed
(7.2.2 needs libsignal ^7.0.1, now a Rust/WASM core). `getMessage` now returns
only messages WE sent (required since 7.0.2: retry receipts are answered only
with own sends), so inbound messages are no longer cached. Fixed
`getGroupAdmins` learning the lid->phone map from `p.jid` (never existed) -
participants carry `phoneNumber`. Checked: all baileys imports still exist,
`store/auth.js` is generic over key category so the new `message-secret` type
round-trips, rc14-era session rows still decode (no forced re-pair expected).

**Things that changed behavior, read before debugging:**

- Stream errors now follow WhatsApp Web: a `<conflict>` of type `replaced` is
  440; any other conflict, or code 516, is 401 loggedOut (device removed);
  a stream error with no code is 408. Our 401 handler (wipe, mark dead, exit)
  is the correct response. rc14 mapped most of these to 500 badSession.
- **The deaf-socket pre-key repair is now inert.** libsignal 7 prints nothing
  to the console, so `quiet.js`' patterns never match and
  `getDecryptFailCount()` stays 0, so `shouldRepairPreKeys` can never trip.
  Possible follow-up: count baileys' own "failed to decrypt message" error
  (would need a pino stream/hook on `waLogger`; level `silent` drops it).
- Images still send without `sharp`/`jimp` installed, but without a thumbnail
  (baileys logs "failed to obtain extra info" at warn level only).
- `uploadPreKeys()` now uploads 812 keys by default (bigger batch, harmless).
- Optional `listIds` is not implemented in our key store, so cleared-chat
  `message-secret` rows are never pruned (slow `wa_keys` growth).

**Next steps:** keep `WA_LOG_LEVEL=error` for about a day (it is the only way
to see decrypt failures; noisy for the first hour, then quiet) and watch
`inbound 5m` for `notify=` rising and no long `SILENT` runs. Do not restart
repeatedly while sender keys rebuild. Only if decrypt errors persist and
`notify` stays at 0, unlink the device and re-pair **once** (the upgrade stops
new damage but does not repair already-broken sessions, per #2901). Port the
same upgrade to goalnotif-bot (separate repo, own copy of `transport/wa.js`,
same symptom) once wcg-bot has run a few stable hours; not done yet.

### Advice given to the owner

1. Deploy, re-pair, do not send anything in the first minutes after pairing,
   never run the same `SESSION_ID` on two hosts.
2. Wait for the next disconnect and read `detail=` before building more.
3. Use a dedicated number and fewer groups.
4. Telegram games bot (Stage B) remains the only fix for ban risk. Order stays:
   risk notice, Stage A (with the DB id migration planned first), Stage B.

---

Database size (2026-12-23): the 14 December server copy was 69 MB with about
66 MB empty pages. An owner-only `/vacuum` command was added (refused while a
game runs; replies with size before and after and the largest tables). Not yet
confirmed on the live database, now 100 MB or more; if it does not shrink much,
read the table sizes in the reply.

---

## 5. Spelling bee (top priority from 2026-12-22)

**Status:** built 2026-12-22, uncommitted, tests pass, not yet tried on the live bot. Answering stays as built (first one-word message counts), pending player feedback. Clips run about 13 s, so about 17 s of the 30 s turn remain after one listen. Goes ahead of
everything left in the order above.

### Rules

- School spelling bee. Knockout turns: players join, each gets their own word in
  turn, a miss eliminates, last one standing wins.
- Admin-gated like every command: `/spell` (open), `/spell end`,
  `/spell bad` (block the last word for good), `/spell stats [all]`. Players
  type plain `join`; 30 s window, 2 to 16 players.
- One attempt per turn, 30 s, timer starts after the clip is sent. No `repeat`
  command (players can replay the clip).
- Words get harder by round: levelOneNEW, then levelTwoNEW, then levelThreeNEW.
- If everyone left in a round misses, nobody is eliminated that round.
- Champion gets a title in `tournament_wins` with type `spelling`.
- Capitalised words (names) are left out. British and American spellings are both
  accepted where a pair is known. Phone autocorrect can still help players.

### Audio

- Source: `sabrina-aip/spellcheck` on GitHub,
  `assets/audio/{levelOneNEW,levelTwoNEW,levelThreeNEW}/<word>.mp3`. Each clip
  says the word and its meaning, some add etymology. The repo has **no
  licence** and the owner is not selling the bot for now; revisit before a sale.
- This repo holds only the word list, never the audio (it is public).
- A clip is downloaded on first use and cached on the server (cap about 200 MB,
  oldest deleted first, folder git-ignored). The next player's clip is fetched in
  advance. A failed download picks another word and never eliminates anyone. If
  GitHub is unreachable, cached words are used; with too few, the game does not
  start.
- Words the source README lists as badly pronounced are blocked from the start.

---

Follow-up 2026-12-22: `/spell bad` replaced by `/spell block <word>`,
`/spell unblock <word>` and `/spell blocked` (owner and global admins only).
From round 2 each round has a 1 in 3 chance of being a tough round (8+ letters,
not in common.txt). Shorter start message; TicTacToe messages mention the
trivia tie-break.

---

## 6. Own spelling audio (PRIORITY, paused 2026-12-23)

**Status:** samples made and voice chosen; the owner paused before the full set.
**This is one of the top priorities** to resume. Do not start until the owner
says so. The live bot still uses the old clips (section 5) until then.

### Why

- A suggestion to drop the long meanings and only repeat the word. Current clips
  run about 13 s, leaving about 17 s of the 30 s turn.
- The current source (`sabrina-aip/spellcheck`) has no licence, is about 1.5 GB,
  and the owner wants their own audio.

### Decided

- **Voice:** Piper `en_GB-alan-medium` (British male). The owner's words: the best
  heard so far.
- **Format:** "Your word is, <word>." then "Meaning: <definition>." then
  "<Word>." Saying the word twice with the meaning helps spelling and tells
  sound-alikes apart. Saying it three times with no meaning was tried and
  sounded odd.
- **Meanings:** short, plain, written for this game (by sub-agents), never using
  the word itself. Not the first WordNet sense.

### Licence warning

`en_GB-alan-medium` is **not licensed for commercial use** (Mycroft AI,
"All Rights Reserved" dataset note in its model card). Fine while the bot is not
sold. **Before any sale, remake the audio** with a voice that allows it;
`en_GB-cori-high` is public domain.

### Voices tried

| Voice | Licence | Owner's verdict |
|---|---|---|
| `en_GB-alba-medium` | CC BY 4.0 (credit required) | not chosen |
| `en_GB-cori-high` | public domain | good |
| cori pitched about 10% lower (`cori-deeper`) | public domain | much better, but a bit rushed and could be more audible |
| `en_GB-alan-medium` | non-commercial | **chosen** |

For the final Alan clips, also try slightly longer pauses between parts and even
out the volume (the agent's suggestion, not yet heard by the owner).

### Where things are

- Folder `C:\Users\hp\wcg-spelling-audio` (outside this repo): `venv` with
  `piper-tts`, `lameenc`, `nltk`; `voices`; `nltk_data` (WordNet).
- Scripts: `sample.py` (word three times), `meaning_sample.py` (word, meaning,
  word, with WordNet meanings), `voice_sample.py` (deeper cori and Alan, with
  hand-written meanings).
- Samples: `samples\{alba,cori,cori-meaning,cori-deeper,alan-male}`, 10 words
  each: rhythm, necessary, accommodate, bureaucracy, quadriceps, mellifluous,
  chrysanthemum, onomatopoeia, unconscionable, disquisition.

### Figures

- Word list: 4,823 words (`data/spelling-words.json`).
- WordNet has a meaning for 4,420 of them; 403 have none (e.g. gelato, selfie,
  calzone). Its first sense is often poor (necessary: "anything indispensable";
  bureaucracy: "nonelective government officials"; chrysanthemum defined with its
  own name), so meanings are to be written instead.
- Alan clips with meaning run about 8 s. Full set estimated at 150 to 250 MB
  (48 kbps MP3; 32 kbps would be smaller).

### Steps to do

1. **Meanings:** sub-agents write one short definition per word, in batches. An
   automatic check rejects ones that are too long or contain the word. Rare words
   are checked against a dictionary. This is the step that uses the most Claude
   allowance.
2. **Trial batch:** 30 random clips for the owner to listen to before the rest.
3. **Audio:** generate on the owner's laptop, likely around an hour.
4. **Hosting:** a new public GitHub repo, separate from the bot's, noting the
   voice's licence. **Ask the owner before creating it.**
5. **Bot:** point `transport/spelling-audio.js` at the new repo and clear (or
   rename) `data/spelling-cache/` so old clips are not reused. Update README
   and this file. Tough rounds, block list, answering rule and 30 s turn stay.

Since clips carry meanings, sound-alike filtering matters less than in the
word-only idea, but the existing block list stays.

---

## Not now

- Multiple WhatsApp numbers (a session pool, group-to-number mapping, separate
  auth state per number). Revisit when there are paying users.
- ~~Upgrading Baileys~~ - done 2026-12-14 (rc14 -> 7.2.2), see section 4.
  Future upgrades: re-read the release notes for behavior changes first.
