// Paces outbound sends. WhatsApp bans on send RATE, not CPU — this is the real
// ceiling on how many groups the bot can serve (see PLAN.md phase 4). Every
// event used to go out with an immediate `await send(...)`; this replaces that
// with a per-chat FIFO queue drained under a global rate limit.

import { TRACE_LOG } from '../config.js'

// ponytail: fixed cap, not a constructor param — a chat this far behind has
// already lost the plot, no need to make the number tunable.
const QUEUE_CAP = 50

// ponytail: fixed threshold, not a constructor param — same reasoning as QUEUE_CAP.
const COSMETIC_QUEUE_THRESHOLD = 5

// ponytail: fixed cap on a merged burst, same reasoning as QUEUE_CAP.
const MERGE_MAX_CHARS = 1500

// Plain text only: merging anything else would change what the message means.
const mergeable = (m) => typeof m.text === 'string' && !m.imagePath && !m.audioPath && !m.react && !m.quoted && m.kind !== 'turn'

export function createOutbox({ sendFn, logger, isReady = () => true, perChatGapMs = 1500, jitterMs = 500, globalPerSecond = 2, maxConcurrent = 2, random = Math.random }) {
  // ponytail: queues/lastSentAt entries are never removed for a jid that goes
  // idle (same unbounded-but-bounded-by-distinct-jids pattern as router.js's
  // `starters` map) — fine at group-chat scale, revisit if jid churn is high.
  const queues = new Map() // jid -> [{ text, mentions, quoted, react, kind, notBefore, attempts }]
  const lastSentAt = new Map() // jid -> ms timestamp of last dispatch
  const gapAfter = new Map() // jid -> jittered gap chosen at last dispatch
  let lastServed // jid dispatched last, for fair rotation in pickNext
  const inFlightChats = new Set()
  let inFlightCount = 0
  let tokens = globalPerSecond
  let lastRefill = null // null = unset; first pump(now) seeds it without granting a backlog burst
  let droppedCosmetic = 0 // count of 'cosmetic' entries shed at enqueue time, see enqueue()
  let lastNotReadyLog = null // TRACE rate-limit: at most one "pump not-ready" line per 10s

  // onSent/onFail report the real outcome: queued is not sent (pacing, retries).
  function enqueue(jid, { text, mentions, quoted, react, imagePath, audioPath, onSent, onFail, kind, notBefore }) {
    let q = queues.get(jid)
    if (!q) { q = []; queues.set(jid, q) }
    if (kind === 'cosmetic' && q.length > COSMETIC_QUEUE_THRESHOLD) {
      // Chat is already behind - shed cosmetics first, gameplay messages keep flowing.
      droppedCosmetic++
      return
    }
    if (kind === 'turn') {
      // Stale-turn coalescing: only the newest turn prompt still describes the
      // current turn. Never touches other kinds.
      for (let i = q.length - 1; i >= 0; i--) {
        if (q[i].kind === 'turn') q.splice(i, 1)
      }
    }
    q.push({ text, mentions, quoted, react, imagePath, audioPath, onSent, onFail, kind, notBefore, attempts: 0 })
    if (TRACE_LOG) logger?.info?.(`TRACE: enqueue jid=${jid} kind=${kind} qlen=${q.length}`)
    while (q.length > QUEUE_CAP) {
      // Prefer dropping cosmetics over other non-turn kinds when shedding load.
      let idx = q.findIndex((m) => m.kind === 'cosmetic')
      if (idx === -1) idx = q.findIndex((m) => m.kind !== 'turn' && !m.audioPath)
      if (idx === -1) break // nothing safe to drop (shouldn't happen: turns stay coalesced to <=1)
      q.splice(idx, 1)
      logger?.warn(`outbox: ${jid} queue over cap (${QUEUE_CAP}), dropped oldest non-turn message`)
    }
  }

  // First entry in `q` that is due (no notBefore, or notBefore <= now); -1 if none.
  // A not-yet-due entry must not block due entries behind it, so this scans past it
  // rather than treating the queue head as the only candidate.
  function dueIndex(q, now) {
    for (let i = 0; i < q.length; i++) {
      if (q[i].notBefore === undefined || q[i].notBefore <= now) return i
    }
    return -1
  }

  function pickNext(now) {
    // Start after the last-served chat so early chats can't starve later ones.
    const jids = [...queues.keys()]
    const start = jids.indexOf(lastServed) + 1
    for (let n = 0; n < jids.length; n++) {
      const jid = jids[(start + n) % jids.length]
      const q = queues.get(jid)
      if (q.length === 0) continue
      if (inFlightChats.has(jid)) continue // never two in flight for the same chat
      const last = lastSentAt.get(jid)
      if (last !== undefined && now - last < (gapAfter.get(jid) ?? perChatGapMs)) continue
      if (dueIndex(q, now) === -1) continue
      return jid
    }
    return undefined
  }

  function dispatch(jid, now) {
    const q = queues.get(jid)
    const at = dueIndex(q, now)
    const msg = q.splice(at, 1)[0]
    if (mergeable(msg)) {
      // Absorb following due plain texts into one send; stop at the first
      // non-mergeable due entry so order is kept.
      while (at < q.length) {
        const nx = q[at]
        if (nx.notBefore !== undefined && nx.notBefore > now) { break }
        if (!mergeable(nx) || msg.text.length + 2 + nx.text.length > MERGE_MAX_CHARS) break
        msg.text += '\n\n' + nx.text
        msg.mentions = [...new Set([...(msg.mentions || []), ...(nx.mentions || [])])]
        q.splice(at, 1)
      }
    }
    inFlightChats.add(jid)
    inFlightCount++
    lastSentAt.set(jid, now)
    gapAfter.set(jid, Math.max(0, perChatGapMs + (random() * 2 - 1) * jitterMs))
    lastServed = jid

    // Race sendFn against a 30s timeout so a hanging baileys send can't
    // permanently block this chat's queue. The timeout fires an error that
    // the catch block handles like any other send failure.
    const SEND_TIMEOUT_MS = 30_000
    let timeoutTimer
    const timeout = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => reject(new Error('send timed out after 30s')), SEND_TIMEOUT_MS)
    })

    if (TRACE_LOG) logger?.info?.(`TRACE: dispatch jid=${jid}`)
    Promise.race([
      sendFn(jid, { text: msg.text, mentions: msg.mentions, quoted: msg.quoted, react: msg.react, imagePath: msg.imagePath, audioPath: msg.audioPath }),
      timeout,
    ])
      .finally(() => clearTimeout(timeoutTimer)) // don't leave a 30s timer alive per message
      .then(() => {
        if (TRACE_LOG) logger?.info?.(`TRACE: sent jid=${jid}`)
        inFlightChats.delete(jid)
        inFlightCount--
        notify(msg.onSent)
      })
      .catch((e) => {
        inFlightChats.delete(jid)
        inFlightCount--
        if (msg.attempts < 1) {
          logger?.warn({ err: e }, `outbox: send to ${jid} failed, retrying once`)
          msg.attempts++
          // No new timer here: lastSentAt was just set above, so perChatGapMs
          // itself is the "short delay" before the next pump() retries this jid.
          const q2 = queues.get(jid) || (queues.set(jid, []), queues.get(jid))
          q2.unshift(msg)
        } else {
          logger?.error({ err: e }, `outbox: send to ${jid} failed twice, dropping message`)
          notify(msg.onFail)
        }
      })
  }

  // A throwing callback must never look like a failed send (and resend).
  function notify(cb) {
    try { cb?.() } catch (e) { logger?.error({ err: e }, 'outbox: send callback failed') }
  }

  // Pure w.r.t. time: takes `now`, never reads the clock itself. Callers (start(),
  // tests) supply it.
  function pump(now) {
    if (lastRefill === null) lastRefill = now
    const elapsed = now - lastRefill
    if (elapsed > 0) {
      tokens = Math.min(globalPerSecond, tokens + (elapsed / 1000) * globalPerSecond)
      lastRefill = now
    }
    // Transport down (reconnecting): hold everything queued rather than dispatch
    // into a dead socket. A failed send burns both retry attempts and drops the
    // message for good, so a 3s reconnect would silently eat a live question.
    // Tokens keep refilling above, so the backlog drains promptly on reconnect.
    if (!isReady()) {
      if (lastNotReadyLog === null || now - lastNotReadyLog >= 10_000) {
        lastNotReadyLog = now
        if (TRACE_LOG) logger?.info?.('TRACE: pump not-ready')
      }
      return
    }
    while (inFlightCount < maxConcurrent && tokens >= 1) {
      const jid = pickNext(now)
      if (!jid) break
      tokens -= 1
      dispatch(jid, now)
    }
  }

  let timer = null
  function start() {
    if (timer) return
    timer = setInterval(() => pump(Date.now()), 250)
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = null }
  }

  function stats() {
    let queued = 0
    for (const q of queues.values()) queued += q.length
    return { queued, inFlight: inFlightCount, droppedCosmetic }
  }

  return { enqueue, pump, start, stop, stats }
}
