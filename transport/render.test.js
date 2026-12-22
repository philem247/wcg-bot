import assert from 'node:assert/strict'

// config.js throws if PHONE_NUMBER is missing; set env before any import that touches it.
process.env.PHONE_NUMBER = '1234567890'
process.env.PREFIX = '/'

const { render } = await import('./render.js')

const P1 = '111111111@s.whatsapp.net'
const P2 = '222222222@s.whatsapp.net'
const P3 = '333333333@s.whatsapp.net'

const tests = [
  {
    name: 'lobby_open: verbatim "starting" string, mode substituted, no mentions',
    fn: () => {
      const r = render({ type: 'lobby_open', deadline: 60_000, mode: 'easy', gameType: 'chain' })
      assert.equal(r.text, '🎮 Game starting...\n👥 Need 2 or more players\n⏳ You have 60 seconds to join ⏳\n🧩 Mode easy')
      assert.deepEqual(r.mentions, [])
    },
  },
  {
    name: 'joined: verbatim "joined" string, @digits, no double @',
    fn: () => {
      const r = render({ type: 'joined', player: P1, count: 2 })
      assert.equal(r.text, '@111111111 joined 👏')
      assert.deepEqual(r.mentions, [P1])
    },
  },
  {
    name: 'lobby_reminder: includes secondsLeft, mode line, and players_count suffix',
    fn: () => {
      const r = render({ type: 'lobby_reminder', secondsLeft: 30, count: 2, mode: 'hard' })
      assert.equal(r.text, '🎮 Game starts in 30 seconds ⏳\nType *join* to play 🙋‍♂️🙋‍♀️\n🧩 Mode hard\n\n👥 2 players joined.')
    },
  },
  {
    name: 'terminated: verbatim string',
    fn: () => {
      const r = render({ type: 'terminated', reason: 'not_enough_players' })
      assert.equal(r.text, '_Not enough players to start. Game terminated._')
    },
  },
  {
    name: 'game_start: returns null (upstream omits this message)',
    fn: () => {
      const r = render({ type: 'game_start', players: [P1, P2] })
      assert.equal(r, null)
    },
  },
  {
    name: 'turn_info: verbatim string, letter present',
    fn: () => {
      const r = render({
        type: 'turn',
        player: P1,
        next: P2,
        letter: 'e',
        minLength: 4,
        seconds: 30,
        alive: 3,
        total: 4,
        totalWords: 12,
        deadline: 999,
      })
      assert.equal(
        r.text,
        '🎲Turn : @111111111\n🙌Next : @222222222\n🆎Starts with E (at least 4 letters)\n🏆Players left : 3/4\n⏳ You have *30* seconds to reply\n📝Total words : 12'
      )
      assert.deepEqual(r.mentions, [P1, P2])
    },
  },
  {
    name: 'turn_info: null letter renders "?" not an invented sentence',
    fn: () => {
      const r = render({ type: 'turn', player: P1, next: P2, letter: null, minLength: 3, seconds: 40, alive: 2, total: 2, totalWords: 0, deadline: 0 })
      assert(r.text.includes('Starts with ? (at least 3 letters)'))
    },
  },
  {
    name: 'accepted: returns null (noise reduction, see comment in render.js)',
    fn: () => {
      const r = render({ type: 'accepted', player: P1, word: 'apple' })
      assert.equal(r, null)
    },
  },
  {
    name: 'rejected: already_used verbatim, quoted reply, no mentions',
    fn: () => {
      const r = render({ type: 'rejected', player: P1, word: 'apple', reason: 'already_used' })
      assert.equal(r.text, '_This word is already used!_')
      assert.equal(r.quote, true)
      assert.deepEqual(r.mentions, [])
    },
  },
  {
    name: 'rejected: not_starting_with verbatim with word + required letter',
    fn: () => {
      const r = render({ type: 'rejected', player: P1, word: 'zzz', reason: 'not_starting_with', letter: 'e', minLength: 4 })
      assert.equal(r.text, '_zzz is not starting with_ E')
      assert.equal(r.quote, true)
    },
  },
  {
    name: 'rejected: length_limit verbatim with minLength',
    fn: () => {
      const r = render({ type: 'rejected', player: P1, word: 'a', reason: 'length_limit', letter: 'e', minLength: 5 })
      assert.equal(r.text, '_This word is below 5 length_')
    },
  },
  {
    name: 'rejected: not_in_list verbatim, no /addword hint',
    fn: () => {
      const r = render({ type: 'rejected', player: P1, word: 'zzz', reason: 'not_in_list' })
      assert.equal(r.text, '_This word is not in my list_')
      assert(!r.text.includes('/addword'))
      assert(!r.text.toLowerCase().includes("haven't lost your turn"))
    },
  },
  {
    name: 'rejected: all reason strings produce distinct non-empty text',
    fn: () => {
      const reasons = ['already_used', 'not_starting_with', 'length_limit', 'not_in_list']
      const texts = new Set()
      for (const reason of reasons) {
        const r = render({ type: 'rejected', player: P1, word: 'x', reason, letter: 'x', minLength: 3 })
        assert(typeof r.text === 'string' && r.text.length > 0)
        texts.add(r.text)
      }
      assert.equal(texts.size, reasons.length)
    },
  },
  {
    name: 'ramp: renders null — deleted, redundant with the next turn_info',
    fn: () => {
      const r = render({ type: 'ramp', round: 4, minLength: 5, seconds: 20 })
      assert.equal(r, null)
    },
  },
  {
    name: 'eliminated: verbatim "timeout" string, mentions player',
    fn: () => {
      const r = render({ type: 'eliminated', player: P1, reason: 'timeout' })
      assert.equal(r.text, 'Time out @111111111! You are out! 🚫')
      assert.deepEqual(r.mentions, [P1])
    },
  },
  {
    name: 'winner: verbatim string, HH:MM:SS elapsed, longest word length in {3}',
    fn: () => {
      const r = render({ type: 'winner', player: P1, totalWords: 9, longestWord: 'extraordinary', longestBy: P2, elapsedMs: (7 * 60 + 19) * 1000 })
      assert.equal(
        r.text,
        '@111111111 won the game 🏆\nWords : *9*\nLongest word : *extraordinary (13)* by @222222222 📚\nTime : *00:07:19* ⏱️'
      )
      assert.deepEqual(r.mentions, [P1, P2])
    },
  },
  {
    name: 'winner: elapsed under a minute still zero-pads H and M',
    fn: () => {
      const r = render({ type: 'winner', player: P1, totalWords: 1, longestWord: 'cat', longestBy: P1, elapsedMs: 45_000 })
      assert(r.text.includes('*00:00:45*'))
    },
  },
  {
    name: 'queued: mentions the player',
    fn: () => {
      const r = render({ type: 'queued', player: P1 })
      assert.deepEqual(r.mentions, [P1])
    },
  },
  {
    name: 'ended: verbatim "game_ends" string',
    fn: () => {
      const a = render({ type: 'ended', reason: 'manual' })
      const b = render({ type: 'ended', reason: 'no_players' })
      assert.equal(a.text, 'Game Ends')
      assert.equal(b.text, 'Game Ends')
    },
  },
  {
    name: 'unknown event type returns null',
    fn: () => {
      const r = render({ type: 'nonsense' })
      assert.equal(r, null)
    },
  },
  {
    name: 'trivia_question: renders header, question, stacked options, no mentions',
    fn: () => {
      const out = render({
        type: 'trivia_question', index: 1, total: 10, category: 'general',
        question: 'Capital of France?', clockSeconds: 20, endsAt: 15000,
        options: [
          { letter: 'A', text: 'Paris' }, { letter: 'B', text: 'Rome' },
          { letter: 'C', text: 'Madrid' }, { letter: 'D', text: 'Berlin' },
        ],
      })
      assert.ok(out.text.includes('*Q1/10*'))
      assert.ok(out.text.includes('*Capital of France?*'))
      assert.ok(out.text.includes('*A)*  Paris'))
      assert.ok(out.text.includes('*D)*  Berlin'))
      assert.ok(!out.text.includes('━'), 'question message carries no result block')
      assert.deepEqual(out.mentions, [])
    },
  },
  {
    name: 'trivia_answer: correct reveals letter + full answer text and mentions the scorer',
    fn: () => {
      const out = render({
        type: 'trivia_answer', category: 'football', index: 2, total: 10,
        outcome: 'correct', player: '234111@s.whatsapp.net', letter: 'B', answer: 'Lille',
      })
      assert.ok(out.text.startsWith('✅'))
      assert.ok(out.text.includes('@234111'))
      // The letter alone is useless — you would have to scroll back to the
      // question to learn what B) was. Both must be present.
      assert.ok(out.text.includes('B)'))
      assert.ok(out.text.includes('Lille'))
      assert.deepEqual(out.mentions, ['234111@s.whatsapp.net'])
    },
  },
  {
    name: 'trivia_answer: timeout reveals the answer and mentions nobody',
    fn: () => {
      const out = render({
        type: 'trivia_answer', category: 'science', index: 3, total: 10,
        outcome: 'timeout', letter: 'C', answer: 'Helium',
      })
      assert.ok(out.text.includes("Time's up!"))
      assert.ok(out.text.includes('C)'))
      assert.ok(out.text.includes('Helium'))
      assert.deepEqual(out.mentions, [], 'no player to mention on a timeout')
    },
  },
  {
    name: 'trivia_answer: is a standalone message — never carries question text',
    fn: () => {
      const out = render({
        type: 'trivia_answer', category: 'general', index: 1, total: 10,
        outcome: 'timeout', letter: 'A', answer: 'Stern',
      })
      assert.ok(!out.text.includes('Reply A, B, C or D'))
      assert.ok(!out.text.includes('Q1/10'))
    },
  },
  {
    name: 'trivia_over: standings are medalled and every player is mentioned',
    fn: () => {
      const out = render({
        type: 'trivia_over', category: 'general', total: 10,
        standings: [
          { player: '1@s.whatsapp.net', score: 5 },
          { player: '2@s.whatsapp.net', score: 3 },
          { player: '3@s.whatsapp.net', score: 2 },
          { player: '4@s.whatsapp.net', score: 1 },
        ],
      })
      assert.ok(out.text.includes('🥇'))
      assert.ok(out.text.includes('🥈'))
      assert.ok(out.text.includes('🥉'))
      assert.ok(out.text.includes('@4'), 'fourth place still listed')
      assert.equal(out.mentions.length, 4)
    },
  },
  {
    name: 'trivia_over: nobody scoring still renders without crashing',
    fn: () => {
      const out = render({ type: 'trivia_over', category: 'general', total: 10, standings: [] })
      assert.ok(out.text.length > 0)
      assert.deepEqual(out.mentions, [])
    },
  },
  {
    name: 'trivia_over: starts straight at the FINAL header, no result block',
    fn: () => {
      const out = render({ type: 'trivia_over', category: 'general', total: 0, standings: [] })
      assert.ok(!out.text.includes('✅'))
      assert.ok(!out.text.includes('⏱ *Time!*'))
      assert.ok(out.text.startsWith('🏁 *FINAL*'))
    },
  },
  {
    name: 'trivia_terminated renders a stop message',
    fn: () => {
      const out = render({ type: 'trivia_terminated' })
      assert.ok(out.text.length > 0)
      assert.deepEqual(out.mentions, [])
    },
  },
  {
    name: 'careerpath_reveal: header, growing club list, prompt, no mentions',
    fn: () => {
      const out = render({
        type: 'careerpath_reveal', round: 1, totalRounds: 8, revealSeconds: 20,
        clubs: ['Le Havre', 'Monaco'],
      })
      assert.ok(out.text.includes('*Round 1/8*'))
      assert.ok(out.text.includes('⏱ *20s*'))
      assert.ok(out.text.includes('Club 1: Le Havre → Club 2: Monaco'))
      assert.ok(out.text.includes("Type the player's name to guess!"))
      assert.deepEqual(out.mentions, [])
    },
  },
  {
    name: 'careerpath_correct: mentions the scorer and shows the full club path',
    fn: () => {
      const out = render({
        type: 'careerpath_correct', player: P1, answer: 'Kylian Mbappé',
        clubs: ['Le Havre', 'Monaco', 'PSG', 'Real Madrid'], round: 1, totalRounds: 8, points: 5,
      })
      assert.ok(out.text.startsWith('✅'))
      assert.ok(out.text.includes('@111111111'))
      assert.ok(out.text.includes('Kylian Mbappé'))
      assert.ok(out.text.includes('Le Havre → Monaco → PSG → Real Madrid'))
      assert.ok(out.text.includes('+5 pts'))
      assert.deepEqual(out.mentions, [P1])
    },
  },
  {
    name: 'careerpath_timeout: reveals the answer and mentions nobody',
    fn: () => {
      const out = render({
        type: 'careerpath_timeout', answer: 'Kylian Mbappé',
        clubs: ['Le Havre', 'Monaco'], round: 1, totalRounds: 8,
      })
      assert.ok(out.text.startsWith('❌'))
      assert.ok(out.text.includes('Kylian Mbappé'))
      assert.ok(out.text.includes('Le Havre → Monaco'))
      assert.deepEqual(out.mentions, [])
    },
  },
  {
    name: 'careerpath_over: standings are medalled and every player is mentioned',
    fn: () => {
      const out = render({
        type: 'careerpath_over', totalRounds: 8,
        standings: [{ player: P1, score: 3 }, { player: P2, score: 1 }],
      })
      assert.ok(out.text.startsWith('🏁 *FINAL*'))
      assert.ok(out.text.includes('🥇'))
      assert.equal(out.mentions.length, 2)
    },
  },
  {
    name: 'careerpath_over: nobody scoring still renders without crashing',
    fn: () => {
      const out = render({ type: 'careerpath_over', totalRounds: 8, standings: [] })
      assert.ok(out.text.length > 0)
      assert.deepEqual(out.mentions, [])
    },
  },
  {
    name: 'careerpath_terminated renders a stop message',
    fn: () => {
      const out = render({ type: 'careerpath_terminated' })
      assert.equal(out.text, 'Career Path stopped.')
      assert.deepEqual(out.mentions, [])
    },
  },
  {
    name: 'tournament_bracket_ready: byes get their own labeled block, matches are numbered',
    fn: () => {
      const out = render({
        type: 'tournament_bracket_ready',
        players: [P1, P2, '3@s.whatsapp.net', '4@s.whatsapp.net', '5@s.whatsapp.net', '6@s.whatsapp.net'],
        byes: ['5@s.whatsapp.net', '6@s.whatsapp.net'],
        matches: [{ p1: P1, p2: P2 }, { p1: '3@s.whatsapp.net', p2: '4@s.whatsapp.net' }],
        totalRounds: 3,
      })
      assert.ok(out.text.includes('6 players, 3 rounds'))
      assert.ok(out.text.includes('_Byes (advance to round 2):_'))
      assert.ok(out.text.includes('▸ @5'))
      assert.ok(out.text.includes('▸ @6'))
      assert.ok(out.text.includes('*Round 1 matches:*'))
      assert.ok(out.text.includes('1. @111111111  🆚  @222222222'))
      assert.ok(out.text.includes('2. @3  🆚  @4'))
      assert.ok(out.text.includes('/tourney next'))
      assert.deepEqual(out.mentions, ['5@s.whatsapp.net', '6@s.whatsapp.net', P1, P2, '3@s.whatsapp.net', '4@s.whatsapp.net'])
    },
  },
  {
    name: 'tournament_bracket_ready: no byes omits the byes block entirely',
    fn: () => {
      const out = render({
        type: 'tournament_bracket_ready',
        players: [P1, P2],
        byes: [],
        matches: [{ p1: P1, p2: P2 }],
        totalRounds: 1,
      })
      assert.ok(!out.text.includes('Byes'))
      assert.ok(out.text.includes('1. @111111111  🆚  @222222222'))
    },
  },
  {
    name: 'tournament_question_result: shows the correct answer, the winner, and the running score',
    fn: () => {
      const out = render({
        type: 'tournament_question_result', index: 3, total: 10,
        correctLetter: 'B', correctAnswer: 'Lille',
        p1: P1, p2: P2, winner: P1, sd: false,
        scoreP1: 2, scoreP2: 1,
      })
      assert.ok(out.text.includes('Q3/10'))
      assert.ok(out.text.includes('B) Lille'))
      assert.ok(out.text.includes('✅ @111111111'))
      assert.ok(out.text.includes('▫️ @222222222'))
      assert.ok(out.text.includes('Score: 2 - 1'))
      assert.deepEqual(out.mentions, [P1, P2])
    },
  },
  {
    name: 'tournament_question_result: nobody answering in time shows no winner',
    fn: () => {
      const out = render({
        type: 'tournament_question_result', index: 1, total: 10,
        correctLetter: 'A', correctAnswer: 'Paris',
        p1: P1, p2: P2, winner: null, sd: false,
        scoreP1: 0, scoreP2: 0,
      })
      assert.ok(out.text.includes('▫️ @111111111'))
      assert.ok(out.text.includes('▫️ @222222222'))
      assert.ok(out.text.includes('Score: 0 - 0'))
    },
  },
  {
    name: 'tournament_question_result: the Score line is suppressed during sudden death',
    fn: () => {
      const out = render({
        type: 'tournament_question_result', index: 1, total: 1,
        correctLetter: 'A', correctAnswer: 'Paris',
        p1: P1, p2: P2, winner: P1, sd: true,
        scoreP1: 0, scoreP2: 0,
      })
      assert.ok(!out.text.includes('Score:'), 'sudden death is single-question winner-take-all — no running score to show')
    },
  },
  {
    name: 'concentration_eliminated: wrong answer mentions the player and shows their answer',
    fn: () => {
      const r = render({ type: 'concentration_eliminated', player: P1, reason: 'wrong', answer: 'Purple' })
      assert.match(r.text, /Purple/)
      assert.deepEqual(r.mentions, [P1])
    },
  },
  {
    name: 'concentration_over: lists standings in order with medals',
    fn: () => {
      const r = render({
        type: 'concentration_over',
        winner: P1,
        standings: [{ player: P1 }, { player: P2 }, { player: '333333333@s.whatsapp.net' }],
      })
      assert.match(r.text, /🥇/)
      assert.deepEqual(r.mentions, [P1, P2, '333333333@s.whatsapp.net'])
    },
  },
  {
    name: 'ttt_move: plain board (free digit, cross, circle), no faded symbols or "Fading next" line, mover mentioned',
    fn: () => {
      const cells = Array(9).fill(null)
      for (const c of [1, 2, 4]) cells[c - 1] = 'x'
      for (const c of [5, 9]) cells[c - 1] = 'o'
      const ev = { type: 'ttt_move', cells, players: { x: P1, o: P2 }, mover: P2, mark: 'o', moves: 5 }
      const r = render(ev)
      assert.equal(r.text, '*TicTacToe*\n❌ ❌ 3️⃣\n❌ ⭕ 6️⃣\n7️⃣ 8️⃣ ⭕\nYour move, @222222222 (⭕) - send 1-9')
      assert.doesNotMatch(r.text, /✖️|🔘|Fading/)
      assert.deepEqual(r.mentions, [P2])
      const none = render({ type: 'ttt_move', cells: Array(9).fill(null), players: { x: P1, o: P2 }, mover: P1, mark: 'x', moves: 0 })
      assert.match(none.text, /1️⃣ 2️⃣ 3️⃣/)
    },
  },
  {
    name: 'ttt_over: won final board shows normal marks (winner oldest mark not faded); win, timeout; bot named not mentioned; terminated texts',
    fn: () => {
      const cells = ['x', 'x', 'x', 'o', 'o', null, null, null, null]
      const base = { cells, players: { x: P1, o: 'bot' }, moves: 5 }
      const win = render({ type: 'ttt_over', ...base, winner: P1, loser: 'bot', reason: 'line' })
      assert.match(win.text, /@111111111 wins/)
      assert.match(win.text, /❌ ❌ ❌\n⭕ ⭕ 6️⃣/)
      assert.doesNotMatch(win.text, /✖️|🔘/)
      assert.deepEqual(win.mentions, [P1])
      const to = render({ type: 'ttt_over', ...base, winner: 'bot', loser: P1, reason: 'timeout' })
      assert.match(to.text, /ran out of time. the bot wins/)
      assert.deepEqual(to.mentions, [P1])
      assert.match(render({ type: 'ttt_terminated', reason: 'no_opponent' }).text, /not enough players/)
      assert.match(render({ type: 'ttt_terminated', reason: 'ended' }).text, /stopped/)
    },
  },
  {
    name: 'ttt sudden death render: draw announcement with question and options, then each outcome',
    fn: () => {
      const cells = ['x', 'o', 'x', 'x', 'o', 'o', 'o', 'x', 'x']
      const base = { cells, players: { x: P1, o: P2 }, moves: 9 }
      const sd = render({ type: 'ttt_sudden_death', ...base, seconds: 20, question: 'Capital of France?', options: [{ letter: 'A', text: 'Rome' }, { letter: 'B', text: 'Paris' }, { letter: 'C', text: 'Madrid' }, { letter: 'D', text: 'Berlin' }] })
      assert.match(sd.text, /It's a draw! Sudden death: first correct answer wins/)
      assert.match(sd.text, /20s/)
      assert.match(sd.text, /\*Capital of France\?\*/)
      assert.match(sd.text, /\*B\)\*  Paris/)
      assert.match(sd.text, /reply A, B, C or D/i)
      assert.doesNotMatch(sd.text, /1️⃣|2️⃣/, 'full board has no free cells')
      assert.deepEqual(sd.mentions, [P1, P2])
      const ans = { answer: 'Paris', letter: 'B' }
      const ok = render({ type: 'ttt_over', ...base, winner: P2, loser: P1, reason: 'sudden_correct', ...ans })
      assert.match(ok.text, /@222222222 got it first and wins!.*B\) Paris/)
      const bad = render({ type: 'ttt_over', ...base, winner: P2, loser: P1, reason: 'sudden_wrong', ...ans })
      assert.match(bad.text, /Wrong answer! @111111111 loses, @222222222 wins!/)
      const coin = render({ type: 'ttt_over', ...base, winner: P1, loser: P2, reason: 'coin_flip', ...ans })
      assert.match(coin.text, /🪙.*Coin flip: @111111111 wins/)
      const bot = render({ type: 'ttt_over', ...base, players: { x: P1, o: 'bot' }, winner: 'bot', loser: P1, reason: 'sudden_timeout_bot', ...ans })
      assert.match(bot.text, /No answer in time. the bot wins/)
      assert.deepEqual(bot.mentions, [])
      const botQ = render({ type: 'ttt_sudden_death', ...base, vsBot: true, seconds: 20, question: 'Q?', options: [{ letter: 'A', text: 'x' }] })
      assert.deepEqual(botQ.mentions, [])
    },
  },
  {
    name: 'ttt tournament render: registration, joined, full, bracket with byes, match start, advance, champion',
    fn: () => {
      const reg = render({ type: 'ttt_t_registration_open', seconds: 30, deadline: 1 })
      assert.match(reg.text, /\*join\* \(30s, up to 16 players\)/)
      assert.match(reg.text, /45s per move\.\n\n🤝 Draw\? A trivia question breaks the tie/)
      const board = { cells: Array(9).fill(null), mover: P1, mark: 'x' }
      assert.match(render({ type: 'ttt_start', ...board, players: { x: P1, o: 'bot' }, vsBot: true }).text, /Draw\? Answer a trivia question to win/)
      assert.doesNotMatch(render({ type: 'ttt_move', ...board, players: { x: P1, o: 'bot' }, vsBot: true }).text, /Draw\?/)
      assert.doesNotMatch(render({ type: 'ttt_start', ...board, players: { x: P1, o: P2 }, vsBot: false }).text, /Draw\?/)
      assert.match(render({ type: 'spell_turn', player: P1, round: 2, tough: true }).text, /🔥 tough round/)
      assert.equal(render({ type: 'spell_registration_open' }).text, "🐝 *SPELLING BEE*\nType *join* (30s, 2 to 16 players).\n\nOn your turn, listen and spell the word. One try, 30s. Your first one-word message counts. Miss and you're out. Last speller wins 🏆")
      assert.deepEqual(render({ type: 'ttt_t_joined', player: P1, count: 3 }).mentions, [P1])
      assert.match(render({ type: 'ttt_t_joined', player: P1, count: 3 }).text, /3 joined/)
      assert.match(render({ type: 'ttt_t_full', player: P2 }).text, /full/)
      const br = render({ type: 'ttt_t_bracket', players: [P1, P2, P3], byes: [P3], matches: [{ p1: P1, p2: P2 }], totalRounds: 2, delaySeconds: 10 })
      assert.match(br.text, /3 players, 2 rounds/)
      assert.match(br.text, /Byes/)
      assert.match(br.text, /in 10s/)
      assert.deepEqual(br.mentions, [P3, P1, P2])
      const ms = render({ type: 'ttt_t_match_start', p1: P1, p2: P2, round: 1, totalRounds: 2, first: P2 })
      assert.match(ms.text, /ROUND 1\/2/)
      assert.match(ms.text, /@222222222 moves first/)
      assert.doesNotMatch(ms.text, /REPLAY|3 marks/)
      assert.match(render({ type: 'ttt_t_advance', winner: P1, round: 1, final: false }).text, /@111111111 advances/)
      assert.equal(render({ type: 'ttt_t_advance', winner: P1, round: 2, final: true }), null)
      const ch = render({ type: 'ttt_t_champion', player: P1, rounds: 2 })
      assert.match(ch.text, /CHAMPION/)
      assert.deepEqual(ch.mentions, [P1])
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
    console.error(`✗ ${test.name}: ${e.message}`)
    failed++
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
