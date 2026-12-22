// Spelling bee: 30s registration, then knockout turns. A miss eliminates at the
// end of the round, unless everyone in that round missed. Pure and synchronous:
// the caller fetches words/audio and reports back via setWord()/clipSent().
// No Date.now(), no Math.random(): time via `now`, randomness via `random`.
// Not persisted: a restart drops a running game.
import { shuffle } from './bank.js'

export const REGISTRATION_MS = 30_000
export const TURN_MS = 30_000
export const MAX_ENTRANTS = 16
export const MAX_STALL_ROUNDS = 10
export const LEVELS = ['easy', 'medium', 'hard']
export const TOUGH_CHANCE = 1 / 3

// British/American stems, swapped either way inside the target word.
const VARIANTS = [
  ['colour', 'color'], ['favour', 'favor'], ['honour', 'honor'], ['humour', 'humor'],
  ['labour', 'labor'], ['neighbour', 'neighbor'], ['flavour', 'flavor'], ['harbour', 'harbor'],
  ['rumour', 'rumor'], ['vapour', 'vapor'], ['behaviour', 'behavior'], ['odour', 'odor'],
  ['armour', 'armor'], ['vigour', 'vigor'], ['valour', 'valor'], ['splendour', 'splendor'],
  ['centre', 'center'], ['theatre', 'theater'], ['fibre', 'fiber'], ['litre', 'liter'],
  ['metre', 'meter'], ['sombre', 'somber'], ['meagre', 'meager'], ['spectre', 'specter'],
  ['organis', 'organiz'], ['realis', 'realiz'], ['recognis', 'recogniz'], ['apologis', 'apologiz'],
  ['civilis', 'civiliz'], ['analys', 'analyz'], ['paralys', 'paralyz'], ['defence', 'defense'],
  ['offence', 'offense'], ['pretence', 'pretense'], ['licence', 'license'], ['practise', 'practice'],
  ['catalogue', 'catalog'], ['dialogue', 'dialog'], ['grey', 'gray'], ['jewellery', 'jewelry'],
  ['pyjama', 'pajama'], ['travelled', 'traveled'], ['travelling', 'traveling'], ['traveller', 'traveler'],
  ['cancelled', 'canceled'], ['marvellous', 'marvelous'], ['mould', 'mold'], ['plough', 'plow'],
  ['programme', 'program'], ['aluminium', 'aluminum'], ['sceptic', 'skeptic'], ['enrol', 'enroll'],
]

export function isCorrectSpelling(word, attempt) {
  if (attempt === word) return true
  return VARIANTS.some(([a, b]) =>
    [[a, b], [b, a]].some(([from, to]) => word.includes(from) && word.replace(from, to) === attempt))
}

export function createSpellingBee({ now = 0, random = Math.random, registrationMs = REGISTRATION_MS, turnMs = TURN_MS } = {}) {
  let state = 'registering'   // registering | playing | over
  const players = []
  const registrationDeadline = now + registrationMs
  let opened = false
  let alive = []
  let round = 0
  let tough = false           // this round draws from the tough pool
  let nextTough = false       // decided a round early, so the caller can prefetch
  let queue = []              // players still to go this round
  let missed = []             // missed this round
  let player = null
  let word = null             // null while the caller is fetching it
  let deadline = null         // null until the clip was sent
  let turnId = 0
  let stall = 0               // consecutive hard rounds with no elimination

  const levelOf = (r) => LEVELS[Math.min(r, LEVELS.length) - 1]

  function newTurn(extra = {}) {
    turnId++
    word = null
    deadline = null
    return [{ type: 'spell_turn', player, round, level: levelOf(round), tough, alive: alive.length, turnId, ...extra }]
  }

  function nextTurn() {
    player = queue.shift()
    return newTurn()
  }

  function startRound() {
    round++
    tough = nextTough         // round 1 is never tough
    nextTough = random() < TOUGH_CHANCE
    queue = [...alive]
    missed = []
    return nextTurn()
  }

  function over(event) {
    state = 'over'
    turnId++ // anything in flight is now stale
    return [event]
  }

  function endRound() {
    const events = []
    const out = missed.length === alive.length ? [] : missed
    if (missed.length > 0) events.push({ type: 'spell_round_end', out: [...out] })
    alive = alive.filter((p) => !out.includes(p))
    if (alive.length === 1) return [...events, ...over({ type: 'spell_champion', player: alive[0], rounds: round })]
    stall = out.length === 0 && levelOf(round) === 'hard' ? stall + 1 : 0
    if (stall >= MAX_STALL_ROUNDS) return [...events, ...over({ type: 'spell_terminated', reason: 'stalemate' })]
    return [...events, ...startRound()]
  }

  function resolve(type) {
    if (type !== 'spell_correct') missed.push(player)
    const event = { type, player, word }
    return [event, ...(queue.length ? nextTurn() : endRound())]
  }

  return {
    get state() { return state },
    get players() { return [...players] },
    get turnId() { return turnId },
    get player() { return player },
    get word() { return word },
    get tough() { return tough },
    // Level the NEXT turn will most likely need, for prefetching.
    get nextLevel() { return levelOf(queue.length ? round : round + 1) },
    get nextTough() { return queue.length ? tough : nextTough },

    tick(at) {
      if (state === 'registering') {
        if (!opened) {
          opened = true
          return [{ type: 'spell_registration_open' }]
        }
        if (at < registrationDeadline) return []
        if (players.length < 2) return over({ type: 'spell_terminated', reason: 'no_opponent' })
        state = 'playing'
        alive = shuffle(players, random)
        return [{ type: 'spell_start', players: [...alive] }, ...startRound()]
      }
      if (state === 'playing' && deadline !== null && at >= deadline) return resolve('spell_timeout')
      return []
    },

    join(who) {
      if (state !== 'registering' || players.includes(who)) return []
      if (players.length >= MAX_ENTRANTS) return [{ type: 'spell_full', player: who }]
      players.push(who)
      return [{ type: 'spell_joined', player: who, count: players.length }]
    },

    setWord(id, w) {
      if (state !== 'playing' || id !== turnId || word !== null) return false
      word = w
      return true
    },

    // The 30s clock starts here, not when the turn is announced.
    clipSent(id, at) {
      if (state !== 'playing' || id !== turnId || word === null || deadline !== null) return false
      deadline = at + turnMs
      return true
    },

    // Same player, different word. `announce` re-posts the turn message.
    replaceWord({ announce = false } = {}) {
      if (state !== 'playing') return []
      const events = newTurn({ replaced: true })
      return announce ? events : []
    },

    submit(who, text, at) {
      if (state !== 'playing' || who !== player || deadline === null || at >= deadline) return []
      const attempt = text.trim().toLowerCase()
      if (!attempt || /\s/.test(attempt)) return [] // chat, not an attempt
      return resolve(isCorrectSpelling(word, attempt) ? 'spell_correct' : 'spell_wrong')
    },

    abort(reason) {
      return state === 'over' ? [] : over({ type: 'spell_terminated', reason })
    },

    end() {
      return this.abort('ended')
    },
  }
}
