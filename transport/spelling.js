// Glue between the pure spelling-bee engine and the async world: picks words,
// fetches clips, queues them, and starts the turn clock once a clip was sent.
// The returned session is what goes into `games` (tick/join/submit/end).
import { shuffle } from '../engine/bank.js'

const FETCH_ATTEMPTS = 6
const FRESH_ATTEMPTS = 2   // then only words already on disk (GitHub down)
const SEND_ATTEMPTS = 3
const PROBE_WORDS = 3

const attempt = (fn, fallback) => { try { return fn() ?? fallback } catch { return fallback } }

// Can a game be played right now: a few clips download, or are already cached.
export async function canPlaySpelling({ words, audio, blocked = [], random = Math.random }) {
  const skip = new Set(blocked)
  const all = Object.entries(words).flatMap(([level, list]) => list.filter((w) => !skip.has(w)).map((w) => [w, level]))
  const easy = shuffle(all.filter(([, level]) => level === 'easy'), random).slice(0, PROBE_WORDS)
  const got = await Promise.allSettled(easy.map(([w, level]) => audio.getClip(w, level)))
  if (got.filter((r) => r.status === 'fulfilled').length >= PROBE_WORDS) return true
  return all.filter(([w]) => audio.isCached(w)).length >= PROBE_WORDS
}

// Tough rounds: long medium/hard words that are not everyday ones.
export function toughPool(words, common) {
  return ['medium', 'hard'].flatMap((level) => words[level].filter((w) => w.length >= 8 && !common.has(w)).map((word) => ({ word, level })))
}

export function createSpellingSession({ engine, jid, words, common = new Set(), audio, db, sendClip, emit, onOver, isCurrent, clock = Date.now, random = Math.random, logger }) {
  const hard = toughPool(words, common)
  let upcoming = null // { level, tough, promise } prefetched for the next turn
  let sendFailures = 0

  const stale = (id) => !isCurrent(session) || engine.state !== 'playing' || engine.turnId !== id
  const blocked = () => new Set(attempt(() => db?.blockedSpelling(), []))

  function pick(level, tough, cachedOnly, exclude) {
    const skip = blocked()
    const usable = (w) => !skip.has(w) && !exclude.has(w)
    const ok = (w) => usable(w) && (!cachedOnly || audio.isCached(w))
    // An empty tough pool falls back to the round's normal level.
    let pool = tough ? hard.filter((c) => ok(c.word)) : []
    if (pool.length === 0) pool = words[level].filter(ok).map((word) => ({ word, level }))
    if (cachedOnly) {
      // Nothing cached at this level: any cached word beats ending the game.
      if (pool.length === 0) {
        const any = Object.entries(words).flatMap(([l, list]) => list.filter((w) => usable(w) && audio.isCached(w)).map((w) => ({ word: w, level: l })))
        return shuffle(any, random)[0]
      }
    }
    const asked = attempt(() => db?.askedIds(jid), new Set())
    let fresh = pool.filter((c) => !asked.has(`spell:${c.word}`))
    if (fresh.length === 0 && pool.length > 0) {
      if (!cachedOnly) attempt(() => db?.clearAsked(jid, 'spelling'))
      fresh = pool
    }
    return shuffle(fresh, random)[0]
  }

  // Resolves to { word, path } or null. Never rejects.
  async function fetchOne(level, tough, cachedOnly, exclude) {
    const choice = pick(level, tough, cachedOnly, exclude)
    if (!choice) return null
    try {
      return { word: choice.word, path: await audio.getClip(choice.word, choice.level) }
    } catch (e) {
      exclude.add(choice.word)
      logger?.warn?.({ err: e }, 'spelling: clip fetch failed')
      return null
    }
  }

  async function deliver(id, level, tough) {
    await null // the caller enqueues the turn message first
    const tried = new Set()
    let clip = null
    if (upcoming?.level === level && upcoming.tough === tough) {
      const got = await upcoming.promise
      if (got && !blocked().has(got.word)) clip = got
    }
    upcoming = null
    for (let n = 0; !clip && n < FETCH_ATTEMPTS && !stale(id); n++) {
      clip = await fetchOne(level, tough, n >= FRESH_ATTEMPTS, tried)
    }
    if (stale(id)) return
    if (!clip) return giveUp()
    engine.setWord(id, clip.word)
    attempt(() => db?.markAsked(jid, [{ id: `spell:${clip.word}`, category: 'spelling' }], clock()))
    sendClip(clip.path, {
      onSent: () => {
        sendFailures = 0
        if (isCurrent(session)) engine.clipSent(id, clock())
      },
      // Could not send: another word for the same player, nobody is eliminated.
      onFail: () => {
        if (stale(id)) return
        if (++sendFailures >= SEND_ATTEMPTS) return giveUp()
        engine.replaceWord()
        run(engine.turnId, level, tough)
      },
    })
    const { nextLevel, nextTough } = engine
    upcoming = { level: nextLevel, tough: nextTough, promise: fetchOne(nextLevel, nextTough, false, new Set([clip.word])).catch(() => null) }
  }

  function giveUp() {
    const events = engine.abort('no_audio')
    emit(events)
    onOver()
  }

  function run(id, level, tough) {
    deliver(id, level, tough).catch((e) => logger?.error?.({ err: e }, 'spelling: delivering a word failed'))
  }

  // Every engine call that can open a turn goes through here.
  function watch(events) {
    for (const ev of events) if (ev.type === 'spell_turn') run(ev.turnId, ev.level, ev.tough)
    return events
  }

  const session = {
    get state() { return engine.state },
    get players() { return engine.players },
    get word() { return engine.word },
    get player() { return engine.player },
    tick: (at) => watch(engine.tick(at)),
    join: (who) => engine.join(who),
    submit: (who, text, at) => watch(engine.submit(who, text, at)),
    replaceWord: () => watch(engine.replaceWord({ announce: true })),
    end: () => engine.end(),
  }
  return session
}
