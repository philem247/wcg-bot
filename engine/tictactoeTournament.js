// TicTacToe tournament: admin opens registration, players type `join`, then a
// single-elimination bracket (random pairings, byes) runs ONE match at a time,
// each a rolling-marks game from engine/tictactoe.js. Advancing is automatic
// with a pause between matches. Pairing code is a third near-duplicate of
// engine/wordleTournament.js / tournament.js (extract a helper later).
// Not persisted: a restart drops a running tournament.
// No Date.now(), no Math.random(): time via `now`, randomness via `random`.
import { createTicTacToeGame } from './tictactoe.js'
import { shuffle } from './bank.js'

export const REGISTRATION_MS = 30_000
export const MATCH_START_DELAY_MS = 10_000
export const MAX_ENTRANTS = 16

const nextPow2 = (n) => { let p = 1; while (p < n) p *= 2; return p }

export function createTicTacToeTournament({ now = 0, random = Math.random, registrationMs = REGISTRATION_MS }) {
  let state = 'registering'   // registering | awaiting (pause) | playing | over
  const players = []
  const registrationDeadline = now + registrationMs
  let opened = false
  let rounds = []
  let roundIndex = 0
  let totalRounds = 0
  let champion = null
  let inner = null
  let nextAt = 0
  let pending = null          // { fixture, first, replay } for the match starting at nextAt
  let replayed = false        // current fixture already used its one replay

  let current = null          // fixture being played

  function closeRegistration(at) {
    if (players.length < 2) {
      state = 'over'
      return [{ type: 'ttt_terminated', reason: 'no_opponent', count: players.length }]
    }
    const shuffled = shuffle(players, random)
    const n = shuffled.length
    const p = nextPow2(n)
    totalRounds = Math.round(Math.log2(p))
    const fixtures = []
    for (let i = 0; i < p - n; i++) fixtures.push({ type: 'bye', player: shuffled[i] })
    for (let i = p - n; i < n; i += 2) fixtures.push({ type: 'match', p1: shuffled[i], p2: shuffled[i + 1], winner: null })
    rounds = [{ fixtures }]
    schedule(at)
    return [{
      type: 'ttt_t_bracket', players: [...players], totalRounds,
      byes: fixtures.filter((f) => f.type === 'bye').map((f) => f.player),
      matches: fixtures.filter((f) => f.type === 'match').map((f) => ({ p1: f.p1, p2: f.p2 })),
      delaySeconds: MATCH_START_DELAY_MS / 1000,
    }]
  }

  // Queue the first unresolved fixture of the current round after the pause.
  function schedule(at, replayFirst = null) {
    const fixture = rounds[roundIndex].fixtures.find((f) => f.type === 'match' && f.winner === null)
    pending = { fixture, first: replayFirst, replay: replayFirst !== null }
    state = 'awaiting'
    nextAt = at + MATCH_START_DELAY_MS
  }

  function startMatch(at) {
    const { fixture, first, replay } = pending
    pending = null
    current = fixture
    if (!replay) replayed = false
    const f = first ?? (random() < 0.5 ? fixture.p1 : fixture.p2)
    inner = createTicTacToeGame({ players: [fixture.p1, fixture.p2], first: f, now: at, random })
    state = 'playing'
    return [
      { type: 'ttt_t_match_start', p1: fixture.p1, p2: fixture.p2, round: roundIndex + 1, totalRounds, first: f, replay },
      ...inner.start(at),
    ]
  }

  function finish(fixture, winner, at, extra = []) {
    fixture.winner = winner
    inner = null
    current = null
    const rd = rounds[roundIndex].fixtures
    if (rd.some((f) => f.type === 'match' && f.winner === null)) {
      schedule(at)
      return [...extra, { type: 'ttt_t_advance', winner, round: roundIndex + 1, final: false }]
    }
    const next = rd.map((f) => (f.type === 'bye' ? f.player : f.winner))
    if (next.length === 1) {
      champion = next[0]
      state = 'over'
      return [...extra, { type: 'ttt_t_advance', winner, round: roundIndex + 1, final: true },
        { type: 'ttt_t_champion', player: champion, rounds: rounds.length }]
    }
    const fixtures = []
    for (let i = 0; i < next.length; i += 2) fixtures.push({ type: 'match', p1: next[i], p2: next[i + 1], winner: null })
    rounds.push({ fixtures })
    roundIndex++
    schedule(at)
    return [...extra, { type: 'ttt_t_advance', winner, round: roundIndex, final: false }]
  }

  function process(events, at) {
    const out = []
    for (const ev of events) {
      if (ev.type !== 'ttt_over') { out.push(ev); continue }
      const over = { ...ev, tournament: true }
      if (ev.winner) { out.push(...finish(current, ev.winner, at, [over])); continue }
      // Move cap: replay once with the first move swapped, then a coin flip.
      if (!replayed) {
        replayed = true
        const swappedFirst = ev.players.x === current.p1 ? current.p2 : current.p1
        schedule(at, swappedFirst)
        inner = null
        out.push(over, { type: 'ttt_t_replay', first: swappedFirst, delaySeconds: MATCH_START_DELAY_MS / 1000 })
        continue
      }
      const winner = random() < 0.5 ? current.p1 : current.p2
      out.push(...finish(current, winner, at, [over, { type: 'ttt_t_coinflip', winner }]))
    }
    return out
  }

  return {
    get state() { return state },
    get players() { return [...players] },

    tick(at) {
      if (state === 'registering') {
        if (!opened) {
          opened = true
          return [{ type: 'ttt_t_registration_open', seconds: Math.round(registrationMs / 1000), deadline: registrationDeadline }]
        }
        return at < registrationDeadline ? [] : closeRegistration(at)
      }
      if (state === 'awaiting') return at < nextAt ? [] : startMatch(at)
      if (state === 'playing') return process(inner.tick(at), at)
      return []
    },

    join(player) {
      if (state !== 'registering' || players.includes(player)) return []
      if (players.length >= MAX_ENTRANTS) return [{ type: 'ttt_t_full', player }]
      players.push(player)
      return [{ type: 'ttt_t_joined', player, count: players.length }]
    },

    submit(player, text, at) {
      if (state !== 'playing') return []
      return process(inner.submit(player, text, at), at)
    },

    end() {
      if (state === 'over') return []
      state = 'over'
      return [{ type: 'ttt_terminated', reason: 'ended' }]
    },
  }
}
