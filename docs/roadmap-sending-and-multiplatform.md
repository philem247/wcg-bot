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

1. Slower, more human sending (item 1)
2. Adapter split in the router (item 2, stage A)
3. Telegram adapter (stage B)
4. WhatsApp risk notice (item 3), before anything is sold
5. Discord adapter (stage C)
6. Slack only if someone asks (stage D)

Commit each step on its own, tests passing.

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

### Open decisions

- One process running all platforms, or one process per platform?
- Leaderboards separate per platform, or shared?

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
