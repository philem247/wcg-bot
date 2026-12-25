# WCG Bot — WhatsApp Multiplayer Game Bot

A self-hosted WhatsApp bot for group game nights: Word Chain, Trivia, Word Scramble, TicTacToe, Spelling Bee, Logo Quiz, Riddle Quest, Guess the Flag, Concentration, and head-to-head Trivia and Wordle Tournaments, all running out of one Node process against a single group chat's messages. No database server, no native build step — everything lives in one SQLite file.

## WhatsApp risk

This bot connects to WhatsApp through an unofficial connection, so WhatsApp can restrict or ban its number at any time.

- Only run it in groups where an admin added it.
- Do not make it auto-join groups.

Telegram and Discord use those platforms' official bot APIs and do not carry this risk.

## Requirements

- Node 22+ (uses the builtin `node:sqlite`, so there is no native compile step and no build tools needed on the host)
- No database server to install

## Setup

1. `npm install`
2. Copy `.env.example` to `.env` and fill in your values:
   - `PHONE_NUMBER`: The bot's WhatsApp number (country code + number, digits only, no +)
   - `OWNER`: Your WhatsApp number for full control
   - `ADMINS`: Comma-separated list of global admin numbers (optional)
   - Other variables control logging, timing, and the bot's prefix
3. `npm start`

On first run, the bot prints an 8-digit pairing code to the console. Enter that code in WhatsApp under **Linked Devices → Link with phone number**. A `515 restartRequired` disconnect immediately after pairing is normal — wait for the bot to reconnect.

### Auth: how credentials are actually stored

All WhatsApp credentials (the Signal identity and ratchet keys) are stored in the bot's own SQLite database (`wcg.db`), not in a `session/` folder — `session/` today holds only a `.lock` file that stops two instances from running against the same install at once.

- **First run, no `SESSION_ID` set**: the bot generates fresh credentials, stores them in `wcg.db`, and after the socket successfully connects, prints a base64 `SESSION_ID` string to the console. Copy that into your `.env` (or hosting panel) as `SESSION_ID` if you want a portable copy of the credentials outside `wcg.db`.
- **`SESSION_ID` set**: on boot, the bot decodes it and uses those credentials. If `wcg.db` already holds a *different* identity, it wipes the old one and adopts the `SESSION_ID` credentials instead — this is how you move a paired session to a new host without re-pairing.
- Either way, reads and writes go through `wcg.db`. `SESSION_ID` is just a portable snapshot of what's in there — it is optional, not a separate auth mode.

### Deploying to a hosting panel

Configuration works two ways: variables set in the panel, or an uploaded `.env` file. Panel variables take priority and act as overrides.

Since credentials live in `wcg.db`, there is no `session/` folder to SFTP-upload for auth purposes at all — either:
- Set `SESSION_ID` in the panel/`.env` before first boot (recommended — the bot adopts it immediately, no re-pairing), or
- Copy `wcg.db` itself to the new host, or
- Pair fresh on the host using the 8-digit code printed to the panel console, then grab the `SESSION_ID` printed after connect for next time.

`session/`, `.env`, and `wcg.db` are gitignored, so none of them arrive via git deploy.

**Critical: only one instance may run against a given install at a time.** `session/.lock` enforces this — if you copy `wcg.db`/`SESSION_ID` to a new host, stop the old instance first. Two live instances advancing the same Signal ratchets corrupt each other's session and force a re-pair.

Node 22+ is required on the host for the builtin `node:sqlite`.

## Telegram

Optional, and runs beside WhatsApp in the same process. Leaderboards are separate.

1. In Telegram, message [@BotFather](https://t.me/BotFather), send `/newbot` and follow the prompts. Put the token in `TELEGRAM_BOT_TOKEN`.
2. In BotFather send `/setprivacy`, pick your bot and choose **Disable**, otherwise the bot cannot see answers in groups. Do this before adding it to a group.
3. Start the bot, open a private chat with it and press **Start**. It replies with your Telegram ID: put it in `TELEGRAM_OWNER` and restart.
4. Add the bot to a group.

Groups need approval. A group the owner or a global admin adds the bot to is approved at once, and they get a private message with buttons to limit it to 30 days or remove it. Otherwise the bot posts the group ID, messages the owner with approve and reject buttons, and stays silent until approved. The owner is also reminded 3 days before an approval ends.

| Command (owner and global admins, private chat only) | Does |
|---------|------|
| `/approve <id> [days]` | approve a group, permanently or for a number of days |
| `/unapprove <id>` | remove the approval, drop any running game, say goodbye and leave |
| `/groups` | list approved groups and expiry dates |

Game starts and commands are for admins, as on WhatsApp. `/promote`, `/demote`, `/ban` and `/unban` work by replying to the person's message. All the games work on Telegram, including Logo Quiz (photos), Guess the Flag and Spelling Bee (voice messages).

Set `WHATSAPP_ENABLED=false` to run Telegram only.

### Database backups

With `TELEGRAM_OWNER` set, the bot privately sends the owner a copy of the database once a week, and on `/backup` (owner only, private chat). It holds scores, settings, approved groups and player IDs and names, but **no WhatsApp credentials**.

To restore:

1. Stop the bot.
2. Replace `wcg.db` (or your `DB_PATH` file) with the backup file.
3. **Delete `wcg.db-wal` and `wcg.db-shm`** if they exist. Leftovers from the old database can corrupt the restored one.
4. If you use WhatsApp, remove `SESSION_ID` from `.env` and any hosting panel. It carries the identity but not the Signal keys, so reusing it would leave groups undecryptable.
5. Start the bot and pair WhatsApp again with the code it prints (remove the old entry under **Linked Devices**). Save the new `SESSION_ID`.

## Discord

Optional, and runs beside the others in the same process. Each channel has its own game and leaderboard.

1. At the [Discord Developer Portal](https://discord.com/developers/applications) create an application. On its **Bot** page copy the token into `DISCORD_BOT_TOKEN` and turn on **Message Content Intent** (without it the bot cannot log in).
2. In Discord turn on **Developer Mode** (Settings, Advanced), right-click your name, **Copy User ID**, and put it in `DISCORD_OWNER`.
3. Invite the bot with the OAuth2 URL Generator. Scopes: `bot` and `applications.commands`. Permissions: View Channels, Send Messages, Send Messages in Threads, Read Message History, Attach Files, Add Reactions. Do **not** grant Administrator.
4. Restart the bot.

A server that you (or a global admin) own is approved at once. Every other server needs approval, even if you added the bot there: the bot posts the server ID, messages the owner with approve and reject buttons, and stays silent until approved. The owner is also reminded 3 days before an approval ends. Your privacy settings must allow the bot to message you, so share a server with it.

`/approve <server id> [days]`, `/unapprove <server id>` and `/groups` work for the owner and global admins in a private chat with the bot, as on Telegram.

Commands are Discord's `/` menu; extra words go in the `args` box (`/wcg` with `start`). `/promote`, `/demote`, `/ban` and `/unban` ask you to pick the person. Players type `join`, digits and answers as normal messages. Admins are members with **Manage Server**, plus the owner and global admins; `/admin` lists only those who have spoken since the last restart. Logo Quiz, Guess the Flag and Spelling Bee work too: pictures and clips are sent as attachments (a spelling word arrives as `clip.mp3` with a play button), so the bot needs **Attach Files** in the channel.

## Configuration

Environment variables (defined in `.env` and read from `config.js`):

| Variable | Default | Description |
|----------|---------|-------------|
| `WHATSAPP_ENABLED` | `true` | `false` runs Telegram only |
| `TELEGRAM_ENABLED` | `true` | `false` turns Telegram off without removing the token |
| `TELEGRAM_BOT_TOKEN` | empty | Telegram bot token; Telegram is off without it |
| `TELEGRAM_OWNER` | empty | Owner's numeric Telegram user ID |
| `TELEGRAM_CONTACT` | empty | Username shown to people who need access, e.g. `@yourname` |
| `TELEGRAM_ADMINS` | empty | Comma-separated global admins, numeric Telegram user IDs |
| `DISCORD_ENABLED` | `true` | `false` turns Discord off without removing the token |
| `DISCORD_BOT_TOKEN` | empty | Discord bot token; Discord is off without it |
| `DISCORD_OWNER` | empty | Owner's numeric Discord user ID |
| `DISCORD_CONTACT` | empty | Shown to people who need access |
| `DISCORD_ADMINS` | empty | Comma-separated global admins, numeric Discord user IDs |
| `PHONE_NUMBER` | required with WhatsApp | Bot's WhatsApp number, digits only, no + |
| `OWNER` | required | Bot owner's number for full control everywhere |
| `ADMINS` | empty | Comma-separated global admins (same format) |
| `PREFIX` | `/` | Command prefix |
| `LOG_LEVEL` | `info` | Log verbosity: `trace`, `debug`, `info`, `warn`, `error` |
| `WA_LOG_LEVEL` | `silent` | Baileys' internal logger (set to `debug` only when diagnosing connection issues) |
| `QUIET_SIGNAL_NOISE` | `true` | Suppress libsignal console noise after re-pairing (little to suppress on Baileys 7.2.x / libsignal 7, which no longer logs to the console) |
| `SESSION_ID` | empty | Base64 credentials string printed after first connect; set it to move a paired session to a new host (see Auth above) |
| `SESSION_DIR` | `session` | Directory holding the single-instance `.lock` file (back this up before reinstalling is no longer required — credentials live in `wcg.db`) |
| `STALL_TIMEOUT_MS` | `180000` (3 min) | Force a reconnect if a game is running and nothing has dispatched for this long. `0` disables the watchdog — see Reliability below |
| `SILENCE_TIMEOUT_MS` | `900000` (15 min) | Connected but zero notify traffic for this long, plus at least one Signal decrypt failure observed → treat as a deaf socket and attempt a non-destructive `uploadPreKeys()` repair. `0` disables it — see Reliability below |
| `BUFFER_FLUSH_TIMEOUT_MS` | `60000` (1 min) | Force-flush baileys' initial post-connect event buffer if it's still held and no traffic has arrived by this long after connect. `0` disables it — see Reliability below |
| `OUTBOX_PER_CHAT_GAP_MS` | `1500` | Minimum gap between sends to one chat, plus a random +/-500 ms jitter per send |
| `OUTBOX_GLOBAL_PER_SECOND` | `2` | Global cap on outbound messages per second across all chats |
| `MARK_ONLINE` | `false` | Announce this linked device as the active client on connect (`markOnlineOnConnect`). Left off by default — it makes the owner's phone lag by pulling presence/notification routing onto the bot's device |
| `TRACE_LOG` | `false` | Verbose per-message diagnostic logging (inbound message, command parse, dispatch, send) — floods the console, only for actively diagnosing a routing problem |
| `AUTO_RESTART_HOURS` | `0` | Periodically restart the whole process (clean reconnect) after this many hours. `0` disables it. Only enable on a host with a process supervisor (pm2/systemd) — on a bare panel host, exiting means the bot stays down until a human restarts it |
| `PURGE_SIGNAL_ON_BOOT` | `false` | One-time manual recovery: purge `session`/`sender-key` rows once on the next boot. **Destructive** — breaks group decryption until re-pair, see Reliability below. **Unset it after one restart** or it purges on every boot |
| `RESET_SESSION` | `false` | Force a genuine re-pair: wipes ALL `wa_keys` rows (including `creds`) before the next boot, so the bot generates fresh credentials and prints a new pairing code. **Destructive** — destroys this device's identity. **Unset it after one restart** or it re-pairs on every boot. See Reliability below for why clearing `SESSION_ID` alone does not do this |

## Game modes

| Mode | Rounds/shape | Scoring |
|------|--------------|---------|
| **Word Chain** | Players take turns submitting words starting with the previous word's last letter; required length rises and the clock shrinks as the game goes on. Last player standing wins. `/wrg` is the random-letter variant. | Elimination |
| **Trivia** | Multiple-choice questions drawn from `data/trivia.json`, mixed or single-category, no lobby (answering is joining). | Points per correct answer, weekly and all-time leaderboards |
| **TicTacToe** | Classic 3x3 rules: three in a row wins, marks stay put. A drawn board goes to a trivia sudden death: one mixed-bank question, only the two players can answer, the first correct answer wins, a wrong answer loses on the spot, and 20s of silence is a coin flip. Admin-run tournament: `/ttt` opens a 30s registration window (players type `join`, max 16), then a single-elimination bracket with random pairings and byes, one match at a time with a 10s pause between matches. 45s per move (a missed move forfeits); every match, including a drawn one, ends with a winner. `/ttt bot` plays a single easy-bot game (a draw is decided by the human alone: correct answer wins, wrong or no answer loses). | **Titles recorded, not points** (separate `tournament_wins` count, type `ttt`); bot games are not recorded |
| **Spelling Bee** | Admin-run knockout: `/spell` opens a 30s registration window (players type `join`, 2 to 16). Players take turns; each gets an audio clip with a word and its meaning, and has one try and 30s (from when the clip is sent) to type the spelling. A miss eliminates, unless everyone in the round misses. Rounds 1, 2 and 3+ use easy, medium and hard words; from round 2 each round has a 1-in-3 chance of being a 🔥 tough round (same for every player in it), drawing medium and hard words of 8+ letters that are not in `data/common.txt`; capitalised names are left out; known British and American spellings both count. Ten hard rounds with nobody going out ends the game with no champion. Clips are downloaded from [sabrina-aip/spellcheck](https://github.com/sabrina-aip/spellcheck) on first use and cached in `data/spelling-cache/` (about 200 MB at most); that repo has no licence, so this repo holds only the word list (`node data/build-spelling-words.mjs`). Phone autocorrect can help players. | **Titles recorded, not points** (`tournament_wins`, type `spelling`) |
| **Scramble** | 10 rounds, 15s clock per word, 10s gap between rounds. The bot scrambles a dictionary word (4–7 letters); players race to unscramble it. | Race — first correct answer per round wins the point |
| **Logo Quiz** | 10 rounds, 20s clock, 10s gap. The bot posts a brand-logo image from `data/logos/`; players race to name the brand. Answer matching strips spaces/punctuation to be forgiving. | Race — first correct answer per round wins the point |
| **Riddle Quest** | 5 riddles per game, 20s clock per riddle, 10s gap between riddles. Drawn from `data/riddles.json`; answers match against a curated alias list, not just the literal answer string. | 1 point per solve, weekly and all-time leaderboards |
| **Guess the Flag** | 5 rounds, 15s clock, 10s gap. The bot posts a country's flag emoji (derived from its ISO code, not hand-typed); players race to name the country. Answer matching accepts common aliases (e.g. "USA", "UK", "Holland") and ignores accents/punctuation. | Race — first correct answer per round wins the point |
| **Concentration** | Admin-run lobby (30s join window, 2+ players, or /concentration begin to start early). Bot names a category from data/categories.json; players go round-robin naming an unused valid item. A wrong answer, a repeat, or a 15s timeout eliminates that player; a fresh category follows every elimination. | Last player standing wins — 1st/2nd placement scoring, same as Guess the Flag/Riddle Quest |
| **Tournament** | Head-to-head single-elimination trivia bracket, byes for non-power-of-two entrant counts. `TOURNAMENT_CLOCK_SECONDS = 10` per question (tighter than group trivia's 30s clock, to discourage searching an answer up mid-match), `MATCH_START_DELAY_MS = 4000` pause before each match's first question, `REGISTRATION_MS = 20000` (20s) open registration window. An admin drives every round with `/tourney next`. | Race scoring within each match (first correct answer wins the question); a tied match goes to sudden death |
| **Wordle Tournament** | Head-to-head single-elimination bracket, same byes/registration shape as Tournament above, but each player gets their **own** secret word rather than sharing one — a shared word in a public group leaks every guess to the opponent for free (see the design spec). 6 guesses, 20s cooldown between a player's own guesses, 3-minute match clock. `/wordle start [easy\|medium\|hard]` picks the tier for the whole bracket: easy = 5-letter words, medium = 6, hard = 7 (mirrors Word Chain's easy/medium/hard naming). Guess by typing the word directly, no command prefix. An unresolved match (nobody solves, or the clock expires) goes to a single sudden-death round (4 guesses, 2-minute clock) decided by progress if still level, then a coin flip as the last resort. | First to solve wins the match outright; **titles recorded, not points** — same shape as Tournament's `tournament_wins`, kept as a separate count via a `type` column so the two boards never merge |

Starting any game (Word Chain, Trivia, Scramble, Logo Quiz, Riddle Quest, Guess the Flag, Concentration, Wordle Tournament, TicTacToe, Spelling Bee, or a Tournament) requires a bot admin, group admin, owner, or global admin — this is enforced the same way for every mode.

## Commands

Prefix all commands with `/` (or your custom `PREFIX`):

### Word Chain (start: admins only)

| Command | Does |
|---------|------|
| `/wcg start` | start a chain game |
| `/wcg easy\|medium\|hard` | start a chain game at that difficulty |
| `/wrg start` | start a random-letter game |
| `/wcg end` | stop the current game (starter or admin) |

### Trivia (start: admins only)

| Command | Does |
|---------|------|
| `/trivia` | start a mixed-category trivia game |
| `/trivia <category>` | start a trivia game in one category |
| `/trivia categories` | list playable categories |
| `/trivia end` | stop the current trivia game (starter or admin) |

### Scramble (start: admins only)

| Command | Does |
|---------|------|
| `/scramble start` | start a scramble game |
| `/scramble end` | stop the current scramble game |

### TicTacToe tournament (start: admins only)

| Command | Does |
|---------|------|
| `/ttt` | open registration (30s); players type `join`, then send `1`-`9` on their turn; on a draw the two players answer a trivia question (`A`-`D`) |
| `/ttt bot` | single game against the easy bot (not recorded) |
| `/ttt end` | stop the registration, bracket or bot game |
| `/ttt stats [all]` | TicTacToe titles board, weekly (or all-time) |

### Spelling Bee (start: admins only)

| Command | Does |
|---------|------|
| `/spell` | open registration (30s); players type `join`, then type the word they hear on their turn |
| `/spell end` | stop the current spelling bee |
| `/spell block <word>` | owner and global admins: never use this word again, in any group (bad clip); if it is the live word, that player gets a new one |
| `/spell unblock <word>` | owner and global admins: allow the word again |
| `/spell blocked` | owner and global admins: list blocked words |
| `/spell stats [all]` | Spelling Bee titles board, weekly (or all-time) |

### Logo Quiz (start: admins only)

| Command | Does |
|---------|------|
| `/logo start` | start a logo quiz |
| `/logo end` | stop the current logo quiz |

### Riddle Quest (start: admins only)

| Command | Does |
|---------|------|
| `/riddle` | start a 5-riddle game |
| `/riddle end` | stop the current riddle game (starter or admin) |

### Guess the Flag (start: admins only)

| Command | Does |
|---------|------|
| `/flag start` | start a 5-flag game |
| `/flag end` | stop the current flag game (starter or admin) |

### Concentration (start/begin/end: admins only)

| Command | Does |
|---------|------|
| `/concentration start` | open a 90s join lobby (3+ players) |
| `/concentration begin` | start early once at least 3 players have joined |
| `/concentration end` | stop the current concentration game (starter or admin) |

### Tournament (start/next/end: admins only)

| Command | Does |
|---------|------|
| `/tourney start [category]` | open registration for a head-to-head bracket (admin) |
| `/tourney next` | advance to/through the next round (admin) |
| `/tourney end` | end the tournament (admin) |
| `/tourney status` | show the current bracket state (anyone) |
| `/tourney stats` | tournament win leaderboard (anyone) |

### Wordle Tournament (start/next/end: admins only)

| Command | Does |
|---------|------|
| `/wordle start [easy\|medium\|hard]` | open registration for a head-to-head bracket; tier defaults to easy (admin) |
| `/wordle next` | advance to/through the next round (admin) |
| `/wordle end` | end the tournament (admin) |
| `/wordle status` | show the current bracket state (anyone) |
| `/wordle stats` | Wordle title leaderboard — separate from `/tourney stats` (anyone) |

### Scores (anyone)

| Command | Does |
|---------|------|
| `/stats [all]` | word chain weekly (or all-time) leaderboard |
| `/trivia stats [all]` | trivia weekly (or all-time) leaderboard |
| `/scramble stats [all]` | scramble weekly (or all-time) leaderboard |
| `/ttt stats [all]` | TicTacToe titles, weekly (or all-time) (bot games are not counted) |
| `/spell stats [all]` | Spelling Bee titles, weekly (or all-time) |
| `/logo stats [all]` | logo quiz weekly (or all-time) leaderboard |
| `/riddle stats [all]` | riddle quest weekly (or all-time) leaderboard |
| `/flag stats [all]` | guess the flag weekly (or all-time) leaderboard |
| `/concentration stats [all]` | concentration weekly (or all-time) leaderboard |

### Admin

| Command | Does |
|---------|------|
| `/pending` | most-rejected words in this group |
| `/admin` | list who can run admin commands here and why |

### Owner (owner and global admins only)

The dictionary is shared by every group, so editing it is owner-only.

| Command | Does |
|---------|------|
| `/addword <word>` | approve a rejected word into the dictionary, live |
| `/addword all` | approve this group's top 10 rejected words at once |
| `/delword <word>` | remove a word |
| `/promote @user` | grant bot-admin rights in this group (persists) |
| `/demote @user` | revoke them |
| `/ban @user` | ban a user from trivia in this group |
| `/unban @user` | lift a trivia ban |
| `/bans` | list who's trivia-banned here |
| `/vacuum` | **OWNER only** (not global admins): compact the database, show size before/after and largest tables. Refused while any game is running |

### Everyone

| Command | Does |
|---------|------|
| `/help` | show all commands (admin/owner sections only shown to those who can use them) |
| `join` | join the lobby (bare word, no prefix) |
| `<word>` | submit a word during Word Chain play (bare word, no prefix) |
| `A`–`D` | answer a trivia question (bare letter, no prefix) |

Admin layers (checked in order):
1. **OWNER** — full control everywhere
2. **ADMINS** (global) — same power as owner
3. **WhatsApp group admins** — control the bot in their group only
4. **Promoted bot admins** — per-group, granted with `/promote`, stored in the database, survive restarts

Only the OWNER and global ADMINS can run `/promote`, `/demote`, `/ban`, `/unban` — WhatsApp group admins cannot.

## Trivia categories

Questions live in `data/trivia.json`, committed, no network at runtime. Current bank: **30 categories, 30,471 questions total, 1,708 of them flagged `hard`** (counts via `node data/check_sizes.mjs`):

| Category | Questions | Category | Questions |
|----------|-----------|----------|-----------|
| football | 4,344 | nigerian-entertainment | 880 |
| fpl | 2,694 | nigerian-history | 865 |
| got | 1,222 | anime | 838 |
| music | 1,103 | pidgin-english | 832 |
| science | 1,091 | videogames | 821 |
| history | 1,091 | tech-gadgets | 816 |
| geography | 1,031 | vehicles | 810 |
| naruto | 1,020 | tv-shows | 804 |
| bible | 1,012 | movies | 765 |
| tech | 967 | cartoons | 707 |
| sports | 909 | food | 670 |
| nigerian-music | 894 | nigerian-food | 544 |
| mythology | 892 | animals | 533 |
| general | 890 | art | 299 |
| health | 883 | web3 | 244 |

`football` and `fpl` cover 2024–2026, including the 2026 World Cup and 2025/26 season — see `data/football/` for the generation pipeline.

**Hard tier.** Questions with `hard: true` get 40% of every game (`HARD_SHARE` in `engine/bank.js`), in single-category games, mixed games and tournaments. They are hand-written: football's in `data/football/hard-pack*.mjs`, every other category's in `data/hard/<category>.mjs` (50+ each). To add a pack, write the file, run `node data/hard/check.mjs <category>` until it passes, then `node data/add-hard-packs.mjs`. The checker rejects:

- questions already in the bank;
- questions that contain a word from their own answer;
- answers that are the only list among the options;
- answers much longer than the other options.

Twelve categories have no pack yet (see `docs/audit-2026-10-16.md`).

**Draws.** Picks are spread across question templates so one template can't fill a game. Mixed games take every category once before repeating any, and limit anime, naruto and cartoons to one question while other categories are available.

Regenerate the full bank with `npm run build`. It runs in this order:

1. The base builders: `build-pidgin` → `build-bible` → `build-mega` → `build-mega-2` → `build-mega-3` → `build-got` → `build-anime` → `build-naruto` → `build-final`.
2. The fix-up scripts, which can be run again safely: `fix-trivia-giveaways` → `fix-football-giveaways` → `fix-football-season-labels` → `fix-football-easy-decoys` → `add-football-variety` → `fix-fixed-decoys` → `fix-decoy-types` → `fix-template-repeats` → `fix-shape-giveaways` → `add-hard-packs`.

Together these remove answers that give themselves away, wrong options that are the wrong type, and the same fact asked several ways. A targeted rebuild also exists for refreshing football/FPL without re-running the whole pipeline; it runs the same fix-up scripts:

    npm run build:football   # rewrites categories.football and categories.fpl only

Questions are CC BY-SA 4.0 — see `LICENSES.md` for attribution.

Guess the Flag's `data/flags.json` (180 countries) and Wordle Tournament's `data/wordle-words.json` (3,577 words across easy/medium/hard) are separate, smaller banks, each with its own build script — `node data/build-flags.mjs` and `node data/build-wordle-words.mjs`. The Wordle word lists are hand-curated from `data/common.txt` to strip proper nouns unfit as a secret answer (first names, brands, place names) before `build-wordle-words.mjs` tags them into tiers by length — see `data/backfill/wordle-answers.json` / `wordle-6.json` / `wordle-7.json` for the curated source and `docs/superpowers/specs/2026-08-26-wordle-tourney-and-emoji-design.md` for why.

Concentration's `data/categories.json` (category name + item list + optional aliases per category) is hand-authored directly, with no build step.

## Reliability / connection handling

Long-running self-hosted WhatsApp bots occasionally hit a connection that looks alive but has silently stopped delivering messages, or a full event-loop freeze. `transport/wa.js` and the diagnostics below exist to detect and recover from both without operator intervention — but if you're debugging a freeze, here's what to grep your console log for.

**Stall watchdog** (`STALL_TIMEOUT_MS`, default 3 minutes): baileys' own keepalive only proves the websocket is alive, not that inbound messages are still being delivered over it. Every 30 seconds the bot checks whether a message has actually dispatched recently. It force-reconnects when either:
- a game is running (traffic is expected) and nothing has dispatched within the timeout, or
- messages are visibly arriving but nothing is being dispatched (catches an idle-bot hang with no game running, without ever tripping against a genuinely quiet group).

Watch for `Stall watchdog: no message dispatched in ...` in the log. Set `STALL_TIMEOUT_MS=0` to disable it.

**Grace-timer hard fallback** (`GRACE_TIMEOUT_MS = 10_000`, not configurable): when the watchdog calls `sock.end()`, it expects baileys to emit a `close` event that drives the reconnect. That event is not guaranteed to fire on a zombied/already-half-closed websocket. If no new connect cycle has started within 10 seconds, the bot forcefully terminates the raw websocket itself and reconnects directly rather than waiting on an event that may never come. Watch for `Stall watchdog: no close event within grace window — forcing hard socket teardown and reconnect`.

**Status-broadcast decrypt storm (root cause of a multi-hour "connected but not responding" outage, fixed 2026-08-18).** The bot used to attempt Signal decryption on every `status@broadcast` and `@newsletter` message it saw — traffic it holds no sender-key for and has no use for. Every failed decrypt fired a retry request to WhatsApp; in production this reached 1,622 failures in 5 minutes against ~137 real messages, and WhatsApp eventually stopped delivering to the device entirely. `transport/wa.js`'s `shouldIgnoreJid()` now short-circuits both before decryption is ever attempted (wired into baileys' `shouldIgnoreJid` socket option) — it returns `true` only for `@broadcast`/`@newsletter` JIDs; groups, DMs, and LID senders are untouched. Watch `decryptFails` on the `inbound 5m:` line (below) — it should stay near zero. If it climbs into the hundreds/thousands again, something new is triggering mass decrypt failures.

**Stuck initial event buffer.** On every connect, baileys withholds *all* app-visible events — including `messages.upsert` — until WhatsApp sends its "offline queue drained" node. If that node is slow or never arrives (which is what the status-broadcast storm above caused), the bot sits fully connected, decrypting and acking normally, while the app receives nothing — with no error logged anywhere. `BUFFER_FLUSH_TIMEOUT_MS` (default 1 minute) guards this: if the buffer is still held and no traffic has arrived by the time it fires, the bot force-flushes it itself. Watch for `Buffer-flush watchdog: initial event buffer still held and no traffic delivered ...s after connect — forcing flush`. Seeing this line means the guard caught a real stuck buffer — worth a closer look at what's generating decrypt failures around that time.

**Deaf-socket detector** (`SILENCE_TIMEOUT_MS`, default 15 minutes): connected, zero notify traffic for the timeout, *and* at least one genuine Signal decrypt failure observed (as opposed to the buffer case above, which has none) → the bot's pre-key pool is the suspected cause. **Currently inert on Baileys 7.2.x:** libsignal 7 no longer writes to the console, so the decrypt-failure counter that gates this stays at 0 and the repair never trips (see `docs/roadmap-sending-and-multiplatform.md` section 4). It calls baileys' own `uploadPreKeys()` — non-destructive, generates and uploads a fresh pre-key batch, deletes nothing. If traffic still hasn't resumed on a second trip, it escalates to a reconnect. Watch for `Deaf-socket watchdog: ... uploading a fresh pre-key batch`.

**Diagnostic logging** (always on, no config): these lines exist purely to help track down event-loop-blocking freezes and connection problems, and are safe to ignore in normal operation.
- `EVENT LOOP LAG: <ms>` (from `lag-monitor.js`) — a scheduled timer fired late by more than 500ms, proving something blocked the event loop synchronously for that long.
- `SLOW: db.<label> took <ms>ms` (from `store/db.js`) and `SLOW: auth.readKey/writeKey(<category>) took <ms>ms` (from `store/auth.js`) — a single SQLite call took over 100ms. `node:sqlite` is fully synchronous, so a slow call here blocks the whole process for its duration; these calls run on every game action and every inbound/outbound message respectively.
- `inbound 5m: total=... byType=... noPayload=... echo=... dispatched=... connected=... upSec=... decryptFails=...` (every 5 minutes, only while traffic is arriving) — a summary of inbound WhatsApp traffic. A run of `noPayload` is the signature of a Signal ratchet problem; `byType` separates live traffic (`notify`) from backfill (`append`); `decryptFails` is the running count of genuine Signal decrypt failures (see the status-broadcast note above) and should stay near zero.
- `SILENT 5m: no inbound messages while connected (upSec=... decryptFails=...)` — printed instead of the line above when the bot is connected but nothing arrived for 5 minutes straight. A quiet console used to look identical to a healthy one; this makes the difference visible.

`TRACE_LOG=true` turns on a much more verbose per-message trace (`TRACE: msg ...`, `TRACE: cmd=...`, `TRACE: dispatching ...`, `TRACE: sent ...`) covering the full inbound-to-outbound path. Off by default — floods the log — but it's the fastest way to see exactly where a specific message got stuck (never arrived, arrived but didn't parse as a command, or parsed but never dispatched).

`AUTO_RESTART_HOURS` (default `0`, disabled) periodically restarts the whole process on a clean shutdown/reconnect cycle to keep the connection fresh, independent of the watchdog. Leave it `0` unless the host runs the bot under a process supervisor (pm2/systemd) that restarts on exit — on a bare panel host, `shutdown()` ends in `process.exit()` and nothing brings the process back up.

**Blank env vars on a hosting panel are safe.** Panels have no way to "unset" a variable — you blank the field, which the process sees as an empty string, not as absent. Every numeric/string config value in `config.js` treats a blank or whitespace-only value as if the variable were never set at all and falls back to its default. (This wasn't always true: a blank `WA_LOG_LEVEL` used to crash the process at boot, and a blank `STALL_TIMEOUT_MS`/`SILENCE_TIMEOUT_MS` used to silently evaluate to `0` and disable the watchdog with no warning — both fixed 2026-08-18.)

**Deaf bot with a healthy-looking console.** Symptom: the bot connects fine, logs "Connected to WhatsApp", the socket never drops — but it never responds to anything. This means the WhatsApp connection is fine but the Signal ratchet desynced, so inbound messages fail to decrypt and are silently dropped.

There are two kinds of ratchet row, and they behave very differently when purged:
- **`session` rows** (pairwise 1:1 chats) are **self-healing**: baileys' own retry receipts re-derive them automatically.
- **`sender-key` rows** (group chats) are **not self-healing**: a participant's client only redistributes its sender key when it believes the recipient device changed. Deleting the row locally does not change this device's identity, so peers keep encrypting with a key the bot no longer holds — every group stays permanently undecryptable until the device is **re-paired** (a new device identity forces redistribution).

**Purging is manual-recovery only — nothing purges automatically.** `500 badSession` disconnects are routine WhatsApp connection rotation on real deployments (observed roughly every ~50 minutes) and the bot recovers fully on the normal reconnect with no purge needed. An earlier version of this bot purged `session` rows automatically on `badSession` and from the stall watchdog; in production this deleted working session keys on a timer and silently deafened the bot (every inbound message failed to decrypt). The stall watchdog now only logs, resets its dispatch clock, and force-reconnects — it never purges.

Both `purgePairwiseSessions()` and the full `purgeAllSignalSessions()` (which also drops `sender-key` rows and breaks group decryption until re-pair) remain available for **manual, operator-initiated** recovery only:
- **No shell access** (e.g. bot-hosting.net/pterodactyl): set `PURGE_SIGNAL_ON_BOOT=true` in the panel's env vars and press Restart. The bot warns in the log, then purges once on the next `connect()` — unset the variable afterward so it doesn't purge on every future boot.
- **Shell access**: stop the bot and run `node scripts/purge-sessions.mjs` (pairwise-only by default, respects `DB_PATH`). Pass `--all` for the destructive full purge — it prints the same warning first.

**Forcing a genuine re-pair on a no-shell host.** Clearing `SESSION_ID` in the panel is *not* enough to force a re-pair: `useSqliteAuthState()` checks `wcg.db` for existing `creds` first, and if it finds any (from a previous pairing), it reuses that identity regardless of what `SESSION_ID` says — an empty `SESSION_ID` just means "don't override the DB." The bot silently comes back up on the same dead device identity, prints no pairing code, and stays broken. Use `RESET_SESSION=true` instead: it wipes `creds` out of the DB itself, before the auth state is even constructed, so the next boot has nothing to reuse and generates a fresh identity. Set it in the panel's env vars, press Restart, watch the log for the pairing code, then unset it.

**Running under pm2.** `ecosystem.config.cjs` runs the bot under pm2 (one fork instance — never more than one per WhatsApp session — with exponential-backoff restarts and a 10s `kill_timeout` for the SIGINT/SIGTERM shutdown handler). With shell access: `npx pm2-runtime start ecosystem.config.cjs`. On a panel whose start command is fixed to `node ${STARTUP_FILE}`, leave the start command alone and set the Entry File (`STARTUP_FILE`) to `start-pm2.js`. The single-instance lock (`transport/lock.js`) ignores a stale lock whose pid was recycled by an unrelated process (or by the bot itself after a container restart), so a force-killed bot no longer blocks every pm2 restart.

**Baileys version.** Runs on Baileys **7.2.2** (upgraded from 7.0.0-rc14 on 2026-12-14; rc14 had open bugs where a connected socket sent but never received). Since 7.0.2 retry receipts are answered only with messages the bot itself sent, and stream errors follow WhatsApp Web: a non-"replaced" conflict or code 516 is `401 loggedOut`, a code-less stream error is `408`. If you still see `inbound 5m` with only `append` echoes and no `notify`, set `WA_LOG_LEVEL=error` to surface decrypt failures and re-pair once.

**Baileys v7 / LID senders.** The bot runs on Baileys 7, which keeps a LID↔phone mapping store and drops `key.participantPn`. The sender's phone-form JID now comes from `key.participantAlt` (groups) / `key.remoteJidAlt` (DMs), falling back to the mapping store (`phoneFormOf` in `transport/wa.js`). After upgrading from 6.x, re-pair once: remove the old device under WhatsApp → Linked devices, clear `SESSION_ID`, start once with `RESET_SESSION=true`, enter the pairing code, then set `RESET_SESSION=false` straight away (with `SESSION_ID` empty the bot logs the new one after pairing; paste it back into the panel). Healthy `inbound 5m:` lines afterwards show `dispatched` rising and `noPayload`/`decryptFails` near zero.

## Tests

```
npm test
```

Assert-based/`node:test` checks (mostly the former, a couple of files use node's built-in test runner directly), no external framework, no WhatsApp connection needed. Runs the following files in order (the authoritative list is `scripts.test` in `package.json`):

- `lag-monitor.test.js` — event loop lag detection math
- `transport/test.js` — command parsing, admin layers, message filtering
- `transport/render.test.js` — event-to-text rendering
- `transport/router.test.js` — command routing and game lifecycle
- `engine/test.js` — validation and rejection logic
- `engine/game.test.js` — word chain game state machine
- `engine/riddle.test.js` — riddle quest state machine (timer, intermission)
- `engine/flag.test.js` — guess-the-flag state machine, alias/accent-insensitive matching, real `data/flags.json` integrity
- `engine/concentration.test.js` — concentration state machine: registration, category rotation, elimination on wrong/duplicate/timeout, standings
- `engine/wordle.test.js` — Wordle match engine: duplicate-letter colour scoring, per-player boards, cooldown, invalid-guess handling, timeout
- `engine/wordleTournament.test.js` — Wordle Tournament bracket: byes, sudden death, tier restriction, coin-flip fallback, word-bank selection
- `transport/outbox.test.js` — send queue and rate limiting
- `transport/lock.test.js` — single-instance guard
- `transport/quiet.test.js` — signal-noise suppression, genuine-decrypt-failure counting
- `transport/wa.test.js` — watchdog decision logic, grace fallback, buffer-flush guard, sender/echo resolution, `shouldIgnoreJid`
- `store/db.test.js` — sqlite schema and queries
- `store/auth.test.js` — sqlite-backed auth state, pairwise/sender-key purge helpers
- `data/build-trivia.test.js` — trivia data normalization and build
- `engine/bank.test.js` — trivia question bank selection, mixed-mode animation cap
- `engine/trivia.test.js` — trivia game state machine
- `engine/tournament.test.js` — tournament bracket state machine, asked-question exclusion
- `data/football/templates.test.js` — football question template generation
- `data/football/fpl.test.js` — Fantasy Premier League data parsing and question generation
- `data/build-football.test.js` — football category rebuild pipeline

## Dictionary

~704k words live, committed under `data/`, built from public-domain sources. No network at runtime. Regenerate with `node data/build.mjs`.

Players grow the dictionary at runtime:
- `data/extra.txt` — manual additions, one per line
- `/addword <w>` — approve a rejected word, stored in sqlite, loaded at boot
- `/pending` — admin-only view of most-rejected words, with `/addword all` for bulk approval

`/delword <w>` removes words added via `/addword` (persisted in `custom_words` table). For base words from `data/words.txt`, the removal only lasts until restart — to remove them permanently, edit `data/extra.txt` or rebuild with `node data/build.mjs`. This is a real gotcha: admins should know that `/delword` on a base word will not stick.

## Database

Everything except the dictionary and trivia bank lives in one SQLite file, `wcg.db` (WAL mode). Tables:

- `games`, `results` — every completed game and its per-player placements, source of the leaderboards
- `rejections` — rejected word chain submissions, feeds `/pending`
- `custom_words` — words approved live via `/addword`
- `settings` — per-group key/value settings
- `bot_admins` — promoted bot admins, per group, survives restarts
- `asked_questions` — tracks which trivia question ids a group has already seen, so a category recycles only once exhausted (also feeds tournament match questions, so a tournament never repeats a group's recent trivia)
- `asked_riddles` — tracks which riddle ids a group has already seen, per-group dedup for `/riddle`
- `asked_flags` — tracks which country codes a group has already seen, per-group dedup for `/flag`
- `asked_category_ids` — tracks which categories a group has already seen, per-group dedup for `/concentration`
- `asked_wordle` — tracks which Wordle answer words a group has already seen, per-group dedup for `/wordle`, separate from the in-bracket exclusion a single tournament tracks in memory
- `trivia_bans` — per-group ban list (the name predates it covering every mode — a `/ban` now blocks starting or playing anything, not just trivia)
- `tournament_wins` — tournament title history, feeds both `/tourney stats` and `/wordle stats`; a `type` column (`'trivia'` or `'wordle'`, default `'trivia'` for pre-migration rows) keeps the two boards from merging into one count
- `tournaments` — persisted bracket state for either tournament type, so an in-progress bracket survives a restart (a live match mid-question/mid-guess cannot be resumed and collapses to `awaiting` at the same fixture; the admin's next `next` restarts that match fresh)
- `game_activity` — last-activity timestamp per group
- `wa_keys` — WhatsApp/Signal auth credentials and ratchet keys (see Auth above)

## Security

**Both `wcg.db` and `SESSION_ID` are the bot's full WhatsApp account credentials.** Neither is a scoped token — anyone who has either one controls the account. Treat them identically:

- Never commit `wcg.db` or a `.env` with `SESSION_ID` set to git (both are in `.gitignore`)
- Never share either one, never paste them anywhere (including into a chat, an issue, or a support ticket)
- Back up `wcg.db` (or note down `SESSION_ID`) before any host reinstall — it is the only recovery path short of re-pairing from scratch
- Never run two instances against the same install at once; `session/.lock` prevents this to guard against Signal ratchet corruption

The bot handles graceful shutdown via `SIGINT`/`SIGTERM` (with a short delay to let baileys flush pending keys to `wcg.db`) to ensure credentials are saved before exit. Avoid `kill -9` and avoid just closing the terminal window.

If credentials are lost or corrupted, delete `wcg.db` (or clear `SESSION_ID`) and re-pair from scratch (same 8-digit code flow as first run).
