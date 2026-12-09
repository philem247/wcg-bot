import assert from 'node:assert/strict'
import { createTicTacToeTournament, REGISTRATION_MS, MATCH_START_DELAY_MS, MAX_ENTRANTS } from './tictactoeTournament.js'
import { MOVE_SECONDS, SUDDEN_DEATH_SECONDS } from './tictactoe.js'

const types = (evs) => evs.map((e) => e.type)
const find = (evs, type) => evs.find((e) => e.type === type)

function open(n, random = () => 0.5) {
  const t = createTicTacToeTournament({ now: 0, random })
  t.tick(0) // registration_open
  for (let i = 0; i < n; i++) t.join(`p${i}`, 1)
  return t
}
// Close registration, return the bracket event.
const close = (t) => find(t.tick(REGISTRATION_MS), 'ttt_t_bracket')
// Wait out the pause and return the start events of the next match.
let clock = REGISTRATION_MS
function startNext(t) {
  clock += MATCH_START_DELAY_MS + 1
  return t.tick(clock)
}
// Play the current match so `winner` gets a line; returns all events.
function winWith(t, startEvs, winner) {
  const ms = find(startEvs, 'ttt_t_match_start')
  const first = ms.first
  const second = first === ms.p1 ? ms.p2 : ms.p1
  const seq = winner === first
    ? [[first, 1], [second, 4], [first, 2], [second, 5], [first, 3]]
    : [[first, 1], [second, 4], [first, 2], [second, 5], [first, 7], [second, 6]]
  let out = []
  for (const [p, c] of seq) out = t.submit(p, String(c), clock + 1)
  return out
}
const Q = { id: 'q1', q: 'Capital of France?', correct: 'Paris', wrong: ['Rome', 'Madrid', 'Berlin'] }
// Play a full-board draw (no line) for the current match; returns the last events (sudden death or coin flip).
function drawOut(t, startEvs) {
  const ms = find(startEvs, 'ttt_t_match_start')
  const first = ms.first
  const second = first === ms.p1 ? ms.p2 : ms.p1
  const seq = [[first, 1], [second, 2], [first, 3], [second, 5], [first, 4], [second, 6], [first, 8], [second, 7], [first, 9]]
  let out = []
  for (const [p, c] of seq) out = t.submit(p, String(c), clock + 1)
  return out
}

const tests = [
  {
    name: 'ttt tournament: registration window is 30s and opens with an announce',
    fn: () => {
      assert.equal(REGISTRATION_MS, 30_000)
      const t = createTicTacToeTournament({ now: 100 })
      const ev = t.tick(100)
      assert.equal(ev[0].type, 'ttt_t_registration_open')
      assert.equal(ev[0].seconds, 30)
      assert.deepEqual(t.tick(100 + 29_999), [])
      assert.equal(t.state, 'registering')
    },
  },
  {
    name: 'ttt tournament: duplicate join ignored, 17th rejected as full',
    fn: () => {
      const t = open(0)
      assert.equal(t.join('a')[0].type, 'ttt_t_joined')
      assert.deepEqual(t.join('a'), [])
      for (let i = 1; i < MAX_ENTRANTS; i++) t.join(`p${i}`)
      assert.equal(t.players.length, 16)
      assert.equal(t.join('late')[0].type, 'ttt_t_full')
      assert.equal(t.players.length, 16)
    },
  },
  {
    name: 'ttt tournament: <2 entrants closes with no_opponent',
    fn: () => {
      for (const n of [0, 1]) {
        const t = open(n)
        const ev = t.tick(REGISTRATION_MS)
        assert.equal(ev[0].type, 'ttt_terminated')
        assert.equal(ev[0].reason, 'no_opponent')
        assert.equal(t.state, 'over')
      }
    },
  },
  {
    name: 'ttt tournament: 2 players is a one-match bracket ending in a champion',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(2)
      const br = close(t)
      assert.equal(br.totalRounds, 1)
      assert.equal(br.byes.length, 0)
      assert.equal(br.matches.length, 1)
      const start = startNext(t)
      assert.deepEqual(types(start), ['ttt_t_match_start', 'ttt_start'])
      const out = winWith(t, start, 'p0')
      assert.deepEqual(types(out), ['ttt_over', 'ttt_t_advance', 'ttt_t_champion'])
      assert.equal(find(out, 'ttt_t_champion').player, 'p0')
      assert.equal(t.state, 'over')
    },
  },
  {
    name: 'ttt tournament: 3 players give one bye, round 2 is bye vs round-1 winner',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(3)
      const br = close(t)
      assert.equal(br.totalRounds, 2)
      assert.equal(br.byes.length, 1)
      assert.equal(br.matches.length, 1)
      const bye = br.byes[0]
      const { p1, p2 } = br.matches[0]
      const start = startNext(t)
      const out = winWith(t, start, p1)
      assert.equal(find(out, 'ttt_t_champion'), undefined)
      const r2 = startNext(t)
      const ms = find(r2, 'ttt_t_match_start')
      assert.equal(ms.round, 2)
      assert.deepEqual([ms.p1, ms.p2].sort(), [bye, p1].sort())
      assert.notEqual(p2, bye)
    },
  },
  {
    name: 'ttt tournament: 16 players give 8 matches, 4 rounds, no byes, all entrants paired once',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(16)
      const br = close(t)
      assert.equal(br.totalRounds, 4)
      assert.equal(br.byes.length, 0)
      assert.equal(br.matches.length, 8)
      const seen = br.matches.flatMap((m) => [m.p1, m.p2]).sort()
      assert.deepEqual(seen, Array.from({ length: 16 }, (_, i) => `p${i}`).sort())
    },
  },
  {
    name: 'ttt tournament: auto-advances only after the 10s pause, one match at a time',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(4)
      close(t)
      assert.equal(MATCH_START_DELAY_MS, 10_000)
      assert.deepEqual(t.tick(REGISTRATION_MS + MATCH_START_DELAY_MS - 1), [], 'pause not over')
      assert.equal(t.state, 'awaiting')
      const start = t.tick(REGISTRATION_MS + MATCH_START_DELAY_MS)
      assert.equal(types(start)[0], 'ttt_t_match_start')
      assert.equal(t.state, 'playing')
      clock = REGISTRATION_MS + MATCH_START_DELAY_MS
      const out = winWith(t, start, find(start, 'ttt_t_match_start').p1)
      assert.equal(find(out, 'ttt_t_advance').final, false)
      // second round-1 match waits its own 10s
      const doneAt = clock + 1
      assert.deepEqual(t.tick(doneAt + MATCH_START_DELAY_MS - 1), [])
      assert.equal(types(t.tick(doneAt + MATCH_START_DELAY_MS))[0], 'ttt_t_match_start')
    },
  },
  {
    name: 'ttt tournament: only the mover counts; spectators ignored',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(3)
      close(t)
      const start = startNext(t)
      const ms = find(start, 'ttt_t_match_start')
      const second = ms.first === ms.p1 ? ms.p2 : ms.p1
      assert.deepEqual(t.submit(second, '5', clock + 1), [], 'not their turn')
      assert.deepEqual(t.submit('stranger', '5', clock + 1), [])
      assert.equal(t.submit(ms.first, '5', clock + 1)[0].type, 'ttt_move')
    },
  },
  {
    name: 'ttt tournament: move timeout forfeits and the loser is out',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(2)
      close(t)
      const start = startNext(t)
      const ms = find(start, 'ttt_t_match_start')
      const out = t.tick(clock + MOVE_SECONDS * 1000)
      assert.equal(out[0].type, 'ttt_over')
      assert.equal(out[0].reason, 'timeout')
      assert.equal(out[0].winner, ms.p1 === ms.first ? ms.p2 : ms.p1)
      assert.equal(find(out, 'ttt_t_champion').player, out[0].winner)
    },
  },
  {
    name: 'ttt tournament: a drawn match is settled by sudden death; the correct answerer advances (no replay)',
    fn: () => {
      clock = REGISTRATION_MS
      const t = createTicTacToeTournament({ now: 0, random: () => 0.5, pickQuestion: () => Q })
      t.tick(0); t.join('p0', 1); t.join('p1', 1)
      t.tick(REGISTRATION_MS)
      const start = startNext(t)
      const ms = find(start, 'ttt_t_match_start')
      const out = drawOut(t, start)
      assert.deepEqual(types(out), ['ttt_sudden_death'])
      assert.equal(t.state, 'playing')
      assert.deepEqual(t.submit('spectator', 'A', clock + 2), [], 'spectator ignored')
      const letter = out[0].options.find((o) => o.text === 'Paris').letter
      const second = ms.first === ms.p1 ? ms.p2 : ms.p1
      const res = t.submit(second, letter, clock + 2)
      assert.deepEqual(types(res), ['ttt_over', 'ttt_t_advance', 'ttt_t_champion'])
      assert.equal(res[0].reason, 'sudden_correct')
      assert.equal(res[0].tournament, true)
      assert.equal(find(res, 'ttt_t_champion').player, second)
      assert.equal(t.state, 'over')
    },
  },
  {
    name: 'ttt tournament: wrong sudden-death answer eliminates that player; bigger bracket moves on to the next match',
    fn: () => {
      clock = REGISTRATION_MS
      const t = createTicTacToeTournament({ now: 0, random: () => 0.5, pickQuestion: () => Q })
      t.tick(0); for (const p of ['p0', 'p1', 'p2', 'p3']) t.join(p, 1)
      t.tick(REGISTRATION_MS)
      const start = startNext(t)
      const ms = find(start, 'ttt_t_match_start')
      const out = drawOut(t, start)
      const wrong = out[0].options.find((o) => o.text !== 'Paris').letter
      const res = t.submit(ms.first, wrong, clock + 2)
      assert.deepEqual(types(res), ['ttt_over', 'ttt_t_advance'])
      assert.equal(res[0].reason, 'sudden_wrong')
      assert.equal(res[0].winner, ms.first === ms.p1 ? ms.p2 : ms.p1)
      assert.equal(t.state, 'awaiting')
    },
  },
  {
    name: 'ttt tournament: sudden-death silence is a coin flip that still produces a winner',
    fn: () => {
      clock = REGISTRATION_MS
      const t = createTicTacToeTournament({ now: 0, random: () => 0.9, pickQuestion: () => Q })
      t.tick(0); t.join('p0', 1); t.join('p1', 1)
      t.tick(REGISTRATION_MS)
      const start = startNext(t)
      const ms = find(start, 'ttt_t_match_start')
      drawOut(t, start)
      const res = t.tick(clock + 1 + SUDDEN_DEATH_SECONDS * 1000)
      assert.deepEqual(types(res), ['ttt_over', 'ttt_t_advance', 'ttt_t_champion'])
      assert.equal(res[0].reason, 'coin_flip')
      assert.equal(res[0].winner, ms.p2, 'random 0.9 -> second listed')
    },
  },
  {
    name: 'ttt tournament: without a question source a draw is an immediate coin flip (every match has a winner)',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(2, () => 0.9)
      close(t)
      const start = startNext(t)
      const ms = find(start, 'ttt_t_match_start')
      const out = drawOut(t, start)
      assert.deepEqual(types(out), ['ttt_over', 'ttt_t_advance', 'ttt_t_champion'])
      assert.equal(out[0].reason, 'coin_flip')
      assert.equal(out[0].winner, ms.p2)
    },
  },
  {
    name: 'ttt tournament: end() terminates, join after close ignored',
    fn: () => {
      clock = REGISTRATION_MS
      const t = open(2)
      close(t)
      assert.deepEqual(t.join('late', clock), [])
      assert.deepEqual(t.end().map((e) => e.reason), ['ended'])
      assert.equal(t.state, 'over')
    },
  },
]

let passed = 0
let failed = 0
for (const test of tests) {
  try {
    test.fn()
    console.log(`✓ ${test.name}`)
    passed++
  } catch (e) {
    console.error(`✗ ${test.name}: ${e.stack}`)
    failed++
  }
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
