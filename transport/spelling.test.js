import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.PHONE_NUMBER = '1234567890'
process.env.OWNER = '15550000000'
process.env.ADMINS = '15550000001'
process.env.PREFIX = '/'

const { openDb } = await import('../store/db.js')
const { sendEvents, createRouter } = await import('./router.js')
const { createSpellingAudio } = await import('./spelling-audio.js')
const { createOutbox } = await import('./outbox.js')
const { filterWords } = await import('../data/build-spelling-words.mjs')

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }
const J = 'g-spell@g.us'
const ADM = '15550000000@s.whatsapp.net'
const A = '111@s.whatsapp.net'
const B = '222@s.whatsapp.net'
const WORDS = { easy: ['apple', 'banana', 'cherry', 'damson', 'elder'], medium: ['fennel', 'ginger', 'hazel'], hard: ['jasmine', 'kumquat', 'lychee'] }

function rig({ getClip, cached = () => false } = {}) {
  const sent = []
  const games = new Map()
  const db = openDb(':memory:')
  const clock = { t: 0 }
  const audio = { getClip: getClip ?? (async (w) => `/clips/${w}.mp3`), isCached: cached }
  const enqueue = (j, m) => sent.push(m)
  const router = createRouter({
    dict: { has: () => true, randomLetter: () => 'a' }, games, enqueue,
    logger: { info() {}, error() {}, warn() {}, debug() {} },
    getGroupAdmins: async () => [], db, spelling: { words: WORDS, audio, clock: () => clock.t },
  })
  const say = async (who, text, t) => {
    clock.t = t
    await router.handleMessage({ jid: J, sender: who, senderPn: who, text, isGroup: true }, t)
    await flush()
  }
  // What index.js's scheduler does.
  const tick = async (t) => {
    clock.t = t
    const game = games.get(J)
    sendEvents(enqueue, J, game.tick(t), undefined, t, db)
    if (game.state === 'over') games.delete(J)
    await flush()
  }
  const clips = () => sent.filter((m) => m.audioPath)
  return { sent, games, db, say, tick, clips, clock }
}

async function lobby(r) {
  await r.say(ADM, '/spell', 0)
  await r.say(A, 'join', 1000)
  await r.say(B, 'join', 1000)
  await r.tick(30_000)
}

const tests = {
  'word list filter'() {
    const p = (f, w) => `assets/audio/${f}/${w}.mp3`
    assert.deepEqual(filterWords([
      p('levelOneNEW', 'apple'), p('levelOneNEW', 'Paris'), p('levelOneNEW', 'ox'), p('levelOneNEW', 'very'),
      p('levelOneNEW', 'their'), p('levelOneNEW', 'ice-cream'), p('levelTwoNEW', 'apple'), p('levelTwoNEW', 'ginger'),
      p('levelThreeNEW', 'lychee'), p('levelOne', 'old'),
    ]), { easy: ['apple'], medium: ['ginger'], hard: ['lychee'] })
  },

  async 'audio cache: miss downloads, hit does not, bad responses rejected, cap evicts oldest'() {
    const dir = mkdtempSync(join(tmpdir(), 'spell-'))
    const urls = []
    let reply = { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(2000).buffer }
    const audio = createSpellingAudio({ dir, maxBytes: 4500, fetch: async (url) => { urls.push(url); return reply } })
    try {
      const path = await audio.getClip('apple', 'easy')
      assert.ok(existsSync(path) && audio.isCached('apple'))
      assert.ok(urls[0].endsWith('/levelOneNEW/apple.mp3'))
      await audio.getClip('apple', 'easy')
      assert.equal(urls.length, 1)
      utimesSync(path, 1, 1)
      await audio.getClip('banana', 'medium')
      await audio.getClip('cherry', 'hard')
      assert.deepEqual(readdirSync(dir).sort(), ['banana.mp3', 'cherry.mp3'])
      reply = { ok: false, status: 404 }
      await assert.rejects(audio.getClip('damson', 'easy'))
      reply = { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(10).buffer }
      await assert.rejects(audio.getClip('damson', 'easy'))
      await assert.rejects(audio.getClip('../x', 'easy'))
      assert.equal(readdirSync(dir).length, 2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },

  async 'non-admin cannot start'() {
    const r = rig()
    await r.say(A, '/spell', 0)
    assert.equal(r.games.size, 0)
    assert.match(r.sent[0].text, /Only admins/)
  },

  async 'does not start when no clips are obtainable'() {
    const r = rig({ getClip: async () => { throw new Error('offline') } })
    await r.say(ADM, '/spell', 0)
    assert.equal(r.games.size, 0)
    assert.match(r.sent.at(-1).text, /can't start/)
  },

  async 'turn message then clip; clock starts on send; champion title'() {
    const r = rig()
    await lobby(r)
    assert.match(r.sent.find((m) => m.text?.includes('SPELLING BEE')).text, /Type \*join\* to play/)
    const turnAt = r.sent.findIndex((m) => m.kind === 'turn')
    assert.match(r.sent[turnAt].text, /^🎧 @\d+, your word \(Round 1\)\. Listen, then type the spelling\. 30s\.$/)
    assert.ok(r.sent.findIndex((m) => m.audioPath) > turnAt)
    const game = r.games.get(J)
    const first = game.player
    const second = first === A ? B : A
    await r.tick(500_000) // queued, not sent: no timeout
    assert.equal(game.player, first)
    r.clock.t = 500_000
    r.clips()[0].onSent()
    await r.say(first, game.word, 500_001)
    assert.equal(game.player, second)
    r.clock.t = 600_000
    r.clips()[1].onSent()
    await r.tick(629_999)
    assert.equal(r.games.size, 1)
    await r.tick(630_000)
    assert.equal(r.games.size, 0)
    assert.deepEqual(r.db.tournamentStats(J, -1, 'spelling').map((x) => x.player), [first])
    await r.say(ADM, '/spell stats all', 700_000)
    assert.match(r.sent.at(-1).text, /Spelling Bee titles/)
    assert.ok([...r.db.askedIds(J)].every((id) => id.startsWith('spell:')))
  },

  async 'a failed download picks another word'() {
    let fail = false
    const tried = []
    const r = rig({ getClip: async (w) => {
      tried.push(w)
      if (fail) { fail = false; throw new Error('net') }
      return `/clips/${w}.mp3`
    } })
    await r.say(ADM, '/spell', 0)
    await r.say(A, 'join', 1000)
    await r.say(B, 'join', 1000)
    fail = true
    tried.length = 0
    await r.tick(30_000)
    assert.equal(r.clips().length, 1)
    assert.notEqual(tried[0], tried[1])
    assert.equal(r.clips()[0].audioPath, `/clips/${tried[1]}.mp3`)
    assert.equal(r.games.get(J).players.length, 2)
  },

  async 'a failed send picks another word; repeated failure ends with no champion'() {
    const r = rig()
    await lobby(r)
    const player = r.games.get(J).player
    for (let i = 0; i < 3; i++) { r.clips().at(-1).onFail(); await flush() }
    assert.equal(r.clips().length, 3)
    assert.equal(r.games.size, 0)
    assert.match(r.sent.at(-1).text, /No champion/)
    assert.ok(player)
  },

  async '/spell bad blocks the live word, hides it and gives a new one'() {
    const r = rig()
    await lobby(r)
    const game = r.games.get(J)
    const bad = game.word
    const player = game.player
    r.clips()[0].onSent()
    await r.say(ADM, '/spell bad', 31_000)
    assert.deepEqual(r.db.blockedSpelling(), [bad])
    assert.ok(!r.sent.some((m) => m.text?.includes(bad)))
    assert.equal(game.player, player)
    assert.notEqual(game.word, bad)
    assert.equal(r.clips().length, 2)
    await r.say(ADM, '/spell end', 32_000)
    assert.equal(r.games.size, 0)
    await r.say(ADM, '/spell bad', 70_000)
    assert.match(r.sent.at(-1).text, new RegExp(bad), 'turn over: word may be shown')
  },

  async 'a clip that arrives after the game ended is ignored'() {
    let release = null
    let hold = false
    const r = rig({ getClip: (w) => hold ? new Promise((res) => { release = () => res(`/clips/${w}.mp3`) }) : Promise.resolve(`/clips/${w}.mp3`) })
    await r.say(ADM, '/spell', 0)
    await r.say(A, 'join', 1000)
    await r.say(B, 'join', 1000)
    hold = true
    await r.tick(30_000)
    hold = false
    await r.say(ADM, '/spell end', 31_000)
    await r.say(ADM, '/spell', 40_000)
    release()
    await flush()
    assert.equal(r.clips().length, 0)
    assert.equal(r.games.get(J).word, null)
  },

  async 'outbox never merges or sheds audio, and reports the send'() {
    const out = []
    const events = []
    let failing = false
    const ob = createOutbox({
      sendFn: async (j, m) => { if (failing) throw new Error('x'); out.push(m) },
      jitterMs: 0, perChatGapMs: 0, globalPerSecond: 1, maxConcurrent: 10, logger: { warn() {}, error() {} },
    })
    ob.enqueue('j', { text: 'one', kind: 'misc' })
    ob.enqueue('j', { audioPath: 'a.mp3', kind: 'audio', onSent: () => events.push('sent') })
    for (let i = 0; i < 60; i++) ob.enqueue('j', { text: 'x', kind: 'misc' })
    let now = 0
    for (let i = 0; i < 3; i++) { ob.pump(now); await flush(); now += 1000 }
    assert.equal(out.filter((m) => m.audioPath === 'a.mp3').length, 1, 'kept despite the queue cap')
    assert.deepEqual(events, ['sent'])
    failing = true
    ob.enqueue('k', { audioPath: 'b.mp3', kind: 'audio', onFail: () => events.push('fail') })
    for (let i = 0; i < 6; i++) { ob.pump(now); await flush(); now += 1000 }
    assert.deepEqual(events, ['sent', 'fail'])
  },

  'db: blocked words'() {
    const db = openDb(':memory:')
    assert.equal(db.blockSpelling('apple', 1), true)
    assert.equal(db.blockSpelling('apple', 2), false)
    assert.deepEqual(db.blockedSpelling(), ['apple'])
    db.close()
  },
}

let failed = 0
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log(`✓ ${name}`) } catch (e) { failed++; console.error(`✗ ${name}: ${e.stack}`) }
}
process.exit(failed ? 1 : 0)
