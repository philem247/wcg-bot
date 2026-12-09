// Classic TicTacToe: three in a row wins, marks never vanish. A full board
// with no line goes to a trivia sudden death (first correct answer wins, a
// wrong answer loses, silence for SUDDEN_DEATH_SECONDS is a coin flip).
// Pure logic: time arrives via `now`/`at`, randomness via `random`, the
// question via `pickQuestion()`. Same contract as engine/scramble.js.
import { shuffle } from './bank.js'
import { LETTERS, parseAnswer } from './trivia.js'

export const MOVE_SECONDS = 45
export const SUDDEN_DEATH_SECONDS = 20
export const BOT_DELAY_MS = 1500
export const BOT = 'bot'

const LINES = [[1, 2, 3], [4, 5, 6], [7, 8, 9], [1, 4, 7], [2, 5, 8], [3, 6, 9], [1, 5, 9], [3, 5, 7]]

// marks = { x: [cells], o: [...] }. Pure; returns the new marks or null when
// the cell is taken.
export function applyMove(marks, mark, cell) {
  if (marks.x.includes(cell) || marks.o.includes(cell)) return null
  return { ...marks, [mark]: [...marks[mark], cell] }
}

export function hasLine(cells) {
  return LINES.some((l) => l.every((c) => cells.includes(c)))
}

// Easy bot: win now, else block the opponent's immediate win, else random.
export function botPick(marks, mark, random) {
  const opp = mark === 'x' ? 'o' : 'x'
  const free = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((c) => !marks.x.includes(c) && !marks.o.includes(c))
  const win = free.find((c) => hasLine([...marks[mark], c]))
  if (win !== undefined) return win
  const block = free.find((c) => hasLine([...marks[opp], c]))
  if (block !== undefined) return block
  return free[Math.floor(random() * free.length)]
}

// A match starts directly in the playing state with two given players; `first`
// (optional) moves first as the cross, else `random` picks. Call start() to
// emit the opening board. No lobby: the router/tournament decides who plays.
// pickQuestion() returns a bank question { id, q, correct, wrong } or nothing
// (then a draw is settled by coin flip).
export function createTicTacToeGame({ players: pair, first = null, now = 0, random = Math.random, pickQuestion = null }) {
  const x = first ?? (random() < 0.5 ? pair[0] : pair[1])
  let state = 'playing'        // 'playing' | 'over'
  let marks = { x: [], o: [] }
  const players = { x, o: x === pair[0] ? pair[1] : pair[0] }
  let mover = null             // set by start()
  let moves = 0
  let deadline = 0
  let botAt = 0
  let sudden = null            // { options, correctLetter, correctText, deadline } while in sudden death

  const markOf = (p) => (players.x === p ? 'x' : 'o')
  const vsBot = () => players.x === BOT || players.o === BOT
  const other = (p) => (p === players.x ? players.o : players.x)

  function view() {
    const cells = Array(9).fill(null)
    for (const m of ['x', 'o']) for (const c of marks[m]) cells[c - 1] = m
    return { cells, players: { ...players }, mover, mark: mover ? markOf(mover) : null, moves, vsBot: vsBot() }
  }

  function over(extra) {
    state = 'over'
    return [{ type: 'ttt_over', ...view(), mover: null, mark: null, ...extra }]
  }

  const win = (winner, reason, extra) => over({ winner, loser: other(winner), reason, ...extra })

  function coinFlip() {
    return win(random() < 0.5 ? pair[0] : pair[1], 'coin_flip')
  }

  function nextTurn(at, type, extra) {
    deadline = at + MOVE_SECONDS * 1000
    botAt = at + BOT_DELAY_MS
    return [{ type, ...view(), ...extra }]
  }

  function suddenDeath(at) {
    const q = pickQuestion?.()
    if (!q) return coinFlip()
    const texts = shuffle([q.correct, ...q.wrong], random)
    const options = texts.map((text, i) => ({ letter: LETTERS[i], text }))
    sudden = { options, correctLetter: LETTERS[texts.indexOf(q.correct)], correctText: q.correct, deadline: at + SUDDEN_DEATH_SECONDS * 1000 }
    mover = null
    return [{ type: 'ttt_sudden_death', ...view(), question: q.q, options, seconds: SUDDEN_DEATH_SECONDS, id: q.id }]
  }

  const answerInfo = () => ({ letter: sudden.correctLetter, answer: sudden.correctText })

  function play(player, cell, at) {
    const mark = markOf(player)
    const next = applyMove(marks, mark, cell)
    if (!next) return []
    marks = next
    moves++
    if (hasLine(marks[mark])) return win(player, 'line', { lastCell: cell })
    if (moves >= 9) { mover = null; return suddenDeath(at) }
    mover = other(player)
    return nextTurn(at, 'ttt_move', { lastCell: cell })
  }

  function answer(player, text, at) {
    if (at > sudden.deadline || player === BOT || (player !== players.x && player !== players.o)) return []
    const letter = parseAnswer(text)
    if (!letter) return []
    return letter === sudden.correctLetter
      ? win(player, 'sudden_correct', answerInfo())
      : win(other(player), 'sudden_wrong', answerInfo())
  }

  return {
    get state() { return state },
    get marks() { return marks },
    get players() { return players },

    start(at = now) {
      mover = players.x
      return nextTurn(at, 'ttt_start', {})
    },

    // Plain `join` is routed to every game's join(); nothing to join here.
    join() { return [] },

    submit(player, text, at = now) {
      if (state !== 'playing') return []
      if (sudden) return answer(player, text, at)
      if (player !== mover || player === BOT || at > deadline) return []
      const t = String(text ?? '').trim()
      if (!/^[1-9]$/.test(t)) return []
      return play(player, Number(t), at)
    },

    tick(at = now) {
      if (state !== 'playing') return []
      if (sudden) {
        if (at < sudden.deadline) return []
        // Human alone vs the bot: silence loses (no coin flip).
        if (vsBot()) return win(BOT, 'sudden_timeout_bot', answerInfo())
        return win(random() < 0.5 ? pair[0] : pair[1], 'coin_flip', answerInfo())
      }
      if (mover === null) return []
      if (mover === BOT) {
        if (at < botAt) return []
        return play(BOT, botPick(marks, markOf(BOT), random), at)
      }
      if (at >= deadline) return win(other(mover), 'timeout')
      return []
    },

    end() {
      state = 'over'
      return [{ type: 'ttt_terminated', reason: 'ended' }]
    },
  }
}
