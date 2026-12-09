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

**Status:** not started

- One small adapter interface: `send(chatId, text / image / mentions)`,
  `getAdmins(chatId)`, `resolveSender(msg)`, `formatText()`.
- Platform-prefixed chat and user IDs in the DB (`wa:`, `tg:`, `dc:`), with a
  migration for existing rows.
- Move WhatsApp-specific code out of `transport/router.js` behind the adapter:
  JID handling, LID resolution, `*bold*` formatting, group admin lookups.
- Engines in `engine/` stay untouched; they only emit events.
- Risk: this touches the most code and the router tests. Keep the existing
  tests passing as the safety net.

### Stage B: Telegram

**Status:** not started

- Official bot library (grammY). Needs a bot token from BotFather.
- Commands, group admin checks, images for the logo and flag quizzes, Telegram
  Markdown formatting.
- Telegram bots only see all group messages with privacy mode off, which the
  plain-text answers (trivia, Wordle) need.

### Stage C: Discord

**Status:** not started

- discord.js. Needs the message-content intent, slash commands or the same `/`
  prefix, and role-based admin checks. Different formatting and rate limits.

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

**Status:** not started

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

## Not now

- Multiple WhatsApp numbers (a session pool, group-to-number mapping, separate
  auth state per number). Revisit when there are paying users.
- Upgrading Baileys.
