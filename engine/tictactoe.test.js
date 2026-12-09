import assert from 'node:assert/strict'
import { createTicTacToeGame, applyMove, botPick, MOVE_SECONDS, BOT_DELAY_MS, SUDDEN_DEATH_SECONDS } from './tictactoe.js'

const Q = { id: 'q1', q: 'Capital of France?', correct: 'Paris', wrong: ['Rome', 'Madrid', 'Berlin'] }
const pickQ = () => Q

// Match starts directly with two players; 'a' moves first as x unless `first` says otherwise.
function started(first = 'a', extra = {}) {
  const g = createTicTacToeGame({ players: ['a', 'b'], first, now: 0, ...extra })
  g.start(0)
  return g
}
const mv = (g, p, c, at = 1) => g.submit(p, String(c), at)
// x: 1,3,4,8,9  o: 2,5,6,7 -> full board, no line. 'a' (x) moves first.
const DRAW = [['a', 1], ['b', 2], ['a', 3], ['b', 5], ['a', 4], ['b', 6], ['a', 8], ['b', 7], ['a', 9]]
function drawn(extra = {}) {
  const g = started('a', extra)
  let ev
  for (const [p, c] of DRAW) ev = mv(g, p, c)
  return { g, ev }
}
const letterOf = (ev, text) => ev.options.find((o) => o.text === text).letter
const wrongLetter = (ev) => ev.options.find((o) => o.text !== 'Paris').letter

const tests = [
  {
    name: 'ttt: given first mover is the cross; without one, random picks',
    fn: () => {
      assert.deepEqual(started('a').players, { x: 'a', o: 'b' })
      assert.deepEqual(started('b').players, { x: 'b', o: 'a' })
      assert.deepEqual(createTicTacToeGame({ players: ['a', 'b'], random: () => 0.1 }).players, { x: 'a', o: 'b' })
      assert.deepEqual(createTicTacToeGame({ players: ['a', 'b'], random: () => 0.9 }).players, { x: 'b', o: 'a' })
    },
  },
  {
    name: 'ttt: classic win on every line type (3 rows, 3 columns, 2 diagonals)',
    fn: () => {
      const lines = [[1, 2, 3], [4, 5, 6], [7, 8, 9], [1, 4, 7], [2, 5, 8], [3, 6, 9], [1, 5, 9], [3, 5, 7]]
      for (const l of lines) {
        const g = started()
        const fill = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((c) => !l.includes(c)).slice(0, 2)
        mv(g, 'a', l[0]); mv(g, 'b', fill[0]); mv(g, 'a', l[1]); mv(g, 'b', fill[1])
        const ev = mv(g, 'a', l[2])
        assert.equal(ev[0].type, 'ttt_over', `line ${l}`)
        assert.equal(ev[0].winner, 'a')
        assert.equal(ev[0].loser, 'b')
        assert.equal(ev[0].reason, 'line')
        assert.equal(g.state, 'over')
      }
    },
  },
  {
    name: 'ttt: marks never vanish; board shows every mark, including the winning final board',
    fn: () => {
      const g = started()
      let ev
      for (const [p, c] of [['a', 1], ['b', 5], ['a', 2], ['b', 9], ['a', 4], ['b', 3]]) ev = mv(g, p, c)
      assert.deepEqual(g.marks.x, [1, 2, 4])
      ev = mv(g, 'a', 7) // 4th x mark: nothing is removed
      assert.deepEqual(g.marks.x, [1, 2, 4, 7])
      assert.equal(ev[0].cells[0], 'x')
      assert.equal('fading' in ev[0], false)
      // Winning move: the final board still holds the winner's oldest mark.
      const w = started()
      for (const [p, c] of [['a', 1], ['b', 4], ['a', 2], ['b', 5]]) mv(w, p, c)
      const fin = mv(w, 'a', 3)[0]
      assert.deepEqual(fin.cells.slice(0, 3), ['x', 'x', 'x'])
      assert.equal('fading' in fin, false)
    },
  },
  {
    name: 'ttt: occupied cell rejected',
    fn: () => {
      const g = started()
      mv(g, 'a', 1)
      assert.deepEqual(mv(g, 'b', 1), [], 'opponent taken cell')
      mv(g, 'b', 5)
      assert.deepEqual(mv(g, 'a', 1), [], 'own cell')
      assert.deepEqual(mv(g, 'a', 5), [], 'opponent cell')
      assert.equal(applyMove({ x: [1], o: [] }, 'o', 1), null)
      assert.equal(g.state, 'playing')
    },
  },
  {
    name: 'ttt: only the mover moves; non-digits ignored',
    fn: () => {
      const g = started()
      assert.deepEqual(mv(g, 'b', 5), [], 'wrong turn')
      assert.deepEqual(mv(g, 'c', 5), [], 'stranger')
      assert.deepEqual(g.submit('a', 'hello', 1), [])
      assert.deepEqual(g.submit('a', '0', 1), [])
      assert.deepEqual(g.submit('a', '10', 1), [])
      assert.equal(g.submit('a', ' 5 ', 1)[0].type, 'ttt_move')
    },
  },
  {
    name: 'ttt: full board with no line starts sudden death with a question (no cap, no draw end)',
    fn: () => {
      const { g, ev } = drawn({ pickQuestion: pickQ })
      assert.equal(ev.length, 1)
      assert.equal(ev[0].type, 'ttt_sudden_death')
      assert.equal(ev[0].question, 'Capital of France?')
      assert.equal(ev[0].seconds, SUDDEN_DEATH_SECONDS)
      assert.deepEqual(ev[0].options.map((o) => o.letter), ['A', 'B', 'C', 'D'])
      assert.deepEqual(ev[0].options.map((o) => o.text).sort(), ['Berlin', 'Madrid', 'Paris', 'Rome'])
      assert.equal(ev[0].cells.every(Boolean), true)
      assert.equal(g.state, 'playing')
      assert.deepEqual(mv(g, 'a', 5), [], 'moves are over')
    },
  },
  {
    name: 'ttt sudden death: first correct answer wins immediately (either player, digit or letter)',
    fn: () => {
      const { g, ev } = drawn({ pickQuestion: pickQ })
      const out = g.submit('b', letterOf(ev[0], 'Paris'), 2)
      assert.equal(out[0].type, 'ttt_over')
      assert.equal(out[0].winner, 'b')
      assert.equal(out[0].loser, 'a')
      assert.equal(out[0].reason, 'sudden_correct')
      assert.equal(out[0].answer, 'Paris')
      assert.equal(g.state, 'over')
      const d = drawn({ pickQuestion: pickQ })
      const digit = String('ABCD'.indexOf(letterOf(d.ev[0], 'Paris')) + 1)
      assert.equal(d.g.submit('a', digit, 2)[0].winner, 'a')
    },
  },
  {
    name: 'ttt sudden death: a wrong answer loses on the spot (opponent wins)',
    fn: () => {
      const { g, ev } = drawn({ pickQuestion: pickQ })
      const out = g.submit('a', wrongLetter(ev[0]), 2)
      assert.equal(out[0].reason, 'sudden_wrong')
      assert.equal(out[0].winner, 'b')
      assert.equal(out[0].loser, 'a')
      assert.equal(g.state, 'over')
    },
  },
  {
    name: 'ttt sudden death: spectators and chatter are ignored; late answers ignored',
    fn: () => {
      const { g, ev } = drawn({ pickQuestion: pickQ })
      assert.deepEqual(g.submit('spectator', letterOf(ev[0], 'Paris'), 2), [])
      assert.deepEqual(g.submit('spectator', wrongLetter(ev[0]), 2), [])
      assert.deepEqual(g.submit('a', 'paris', 2), [])
      assert.deepEqual(g.submit('a', 'hello there', 2), [])
      assert.equal(g.state, 'playing')
      const at = (SUDDEN_DEATH_SECONDS * 1000) + 1
      assert.deepEqual(g.submit('a', letterOf(ev[0], 'Paris'), at + 1_000_000), [], 'after the 20s window')
    },
  },
  {
    name: 'ttt sudden death: 20s of silence is a coin flip, random()<0.5 -> first listed player, else the other',
    fn: () => {
      for (const [r, winner] of [[0.1, 'a'], [0.9, 'b']]) {
        const g = started('a', { pickQuestion: pickQ, random: () => r })
        let ev
        for (const [p, c] of DRAW) ev = mv(g, p, c)
        assert.equal(ev[0].type, 'ttt_sudden_death')
        const t0 = 1
        assert.deepEqual(g.tick(t0 + SUDDEN_DEATH_SECONDS * 1000 - 1), [], 'not yet')
        const out = g.tick(t0 + SUDDEN_DEATH_SECONDS * 1000)
        assert.equal(out[0].type, 'ttt_over')
        assert.equal(out[0].reason, 'coin_flip')
        assert.equal(out[0].winner, winner)
        assert.equal(out[0].loser, winner === 'a' ? 'b' : 'a')
        assert.equal(g.state, 'over')
      }
    },
  },
  {
    name: 'ttt sudden death: no pickQuestion (or nothing returned) falls back to an immediate coin flip',
    fn: () => {
      for (const extra of [{}, { pickQuestion: () => null }]) {
        const lo = drawn({ ...extra, random: () => 0.1 })
        assert.equal(lo.ev[0].type, 'ttt_over')
        assert.equal(lo.ev[0].reason, 'coin_flip')
        assert.equal(lo.ev[0].winner, 'a')
        assert.equal(drawn({ ...extra, random: () => 0.9 }).ev[0].winner, 'b')
      }
    },
  },
  {
    name: 'ttt: timeout forfeits to the opponent',
    fn: () => {
      const g = started()
      assert.deepEqual(g.tick(MOVE_SECONDS * 1000 - 1), [])
      const ev = g.tick(MOVE_SECONDS * 1000)
      assert.equal(ev[0].type, 'ttt_over')
      assert.equal(ev[0].reason, 'timeout')
      assert.equal(ev[0].winner, 'b')
      assert.equal(ev[0].loser, 'a')
    },
  },
  {
    name: 'ttt: nothing is accepted before start(); join() is a no-op',
    fn: () => {
      const g = createTicTacToeGame({ players: ['a', 'b'], first: 'a', now: 0 })
      assert.deepEqual(g.submit('a', '5', 1), [])
      assert.deepEqual(g.tick(999_999), [])
      assert.deepEqual(g.join('c', 1), [])
      assert.equal(g.start(0)[0].type, 'ttt_start')
      assert.equal(g.submit('a', '5', 1)[0].type, 'ttt_move')
    },
  },
  {
    name: 'ttt: end terminates',
    fn: () => {
      const g = started()
      assert.equal(g.end(1)[0].type, 'ttt_terminated')
      assert.equal(g.state, 'over')
    },
  },
  {
    name: 'ttt bot: plays after its delay via tick, and only then',
    fn: () => {
      const g = createTicTacToeGame({ players: ['a', 'bot'], first: 'bot', now: 0, random: () => 0.9 })
      g.start(0)
      assert.equal(g.players.x, 'bot')
      assert.deepEqual(g.tick(BOT_DELAY_MS - 1), [])
      const ev = g.tick(BOT_DELAY_MS)
      assert.equal(ev[0].type, 'ttt_move')
      assert.equal(g.marks.x.length, 1)
      assert.equal(ev[0].mover, 'a')
    },
  },
  {
    name: 'ttt bot: takes a winning move',
    fn: () => assert.equal(botPick({ x: [1, 2], o: [4, 5] }, 'x', () => 0), 3),
  },
  {
    name: 'ttt bot: blocks the opponent when it cannot win',
    fn: () => assert.equal(botPick({ x: [4, 9], o: [1, 2] }, 'x', () => 0), 3),
  },
  {
    name: 'ttt bot: classic logic only (all marks count; win beats block)',
    fn: () => {
      // x holds 1,2,8: 5 completes the 2-5-8 column.
      assert.equal(botPick({ x: [1, 2, 8], o: [3, 4, 9] }, 'x', () => 0), 5)
      assert.equal(botPick({ x: [1, 2], o: [4, 5] }, 'x', () => 0.99), 3, 'win beats block')
      assert.equal(botPick({ x: [1, 2], o: [4, 5] }, 'o', () => 0.99), 6, 'o wins at 6')
    },
  },
  {
    name: 'ttt bot: otherwise random legal cell',
    fn: () => {
      const marks = { x: [1], o: [5] }
      const c = botPick(marks, 'o', () => 0.99)
      assert.ok(![1, 5].includes(c) && c >= 1 && c <= 9)
      assert.equal(botPick({ x: [1], o: [5] }, 'o', () => 0), 2)
    },
  },
  {
    name: 'ttt bot: game vs bot flags vsBot on over (router will not record)',
    fn: () => {
      const g = createTicTacToeGame({ players: ['a', 'bot'], first: 'a', now: 0, random: () => 0.1 })
      g.start(0)
      const ev = g.tick(MOVE_SECONDS * 1000)
      assert.equal(ev[0].vsBot, true)
      assert.equal(ev[0].winner, 'bot')
    },
  },
  ...botDrawTests(),
]

// Bot moves first (random()=0 -> lowest free cell unless it must win/block). Scripted human
// moves 5,3,4,8 force a draw: bot 1,2,7,6,9 vs human 5,3,4,8.
function botDraw(extra) {
  const g = createTicTacToeGame({ players: ['a', 'bot'], first: 'bot', now: 0, random: () => 0, ...extra })
  g.start(0)
  let t = 0
  let ev = g.tick((t += BOT_DELAY_MS))
  for (const c of [5, 3, 4, 8]) {
    assert.equal(ev[0].type, 'ttt_move')
    g.submit('a', String(c), t + 1)
    ev = g.tick((t += BOT_DELAY_MS + 1))
  }
  return { g, ev, t }
}

function botDrawTests() {
  return [
    {
      name: 'ttt bot draw: the human answers alone; correct answer wins',
      fn: () => {
        const { g, ev, t } = botDraw({ pickQuestion: pickQ })
        assert.equal(ev[0].type, 'ttt_sudden_death')
        assert.equal(ev[0].vsBot, true)
        assert.deepEqual(g.submit('bot', letterOf(ev[0], 'Paris'), t + 1), [])
        const out = g.submit('a', letterOf(ev[0], 'Paris'), t + 1)
        assert.equal(out[0].winner, 'a')
        assert.equal(out[0].reason, 'sudden_correct')
        assert.equal(out[0].vsBot, true)
      },
    },
    {
      name: 'ttt bot draw: a wrong answer makes the bot win',
      fn: () => {
        const { g, ev, t } = botDraw({ pickQuestion: pickQ })
        const out = g.submit('a', wrongLetter(ev[0]), t + 1)
        assert.equal(out[0].winner, 'bot')
        assert.equal(out[0].reason, 'sudden_wrong')
      },
    },
    {
      name: 'ttt bot draw: timeout makes the bot win (no coin flip, even when random would pick the human)',
      fn: () => {
        const { g, t } = botDraw({ pickQuestion: pickQ }) // random() = 0 would favour pair[0] = human in a flip
        assert.deepEqual(g.tick(t + SUDDEN_DEATH_SECONDS * 1000 - 1), [])
        const out = g.tick(t + SUDDEN_DEATH_SECONDS * 1000)
        assert.equal(out[0].winner, 'bot')
        assert.equal(out[0].reason, 'sudden_timeout_bot')
      },
    },
  ]
}

let passed = 0
let failed = 0
for (const test of tests) {
  try {
    test.fn()
    console.log(`✓ ${test.name}`)
    passed++
  } catch (e) {
    console.error(`✗ ${test.name}: ${e.message}`)
    failed++
  }
}
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
