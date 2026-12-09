import assert from 'node:assert/strict'
import { createTicTacToeGame, applyMove, botPick, MOVE_CAP, MOVE_SECONDS, BOT_DELAY_MS } from './tictactoe.js'

// Match starts directly with two players; 'a' moves first as x unless `first` says otherwise.
function started(first = 'a') {
  const g = createTicTacToeGame({ players: ['a', 'b'], first, now: 0 })
  g.start(0)
  return g
}
const mv = (g, p, c, at = 1) => g.submit(p, String(c), at)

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
    name: 'ttt: 4th mark removes that player oldest mark',
    fn: () => {
      const g = started()
      // a: 1,2,4 (no line); b: 5,9,3
      for (const [p, c] of [['a', 1], ['b', 5], ['a', 2], ['b', 9], ['a', 4], ['b', 3]]) mv(g, p, c)
      assert.deepEqual(g.marks.x, [1, 2, 4])
      const ev = mv(g, 'a', 7)
      assert.deepEqual(g.marks.x, [2, 4, 7], 'cell 1 vanished')
      assert.equal(ev[0].cells[0], null)
      assert.deepEqual(ev[0].fading, [{ mark: 'x', cell: 2 }, { mark: 'o', cell: 5 }])
    },
  },
  {
    name: 'ttt: win detected after removal (line completed by the 4th mark)',
    fn: () => {
      const g = started()
      // a: 1,5,9? would win. Use a: 2,4,6 then 8: removes 2 -> 4,6,8 no. Build: a 1,2,5 -> 4th mark 9 removes 1 -> 2,5,9 no; 4th mark 8 removes 1 -> 2,5,8 col win.
      for (const [p, c] of [['a', 1], ['b', 3], ['a', 2], ['b', 4], ['a', 5], ['b', 6]]) mv(g, p, c)
      const ev = mv(g, 'a', 8)
      assert.equal(ev[0].type, 'ttt_over')
      assert.equal(ev[0].winner, 'a')
      assert.equal(ev[0].loser, 'b')
      assert.equal(ev[0].reason, 'line')
      assert.equal(g.state, 'over')
    },
  },
  {
    name: 'ttt: occupied cell rejected, including own oldest mark',
    fn: () => {
      const g = started()
      for (const [p, c] of [['a', 1], ['b', 5], ['a', 2], ['b', 9], ['a', 4], ['b', 3]]) mv(g, p, c)
      assert.deepEqual(mv(g, 'a', 1), [], 'own oldest cell is occupied')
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
    name: 'ttt: 30-move cap ends in a draw',
    fn: () => {
      const g = started()
      // Cycle moves that never line up: x toggles 1,2,4,... use scripted safe sequence.
      // x cells: 1,2,6,7 repeating pattern avoiding lines; o: 3,4,8,9.
      const seq = [1, 3, 2, 4, 6, 8, 7, 9]
      let last
      let i = 0
      while (g.state === 'playing') {
        const mover = i % 2 === 0 ? 'a' : 'b'
        const free = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((c) => !g.marks.x.includes(c) && !g.marks.o.includes(c))
        // choose a free cell that does not complete a line for the mover
        let done = false
        for (const c of free) {
          const mk = mover === 'a' ? 'x' : 'o'
          const nxt = applyMove(g.marks, mk, c)[mk]
          if (!LINES_OK(nxt)) { last = mv(g, mover, c); done = true; break }
        }
        assert.ok(done, 'a non-winning move exists')
        i++
        assert.ok(i <= MOVE_CAP)
      }
      assert.equal(i, MOVE_CAP)
      assert.equal(last[0].type, 'ttt_over')
      assert.equal(last[0].reason, 'cap')
      assert.equal(last[0].winner, null)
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
    name: 'ttt bot: win lookahead uses rolling removal',
    fn: () => {
      // x holds 1,2,8 (full). Playing 3 drops 1 -> 2,3,8 no line; playing 9 drops 1 -> 2,8,9 no; but 5 drops 1 -> 2,5,8 column win.
      assert.equal(botPick({ x: [1, 2, 8], o: [3, 4, 9] }, 'x', () => 0), 5)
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
]

function LINES_OK(cells) {
  return [[1, 2, 3], [4, 5, 6], [7, 8, 9], [1, 4, 7], [2, 5, 8], [3, 6, 9], [1, 5, 9], [3, 5, 7]].some((l) => l.every((c) => cells.includes(c)))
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
