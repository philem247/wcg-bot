import assert from 'node:assert/strict'
import { createSpellingBee, isCorrectSpelling, TURN_MS, MAX_STALL_ROUNDS } from './spellingbee.js'

const types = (events) => events.map((e) => e.type)

function started(...names) {
  const g = createSpellingBee({ now: 0, random: () => 0.999 }) // shuffle keeps join order
  g.tick(0)
  for (const n of names) g.join(n)
  const events = g.tick(30_000)
  return { g, events }
}
// Fetch done + clip sent, then the current player answers.
function play(g, ok, at = 0) {
  g.setWord(g.turnId, 'word')
  g.clipSent(g.turnId, at)
  return g.submit(g.player, ok ? ' WORD ' : 'wurd', at + 1)
}

const tests = {
  'registration: dupes ignored, 16 cap, fewer than 2 ends it'() {
    const g = createSpellingBee({ now: 0 })
    assert.deepEqual(types(g.tick(0)), ['spell_registration_open'])
    for (let i = 0; i < 16; i++) g.join(`p${i}`)
    assert.deepEqual(g.join('p0'), [])
    assert.deepEqual(types(g.join('late')), ['spell_full'])
    const solo = createSpellingBee({ now: 0 })
    solo.tick(0)
    solo.join('a')
    assert.deepEqual(solo.tick(30_000).map((e) => e.reason), ['no_opponent'])
    assert.equal(solo.state, 'over')
  },
  'only the current player, one word, after the clip was sent'() {
    const { g } = started('a', 'b')
    g.setWord(g.turnId, 'word')
    assert.deepEqual(g.submit('a', 'word', 1), [], 'clip not sent yet')
    assert.deepEqual(g.tick(10 ** 9), [], 'no clock before the clip is sent')
    g.clipSent(g.turnId, 1000)
    assert.deepEqual(g.submit('b', 'word', 1001), [])
    assert.deepEqual(g.submit('a', 'i think so', 1001), [])
    assert.deepEqual(types(g.submit('a', 'Word', 1001)), ['spell_correct', 'spell_turn'])
    assert.equal(g.player, 'b')
  },
  'timeout counts as a miss; stale ids are ignored'() {
    const { g } = started('a', 'b')
    const old = g.turnId
    g.setWord(old, 'word')
    g.clipSent(old, 5000)
    assert.deepEqual(g.tick(5000 + TURN_MS - 1), [])
    assert.deepEqual(types(g.tick(5000 + TURN_MS)), ['spell_timeout', 'spell_turn'])
    assert.equal(g.setWord(old, 'x'), false)
    assert.equal(g.clipSent(old, 0), false)
  },
  'a miss eliminates at round end; last one standing is champion'() {
    const { g } = started('a', 'b', 'c')
    play(g, false)
    play(g, true)
    const end = play(g, true)
    assert.deepEqual(end.find((e) => e.type === 'spell_round_end').out, ['a'])
    assert.equal(g.player, 'b')
    play(g, true)
    const last = play(g, false)
    assert.deepEqual(types(last), ['spell_wrong', 'spell_round_end', 'spell_champion'])
    assert.equal(last[2].player, 'b')
    assert.equal(g.state, 'over')
  },
  'everyone missing keeps everyone; levels rise; stalemate after 10 hard rounds'() {
    const { g, events } = started('a', 'b')
    let turn = events.find((e) => e.type === 'spell_turn')
    const levels = []
    let last = []
    for (let r = 0; r < 2 + MAX_STALL_ROUNDS; r++) {
      levels.push(turn.level)
      play(g, false)
      last = play(g, false)
      turn = last.find((e) => e.type === 'spell_turn')
      if (turn) assert.equal(turn.alive, 2)
    }
    assert.deepEqual(levels.slice(0, 4), ['easy', 'medium', 'hard', 'hard'])
    assert.equal(last.at(-1).reason, 'stalemate')
  },
  'replaceWord: same player, new turn id'() {
    const { g } = started('a', 'b')
    g.setWord(g.turnId, 'word')
    const id = g.turnId
    const [ev] = g.replaceWord({ announce: true })
    assert.deepEqual([ev.type, ev.player, g.word], ['spell_turn', 'a', null])
    assert.notEqual(g.turnId, id)
  },
  'tough rounds: never round 1, 1 in 3 after, one decision per round'() {
    for (const [roll, expected] of [[0, true], [0.33, true], [0.34, false], [0.99, false]]) {
      let calls = 0
      const g = createSpellingBee({ now: 0, random: () => { calls++; return roll } })
      g.tick(0)
      g.join('a')
      g.join('b')
      let turn = g.tick(30_000).find((e) => e.type === 'spell_turn')
      const turns = []
      for (let i = 0; i < 6; i++) {
        turns.push(turn)
        const before = [g.nextLevel, g.nextTough]
        g.setWord(turn.turnId, 'word')
        g.clipSent(turn.turnId, 40_000)
        turn = g.submit(turn.player, 'word', 40_001).find((e) => e.type === 'spell_turn')
        assert.deepEqual(before, [turn.level, turn.tough], 'prefetch sees the same pool')
      }
      assert.deepEqual(turns.map((t) => t.tough), [false, false, expected, expected, expected, expected])
      assert.equal(calls, 1 + 4, 'one shuffle swap, one roll per round started')
    }
  },

  'British and American spellings'() {
    assert.ok(isCorrectSpelling('colourful', 'colorful'))
    assert.ok(isCorrectSpelling('center', 'centre'))
    assert.ok(!isCorrectSpelling('four', 'for'))
  },
}

let failed = 0
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log(`✓ ${name}`) } catch (e) { failed++; console.error(`✗ ${name}: ${e.message}`) }
}
process.exit(failed ? 1 : 0)
