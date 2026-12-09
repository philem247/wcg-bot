// TicTacToe with rolling marks. Each player holds at most 3 marks; a 4th
// removes their oldest. Pure logic: time arrives via `now`/`at`, randomness
// via `random`. Same contract as engine/scramble.js.
export const MAX_MARKS = 3
export const MOVE_CAP = 30
export const MOVE_SECONDS = 45
export const BOT_DELAY_MS = 1500
export const BOT = 'bot'

const LINES = [[1, 2, 3], [4, 5, 6], [7, 8, 9], [1, 4, 7], [2, 5, 8], [3, 6, 9], [1, 5, 9], [3, 5, 7]]

// marks = { x: [cells, oldest first], o: [...] }. Pure; returns the new marks
// (rolling removal included) or null when the cell is taken. A player's own
// oldest cell counts as taken: the removal happens after the placement.
export function applyMove(marks, mark, cell) {
  if (marks.x.includes(cell) || marks.o.includes(cell)) return null
  const mine = [...marks[mark], cell]
  if (mine.length > MAX_MARKS) mine.shift()
  return { ...marks, [mark]: mine }
}

export function hasLine(cells) {
  return LINES.some((l) => l.every((c) => cells.includes(c)))
}

// Easy bot: win now, else block the opponent's immediate win, else random.
export function botPick(marks, mark, random) {
  const other = mark === 'x' ? 'o' : 'x'
  const free = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((c) => !marks.x.includes(c) && !marks.o.includes(c))
  const win = free.find((c) => hasLine(applyMove(marks, mark, c)[mark]))
  if (win !== undefined) return win
  const block = free.find((c) => hasLine(applyMove(marks, other, c)[other]))
  if (block !== undefined) return block
  return free[Math.floor(random() * free.length)]
}

// A match starts directly in the playing state with two given players; `first`
// (optional) moves first as the cross, else `random` picks. Call start() to
// emit the opening board. No lobby: the router/tournament decides who plays.
export function createTicTacToeGame({ players: pair, first = null, now = 0, random = Math.random }) {
  const x = first ?? (random() < 0.5 ? pair[0] : pair[1])
  let state = 'playing'        // 'playing' | 'over'
  let marks = { x: [], o: [] }
  const players = { x, o: x === pair[0] ? pair[1] : pair[0] }
  let mover = null             // set by start()
  let moves = 0
  let deadline = 0
  let botAt = 0

  const markOf = (p) => (players.x === p ? 'x' : 'o')
  const vsBot = () => players.x === BOT || players.o === BOT

  function view() {
    const cells = Array(9).fill(null)
    for (const m of ['x', 'o']) for (const c of marks[m]) cells[c - 1] = m
    const fading = ['x', 'o'].filter((m) => marks[m].length === MAX_MARKS).map((m) => ({ mark: m, cell: marks[m][0] }))
    return { cells, fading, players: { ...players }, mover, mark: mover ? markOf(mover) : null, moves, vsBot: vsBot() }
  }

  function over(extra) {
    state = 'over'
    return [{ type: 'ttt_over', ...view(), mover: null, mark: null, ...extra }]
  }

  function nextTurn(at, type, extra) {
    deadline = at + MOVE_SECONDS * 1000
    botAt = at + BOT_DELAY_MS
    return [{ type, ...view(), ...extra }]
  }

  function play(player, cell, at) {
    const mark = markOf(player)
    const next = applyMove(marks, mark, cell)
    if (!next) return []
    marks = next
    moves++
    if (hasLine(marks[mark])) return over({ winner: player, loser: mark === 'x' ? players.o : players.x, reason: 'line', lastCell: cell })
    if (moves >= MOVE_CAP) return over({ winner: null, reason: 'cap', lastCell: cell })
    mover = mark === 'x' ? players.o : players.x
    return nextTurn(at, 'ttt_move', { lastCell: cell })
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
      if (state !== 'playing' || player !== mover || player === BOT || at > deadline) return []
      const t = String(text ?? '').trim()
      if (!/^[1-9]$/.test(t)) return []
      return play(player, Number(t), at)
    },

    tick(at = now) {
      if (state !== 'playing' || mover === null) return []
      if (mover === BOT) {
        if (at < botAt) return []
        return play(BOT, botPick(marks, markOf(BOT), random), at)
      }
      if (at >= deadline) {
        const loser = mover
        return over({ winner: loser === players.x ? players.o : players.x, loser, reason: 'timeout' })
      }
      return []
    },

    end() {
      state = 'over'
      return [{ type: 'ttt_terminated', reason: 'ended' }]
    },
  }
}
