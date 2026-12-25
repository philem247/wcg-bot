import { resolve } from 'node:path';
import pino from 'pino';
import pinoPretty from 'pino-pretty';
import { connect, send, getGroupAdmins, resolvePn, isConnected, setTrafficProbe, setJoinHandler, shutdown as waShutdown } from './transport/wa.js';
import { createRouter, sendEvents } from './transport/router.js';
import { createOutbox } from './transport/outbox.js';
import { createTelegram } from './transport/telegram.js';
import { JOIN_WELCOME } from './transport/render.js';
import { acquireLock, releaseLock } from './transport/lock.js';
import { installQuietSignalNoise } from './transport/quiet.js';
import { openDb } from './store/db.js';
import { startLagMonitor } from './lag-monitor.js';
import { loadDictionary } from './engine/dictionary.js';
import { loadBank } from './engine/bank.js';
import { createScheduler } from './engine/tick.js';
import { PHONE_NUMBER, OWNER, LOG_LEVEL, SESSION_DIR, QUIET_SIGNAL_NOISE, AUTO_RESTART_HOURS, TRACE_LOG, OUTBOX_PER_CHAT_GAP_MS, OUTBOX_GLOBAL_PER_SECOND, WHATSAPP_ENABLED, TELEGRAM_BOT_TOKEN, DISCORD_BOT_TOKEN } from './config.js';

const bootStart = Date.now();

const logger = pino(
  { level: LOG_LEVEL },
  pinoPretty({ colorize: true, translateTime: true, ignore: 'pid,hostname' })
);

// Before anything touches the socket: libsignal's decrypt-noise console spam can
// start as soon as messages.upsert fires. See transport/quiet.js.
installQuietSignalNoise(logger, { enabled: QUIET_SIGNAL_NOISE });

// Diagnostics only (see HANDOVER.md phase 7): proves whether the event loop
// itself stalls (blocked by a long sync call) during a silent freeze.
startLagMonitor(logger);

logger.info(WHATSAPP_ENABLED ? `Starting WCG bot. Phone: ${PHONE_NUMBER}, Owner: ${OWNER}` : 'Starting WCG bot. WhatsApp is disabled.');

// Must happen before anything touches the network or session/: two live
// instances advancing the same Signal ratchets corrupt each other's session.
try {
  acquireLock(SESSION_DIR, logger);
} catch (e) {
  logger.error(e.message);
  process.exit(1);
}
process.on('exit', releaseLock); // belt-and-braces; exit handlers are sync-only

const db = openDb();

const dictStart = Date.now();
const dict = loadDictionary();
logger.info(`Dictionary loaded: ${dict.size} words in ${Date.now() - dictStart}ms`);

let customWordCount = 0;
for (const w of db.customWords()) {
  dict.add(w);
  customWordCount++;
}
logger.info(`Merged ${customWordCount} approved custom word(s) from the store (db: ${resolve(process.env.DB_PATH ?? 'wcg.db')})`)

let bank = null;
try {
  bank = loadBank();
  const counts = bank.categories().map((c) => `${c} ${bank.size(c)}`).join(', ');
  logger.info(`Trivia bank loaded: ${counts || 'empty'}`);
} catch (e) {
  logger.warn(`Trivia bank unavailable (${e.message}); /trivia will be disabled`);
}

// Crash handlers — log and attempt graceful shutdown instead of silently dying.
// Without these, an unhandled rejection in baileys or a stray TypeError in the
// message handler kills the event loop with no visible output.
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled promise rejection');
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception — shutting down');
  shutdown('uncaughtException');
});

const games = new Map(); // jid -> game
// Traffic is expected while a game is actively playing, or a lobby already
// has a player in it (state==='playing' covers trivia too — it has no lobby).
// The watchdog is WhatsApp's: Telegram and Discord games say nothing about its socket.
setTrafficProbe(() => [...games].some(([jid, g]) => !/^(tg|dc):/.test(jid) && (g.state === 'playing' || (g.state === 'lobby' && g.playerCount >= 1))));

// send() is direct network I/O; the outbox paces/queues everything in front of it
// so no single game's sends can blow past WhatsApp's rate limit or starve another
// chat. See transport/outbox.js.
const outbox = createOutbox({ sendFn: send, logger, isReady: isConnected, perChatGapMs: OUTBOX_PER_CHAT_GAP_MS, globalPerSecond: OUTBOX_GLOBAL_PER_SECOND });
if (WHATSAPP_ENABLED) outbox.start();
setJoinHandler((jid) => outbox.enqueue(jid, { text: JOIN_WELCOME, mentions: [], kind: 'misc' }));

const router = createRouter({ dict, games, enqueue: outbox.enqueue, logger, getGroupAdmins, db, bank, resolvePn });

const telegram = TELEGRAM_BOT_TOKEN
  ? createTelegram({
      token: TELEGRAM_BOT_TOKEN, db, games, logger,
      makeRouter: ({ platform, enqueue }) => createRouter({ dict, games, enqueue, logger, db, bank, platform }),
    })
  : null;

// Loaded only when used (discord.js costs memory), and a failure there must not
// take the other platforms down.
let discord = null;
if (DISCORD_BOT_TOKEN) {
  try {
    const { createDiscord } = await import('./transport/discord.js');
    discord = createDiscord({
      token: DISCORD_BOT_TOKEN, db, games, logger,
      makeRouter: ({ platform, enqueue }) => createRouter({ dict, games, enqueue, logger, db, bank, platform }),
    });
  } catch (e) {
    logger.error(`Discord failed to start: ${String(e?.message).replaceAll(DISCORD_BOT_TOKEN, '***')}`);
  }
}
const enqueue = (jid, payload) => {
  const transport = jid.startsWith('tg:') ? telegram : jid.startsWith('dc:') ? discord : outbox;
  transport?.enqueue(jid, payload);
};

// pump() (engine/tick.js) walks all games synchronously and does not await onEvents.
// That's fine now: sendEvents just enqueues (synchronous), so it can never block
// another game's clock regardless.
function onEvents(jid, events) {
  try {
    sendEvents(enqueue, jid, events, undefined, Date.now(), db);
  } catch (e) {
    logger.error({ err: e }, `Failed sending events for ${jid}`);
  }
}

const scheduler = createScheduler({
  games,
  onEvents,
  onError: (jid, e) => logger.error({ err: e }, `Game tick failed for ${jid}; game dropped`),
});
scheduler.start();

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return; // second Ctrl+C: ignore, first pass is already exiting
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down...`);

  const exitCode = signal === 'AUTO-RESTART' ? 1 : 0;
  const forceExit = setTimeout(() => process.exit(exitCode), 3000);
  forceExit.unref?.();

  try {
    scheduler.stop();
    outbox.stop();
    telegram?.stop();
    discord?.stop();
    waShutdown(); // gracefully close the websocket
  } catch (e) {
    logger.error({ err: e }, 'Error during shutdown');
  }

  // Baileys batches and writes session keys asynchronously. Since we
  // intercept SIGTERM/SIGINT, if we exit() immediately we will kill the
  // event loop before the final keys are flushed to SQLite, permanently
  // corrupting the Signal ratchet session. This 1.5s delay gives Baileys
  // enough time to safely flush all pending keys to the database.
  await new Promise((resolve) => setTimeout(resolve, 1500));

  db.close();
  releaseLock();
  clearTimeout(forceExit);
  process.exit(exitCode);
}

// Registered before connect() so Ctrl+C during pairing/connect is graceful too.
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

async function handleMessage(msg) {
  const { text, sender, senderPn, isGroup, jid, raw } = msg;
  logger.debug(`${isGroup ? `[Group ${jid}]` : '[DM]'} ${sender}: ${text}`);
  if (TRACE_LOG) logger.info(`TRACE: msg jid=${jid} sender=${sender} pn=${senderPn} group=${isGroup} text=${String(text ?? '').slice(0, 40)}`);
  try {
    await router.handleMessage({ jid, sender, senderPn, text, isGroup, raw }, Date.now());
  } catch (e) {
    if (TRACE_LOG) logger.info(`TRACE: router threw: ${e?.message}`);
    throw e;
  }
}

// Welcome message — sent to the OWNER once, on the first successful connect only.
// Not re-sent on reconnects: the generic reconnect branch in transport/wa.js retries
// every 3s, so a flapping connection would DM the owner in a loop. Reconnects are
// already recorded in the log; the DM added nothing.
let freshPair = false;
const WELCOME_DELAY_MS = 10_000;
let welcomeSent = false;
function onConnected() {
  if (!OWNER || welcomeSent) return;
  welcomeSent = true;

  // A device that just paired must not send anything yet: WhatsApp kills it with
  // 401 loggedOut, and the message arrives undecryptable ("waiting for this
  // message"). Skip the boot DM entirely on the run that paired — the operator is
  // watching the console at that point anyway.
  if (freshPair) {
    logger.info('Freshly paired — skipping the boot DM this run. Send /help in a chat to verify the bot.');
    return;
  }

  const bootSec = ((Date.now() - bootStart) / 1000).toFixed(1);
  const dictSize = dict.size.toLocaleString();
  const questionCount = bank
    ? bank.categories().reduce((n, c) => n + bank.size(c), 0)
    : 0;
  const triviaLine = bank
    ? `🧠 *${questionCount.toLocaleString()}* trivia questions · *${bank.categories().length}* categories`
    : `🧠 Trivia unavailable — no question bank`;

  const msg = [
    `🎮 *W·C·G  B·O·T* 🎮`,
    `━━━━━━━━━━━━━━━━━━━`,
    ``,
    `⚡ *Online* and locked in.`,
    ``,
    `📚 *${dictSize}* words loaded`,
    triviaLine,
    `🕐 Booted in *${bootSec}s*`,
    ``,
    `_"First they ignore your vocabulary._`,
    `_Then they time out."_`,
    ``,
    `▸ */help* — all commands`,
    `▸ */wcg start* — word chain`,
    `▸ */trivia* — quiz race`,
    `▸ */scramble start* — anagram race`,
    `▸ */ttt* — TicTacToe tournament`,
    `▸ */spell* — spelling bee`,
    `▸ */logo start* — logo quiz`,
    `▸ */flag start* — guess the flag`,
    `▸ */concentration start* — category elimination`,
    `▸ */riddle* — riddle quest`,
    `▸ */careerpath* — guess the footballer`,
    `▸ */wordle* — wordle tournament`,
    `▸ */tourney start* — tournament`,
    ``,
    `🔗 Chain. Survive. Win.`,
  ].join('\n');

  // Even on an established device, sending the instant the socket opens races
  // session setup. A short settle beats a message the phone cannot decrypt.
  const t = setTimeout(() => {
    if (!isConnected()) return; // dropped while we waited — not worth chasing
    send(`${OWNER}@s.whatsapp.net`, { text: msg, mentions: [] }).catch(() => {}); // send() already logged it
  }, WELCOME_DELAY_MS);
  t.unref?.();
}

if (WHATSAPP_ENABLED) try {
  const { pairingCodeRequested } = await connect(handleMessage, logger, onConnected, db.sqlite);
  // Safe ordering: on a fresh pair connect() resolves right after it prints the
  // pairing code, long before the user finishes pairing and 'open' fires.
  freshPair = pairingCodeRequested;
  logger.info('WhatsApp socket connected');
  if (pairingCodeRequested) {
    logger.info('A pairing code was logged above - enter it in WhatsApp > Linked Devices > Link with phone number.');
  }
} catch (e) {
  logger.fatal(`Failed to connect: ${e.message}`);
  process.exit(1);
}

if (AUTO_RESTART_HOURS > 0) {
  logger.info(`Auto-restart scheduled in ${AUTO_RESTART_HOURS} hours`);
  setTimeout(() => {
    logger.warn(`Auto-restart triggered after ${AUTO_RESTART_HOURS} hours to keep connection fresh`);
    shutdown('AUTO-RESTART');
  }, AUTO_RESTART_HOURS * 60 * 60 * 1000).unref();
}
