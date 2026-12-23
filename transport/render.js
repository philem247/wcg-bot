// Pure event -> WhatsApp text renderer. No side effects, no sending, no wa.js import.
import { toNumber } from './admin.js'
import { LOBBY_WINDOW_MS } from '../engine/modes.js'
import { PREFIX } from '../config.js'

export const RISK_NOTICE = '⚠️ _This bot connects to WhatsApp unofficially, so WhatsApp can restrict or ban its number at any time. Only add it to groups where an admin agrees._'
export const JOIN_WELCOME = `👋 Thanks for adding me. Send ${PREFIX}help to see the games.\n\n${RISK_NOTICE}`

const mention = (jid) => `@${toNumber(jid)}`

// HH:MM:SS, zero-padded (matches upstream `winner` string, e.g. "00:07:19").
function formatElapsed(ms) {
  const totalSec = Math.round(ms / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)}`
}

// `letter`/`minLength` come from the rejected event when the router has enriched it
// (see transport/router.js sendEvents) from the most recent `turn` event for this jid.
// Falls back to '?' if missing rather than inventing a value.
const REJECTION_TEXT = {
  already_used: () => `_This word is already used!_`,
  not_starting_with: (event) => `_${event.word} is not starting with_ ${event.letter ? event.letter.toUpperCase() : '?'}`,
  length_limit: (event) => `_This word is below ${event.minLength ?? '?'} length_`,
  not_in_list: () => `_This word is not in my list_`,
}

const CATEGORY_LABEL = {
  general: '🧠 GENERAL', football: '⚽ FOOTBALL', fpl: '🦁 FPL', sports: '🏅 SPORTS', science: '🔬 SCIENCE',
  tech: '💻 TECH', entertainment: '🎬 ENTERTAINMENT', geography: '🌍 GEOGRAPHY',
  history: '📜 HISTORY', mixed: '🎲 MIXED', anime: '🌸 ANIME', animals: '🐾 ANIMALS',
  videogames: '🎮 VIDEO GAMES', cartoons: '📺 CARTOONS', art: '🎨 ART',
  mythology: '🐉 MYTHOLOGY', vehicles: '🚗 VEHICLES', 'nigerian-music': '🎵 NIGERIAN MUSIC',
  'nigerian-entertainment': '🎥 NIGERIAN ENTERTAINMENT', 'nigerian-history': '🇳🇬 NIGERIAN HISTORY',
  'nigerian-food': '🍛 NIGERIAN FOOD', 'pidgin-english': '🗣️ PIDGIN ENGLISH',
  web3: '⛓️ WEB3 & CRYPTO', bible: '📖 BIBLE', health: '🏥 HEALTH', 'tech-gadgets': '📱 TECH GADGETS',
}
const MEDALS = ['🥇', '🥈', '🥉']

const TTT_FREE = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣']
const TTT_MARK = { x: '❌', o: '⭕' }

// Plain board shared by every ttt event. 'bot' is never a real jid, so it is
// named, not mentioned.
function tttBoard(event) {
  const rows = [0, 1, 2].map((r) => [0, 1, 2].map((c) => {
    const i = r * 3 + c
    const m = event.cells[i]
    return m ? TTT_MARK[m] : TTT_FREE[i]
  }).join(' '))
  return ['*TicTacToe*', ...rows]
}
const tttWho = (p, mentions) => {
  if (p === 'bot') return 'the bot'
  mentions.push(p)
  return mention(p)
}

export function render(event) {
  switch (event.type) {
    case 'lobby_open': {
      const seconds = Math.round(LOBBY_WINDOW_MS / 1000)
      return {
        text: `🎮 Game starting...\n👥 Need 2 or more players\n⏳ You have ${seconds} seconds to join ⏳\n🧩 Mode ${event.mode}`,
        mentions: [],
      }
    }

    case 'joined':
      return { text: `${mention(event.player)} joined 👏`, mentions: [event.player] }

    case 'lobby_reminder':
      return {
        text: `🎮 Game starts in ${event.secondsLeft} seconds ⏳\nType *join* to play 🙋‍♂️🙋‍♀️\n🧩 Mode ${event.mode}\n\n👥 ${event.count} players joined.`,
        mentions: [],
      }

    case 'terminated':
      return { text: `_Not enough players to start. Game terminated._`, mentions: [] }

    case 'game_start':
      // Upstream omits this message; its lobby countdown flows straight into the first turn.
      return null

    case 'turn': {
      const letterPart = event.letter ? event.letter.toUpperCase() : '?'
      return {
        text: `🎲Turn : ${mention(event.player)}\n🙌Next : ${mention(event.next)}\n🆎Starts with ${letterPart} (at least ${event.minLength} letters)\n🏆Players left : ${event.alive}/${event.total}\n⏳ You have *${event.seconds}* seconds to reply\n📝Total words : ${event.totalWords}`,
        mentions: [event.player, event.next],
      }
    }

    case 'accepted':
      // Silent on every accepted word — the following `turn` event already names the
      // next player, letter and clock. A per-word message is pure noise.
      return null

    case 'rejected': {
      const fn = REJECTION_TEXT[event.reason]
      return { text: fn ? fn(event) : event.reason, mentions: [], quote: true }
    }

    case 'ramp':
      // Deleted: the very next turn_info already shows the new minLength/seconds.
      return null

    case 'eliminated':
      return { text: `Time out ${mention(event.player)}! You are out! 🚫`, mentions: [event.player] }

    case 'winner':
      return {
        text: `${mention(event.player)} won the game 🏆\nWords : *${event.totalWords}*\nLongest word : *${event.longestWord} (${event.longestWord.length})* by ${mention(event.longestBy)} 📚\nTime : *${formatElapsed(event.elapsedMs)}* ⏱️`,
        mentions: [event.player, event.longestBy],
      }

    case 'queued':
      return { text: `🕒 ${mention(event.player)} queued for next game.`, mentions: [event.player] }

    case 'ended':
      return { text: `Game Ends`, mentions: [] }

    case 'trivia_answer': {
      const mentions = []
      let text
      if (event.outcome === 'correct') {
        text = `✅ ${mention(event.player)} got it! — *${event.letter}) ${event.answer}*`
        mentions.push(event.player)
      } else {
        text = `⏱ Time's up! — *${event.letter}) ${event.answer}*`
      }
      return { text, mentions }
    }

    case 'trivia_question': {
      const lines = []
      lines.push(`${CATEGORY_LABEL[event.category] ?? event.category}  ·  *Q${event.index}/${event.total}*  ·  ⏱ *${event.clockSeconds}s*`, '')
      lines.push(`*${event.question}*`, '')
      // Stacked, never columns: WhatsApp's proportional font cannot align columns.
      for (const o of event.options) lines.push(`*${o.letter})*  ${o.text}`)
      lines.push('', '_Reply A, B, C or D_')
      return { text: lines.join('\n'), mentions: [] }
    }

    case 'trivia_over': {
      const lines = []
      const mentions = []
      if (event.standings.length === 0) {
        lines.push('🏁 *FINAL*', '━━━━━━━━━━━━━━━━', '', 'Nobody scored. Brutal.')
        return { text: lines.join('\n'), mentions }
      }
      lines.push('🏁 *FINAL*', '━━━━━━━━━━━━━━━━', '')
      event.standings.forEach((s, i) => {
        lines.push(`${MEDALS[i] ?? '　'} ${mention(s.player)} — *${s.score}*`)
        mentions.push(s.player)
      })
      return { text: lines.join('\n'), mentions }
    }

    case 'trivia_terminated':
      return { text: `Trivia stopped.`, mentions: [] }

    case 'careerpath_reveal': {
      const lines = []
      lines.push(`⚽ *Round ${event.round}/${event.totalRounds}*  ·  ⏱ *${event.revealSeconds}s*`, '')
      lines.push(event.clubs.map((c, i) => `Club ${i + 1}: ${c}`).join(' → '), '')
      lines.push(`_Type the player's name to guess!_`)
      return { text: lines.join('\n'), mentions: [] }
    }

    case 'careerpath_correct':
      return {
        text: `✅ ${mention(event.player)} got it — ${event.answer} (${event.clubs.join(' → ')}) (+${event.points} pts)`,
        mentions: [event.player],
      }

    case 'careerpath_timeout':
      return {
        text: `❌ Nobody got it. Answer: ${event.answer} (${event.clubs.join(' → ')})`,
        mentions: [],
      }

    case 'careerpath_over': {
      const lines = []
      const mentions = []
      if (event.standings.length === 0) {
        lines.push('🏁 *FINAL*', '━━━━━━━━━━━━━━━━', '', 'Nobody scored. Brutal.')
        return { text: lines.join('\n'), mentions }
      }
      lines.push('🏁 *FINAL*', '━━━━━━━━━━━━━━━━', '')
      event.standings.forEach((s, i) => {
        lines.push(`${MEDALS[i] ?? '　'} ${mention(s.player)} — *${s.score}*`)
        mentions.push(s.player)
      })
      return { text: lines.join('\n'), mentions }
    }

    case 'careerpath_terminated':
      return { text: `Career Path stopped.`, mentions: [] }

    case 'scramble_word': {
      return {
        text: `🔀 *Scramble (${event.index}/${event.total})*\nUnscramble this word: \`${event.scrambled}\` (${event.clockSeconds}s)`,
        mentions: []
      }
    }

    case 'scramble_answer': {
      const mentions = []
      let text
      if (event.winner) {
        text = `✅ ${mention(event.winner)} got it! — *${event.correct}*`
        mentions.push(event.winner)
      } else {
        text = `❌ Time's up! — *${event.correct}*`
      }
      return { text, mentions }
    }

    case 'scramble_over': {
      const lines = []
      const mentions = []
      if (event.standings.length === 0) {
        lines.push('🏁 *SCRAMBLE OVER*', '━━━━━━━━━━━━━━━━', '', 'Nobody scored.')
        return { text: lines.join('\n'), mentions }
      }
      lines.push('🏁 *SCRAMBLE OVER*', '━━━━━━━━━━━━━━━━', '')
      event.standings.forEach((s, i) => {
        lines.push(`${MEDALS[i] ?? '　'} ${mention(s.player)} — *${s.score}*`)
        mentions.push(s.player)
      })
      return { text: lines.join('\n'), mentions }
    }

    case 'spell_registration_open':
      return {
        text: `🐝 *SPELLING BEE*
Type *join* (30s, 2 to 16 players).

On your turn, listen and spell the word. One try, 30s. Your first one-word message counts. Miss and you're out. Last speller wins 🏆`,
        mentions: [],
      }

    case 'spell_joined':
      return { text: `${mention(event.player)} is in 🐝 (${event.count} joined)`, mentions: [event.player] }

    case 'spell_full':
      return { text: `The game is full (16 players), ${mention(event.player)}.`, mentions: [event.player] }

    case 'spell_start':
      return { text: `🐝 ${event.players.length} spellers. Let's begin!`, mentions: [] }

    case 'spell_turn':
      return { text: `🎧 ${mention(event.player)}, your word (Round ${event.round}${event.tough ? ' · 🔥 tough round' : ''}). Listen, then type the spelling. 30s.`, mentions: [event.player] }

    case 'spell_correct':
      return { text: `✅ ${mention(event.player)} spelled *${event.word}* correctly.`, mentions: [event.player] }

    case 'spell_wrong':
      return { text: `❌ Wrong, ${mention(event.player)}. The word was *${event.word}*.`, mentions: [event.player] }

    case 'spell_timeout':
      return { text: `⏳ Time's up, ${mention(event.player)}. The word was *${event.word}*.`, mentions: [event.player] }

    case 'spell_round_end':
      return event.out.length === 0
        ? { text: `😅 Everyone missed, so everyone stays.`, mentions: [] }
        : { text: `🚫 Out this round: ${event.out.map(mention).join(' ')}`, mentions: [...event.out] }

    case 'spell_champion':
      return { text: `🏆 ${mention(event.player)} is the Spelling Bee champion!`, mentions: [event.player] }

    case 'spell_terminated': {
      const why = {
        no_opponent: `_Not enough players to start. Game terminated._`,
        stalemate: `Ten rounds without anyone going out. No champion this time.`,
        no_audio: `I can't get the audio clips right now, so the Spelling Bee is over. No champion.`,
      }[event.reason]
      return { text: why ?? `Spelling Bee stopped.`, mentions: [] }
    }

    case 'ttt_t_registration_open':
      return {
        text: `❌⭕ *TICTACTOE TOURNAMENT*
Type *join* (${event.seconds}s, up to 16 players).
On your turn, send 1-9. 45s per move.

🤝 Draw? A trivia question breaks the tie: first correct answer wins, a wrong answer loses.`,
        mentions: [],
      }

    case 'ttt_t_joined':
      return { text: `${mention(event.player)} is in 🙋 (${event.count} joined)`, mentions: [event.player] }

    case 'ttt_t_full':
      return { text: `The bracket is full (16 players), ${mention(event.player)}.`, mentions: [event.player] }

    case 'ttt_t_bracket': {
      const lines = [`❌⭕ *BRACKET SET* — ${event.players.length} players, ${event.totalRounds} round${event.totalRounds === 1 ? '' : 's'}`, '']
      const mentions = []
      if (event.byes.length > 0) {
        lines.push('_Byes (advance to round 2):_')
        for (const p of event.byes) lines.push(`▸ ${mention(p)}`)
        mentions.push(...event.byes)
        lines.push('')
      }
      lines.push('*Round 1 matches:*')
      event.matches.forEach((m, i) => {
        lines.push(`${i + 1}. ${mention(m.p1)}  🆚  ${mention(m.p2)}`)
        mentions.push(m.p1, m.p2)
      })
      lines.push('', `First match starts in ${event.delaySeconds}s.`)
      return { text: lines.join('\n'), mentions }
    }

    case 'ttt_t_match_start':
      return {
        text: `❌⭕ *ROUND ${event.round}/${event.totalRounds}*
${mention(event.p1)} 🆚 ${mention(event.p2)}
${mention(event.first)} moves first (❌). 45s per move.`,
        mentions: [event.p1, event.p2],
      }

    case 'ttt_t_advance':
      return event.final ? null : { text: `${mention(event.winner)} advances ✅`, mentions: [event.winner] }

    case 'ttt_t_champion':
      return {
        text: `👑 *TICTACTOE CHAMPION*
━━━━━━━━━━━━━━━━
${mention(event.player)} takes it all after ${event.rounds} round${event.rounds === 1 ? '' : 's'}! 🏆🎉`,
        mentions: [event.player],
      }

    case 'ttt_start':
    case 'ttt_move': {
      const mentions = []
      const lines = tttBoard(event)
      const sym = TTT_MARK[event.mark]
      if (event.mover === 'bot') lines.push(`Bot's move (${sym})...`)
      else {
        mentions.push(event.mover)
        lines.push(`Your move, ${mention(event.mover)} (${sym}) - send 1-9`)
      }
      if (event.type === 'ttt_start' && event.vsBot) lines.push('🤝 Draw? Answer a trivia question to win.')
      return { text: lines.join('\n'), mentions }
    }

    case 'ttt_sudden_death': {
      const lines = [...tttBoard(event), '', `🤝 It's a draw! Sudden death: first correct answer wins (a wrong answer loses) - ⏱ *${event.seconds}s*`, '']
      lines.push(`*${event.question}*`, '')
      for (const o of event.options) lines.push(`*${o.letter})*  ${o.text}`)
      lines.push('', event.vsBot ? '_Reply A, B, C or D_' : '_Players only: reply A, B, C or D_')
      return { text: lines.join('\n'), mentions: event.vsBot ? [] : [event.players.x, event.players.o] }
    }

    case 'ttt_over': {
      const mentions = []
      const lines = tttBoard(event)
      const w = tttWho(event.winner, mentions)
      const reveal = event.answer ? ` The answer: *${event.letter}) ${event.answer}*.` : ''
      if (event.reason === 'timeout') lines.push(`${tttWho(event.loser, mentions)} ran out of time. ${w} wins!`)
      else if (event.reason === 'sudden_correct') lines.push(`✅ ${w} got it first and wins!${reveal}`)
      else if (event.reason === 'sudden_wrong') lines.push(`❌ Wrong answer! ${tttWho(event.loser, mentions)} loses, ${w} wins!${reveal}`)
      else if (event.reason === 'sudden_timeout_bot') lines.push(`⏱ No answer in time. ${w} wins!${reveal}`)
      else if (event.reason === 'coin_flip') lines.push(`🪙 Nobody answered in time. Coin flip: ${w} wins!${reveal}`)
      else lines.push(`${w} wins with three in a row!`)
      return { text: lines.join('\n'), mentions }
    }

    case 'ttt_terminated':
      return { text: event.reason === 'no_opponent' ? `TicTacToe tournament cancelled - not enough players (need at least 2).` : `TicTacToe stopped.`, mentions: [] }

    case 'scramble_terminated':
      return { text: `Scramble stopped.`, mentions: [] }

    case 'logo_word':
      return {
        text: `🖼️ Logo ${event.index}/${event.total}\n⏳ You have ${event.clockSeconds} seconds.`,
        mentions: [],
        imagePath: event.imagePath,
      }

    case 'logo_answer': {
      const mentions = []
      let text
      if (event.winner) {
        text = `✅ ${mention(event.winner)} got it! — *${event.correct}*`
        mentions.push(event.winner)
      } else {
        text = `❌ Time's up! — *${event.correct}*`
      }
      return { text, mentions }
    }

    case 'logo_over': {
      const lines = []
      const mentions = []
      if (event.standings.length === 0) {
        lines.push('🏁 *LOGO QUIZ OVER*', '━━━━━━━━━━━━━━━━', '', 'Nobody scored.')
        return { text: lines.join('\n'), mentions }
      }
      lines.push('🏁 *LOGO QUIZ OVER*', '━━━━━━━━━━━━━━━━', '')
      event.standings.forEach((s, i) => {
        lines.push(`${MEDALS[i] ?? '　'} ${mention(s.player)} — *${s.score}*`)
        mentions.push(s.player)
      })
      return { text: lines.join('\n'), mentions }
    }

    case 'logo_terminated':
      return { text: `Logo Quiz stopped.`, mentions: [] }

    case 'flag_word':
      return {
        text: `🏳️ *GUESS THE FLAG* (${event.index}/${event.total})\n───────────────────\n\n${event.emoji}\n\n⏳ *Time:* ${event.clockSeconds}s`,
        mentions: [],
      }

    case 'flag_answer': {
      const mentions = []
      let text
      if (event.winner) {
        text = `✅ ${mention(event.winner)} got it! — *${event.correct}*`
        mentions.push(event.winner)
      } else {
        text = `❌ Time's up! — *${event.correct}*`
      }
      return { text, mentions }
    }

    case 'flag_over': {
      const lines = []
      const mentions = []
      if (event.standings.length === 0) {
        lines.push('🏁 *GUESS THE FLAG OVER*', '━━━━━━━━━━━━━━━━', '', 'Nobody scored.')
        return { text: lines.join('\n'), mentions }
      }
      lines.push('🏁 *GUESS THE FLAG OVER*', '━━━━━━━━━━━━━━━━', '')
      event.standings.forEach((s, i) => {
        lines.push(`${MEDALS[i] ?? '　'} ${mention(s.player)} — *${s.score}*`)
        mentions.push(s.player)
      })
      return { text: lines.join('\n'), mentions }
    }

    case 'flag_terminated':
      return { text: `Guess the Flag stopped.`, mentions: [] }

    case 'concentration_registration_open':
      return {
        text: `🃏 *CONCENTRATION* is starting!\nType *join* to play — need ${event.minPlayers}+ players.\n⏳ ${event.seconds}s to join.`,
        mentions: [],
      }

    case 'concentration_joined':
      return { text: `${mention(event.player)} joined 👏 (${event.count} joined)`, mentions: [event.player] }

    case 'concentration_begin_denied': {
      const text = event.reason === 'not_enough_players'
        ? `Need at least ${event.needed} players to start (only ${event.count} joined).`
        : `Concentration isn't in its join phase right now.`
      return { text, mentions: [] }
    }

    case 'concentration_cancelled':
      return { text: `_Not enough players to start Concentration (${event.count} joined, need ${event.needed}+). Game cancelled._`, mentions: [] }

    case 'concentration_start': {
      const roster = event.players.map((p) => mention(p)).join(', ')
      return {
        text: `🃏 *CONCENTRATION* is starting!\nPlayers: ${roster}\n⏳ First category in ${event.seconds}s — get ready!`,
        mentions: event.players,
      }
    }

    case 'concentration_category_switch': {
      const label = event.reason === 'start' ? '🃏 Category:' : '🔄 New category:'
      return { text: `${label} *${event.category}*`, mentions: [] }
    }

    case 'concentration_turn':
      return {
        text: `👉 Turn: ${mention(event.player)}\n🏆 Players left: ${event.alive}/${event.total}\n⏳ You have *${event.clockSeconds}* seconds`,
        mentions: [event.player],
      }

    case 'concentration_accepted':
      return null

    case 'concentration_eliminated': {
      const CONCENTRATION_ELIMINATION_TEXT = {
        wrong: (e) => `❌ ${mention(e.player)} said "${e.answer}" — not valid. You're out! 🚫`,
        duplicate: (e) => `♻️ ${mention(e.player)} repeated "${e.answer}" — already said! You're out! 🚫`,
        timeout: (e) => `⏰ ${mention(e.player)} ran out of time! You're out! 🚫`,
      }
      const fn = CONCENTRATION_ELIMINATION_TEXT[event.reason]
      return { text: fn ? fn(event) : `${mention(event.player)} is out! 🚫`, mentions: [event.player] }
    }

    case 'concentration_reinstated':
      return {
        text: `↩️ Second look: "${event.answer}" is actually valid — ${mention(event.player)} is back in!`,
        mentions: [event.player],
      }

    case 'concentration_over': {
      const lines = [`🏆 ${mention(event.winner)} wins Concentration!`, ``]
      event.standings.forEach((s, i) => lines.push(`${MEDALS[i] ?? '　'} ${mention(s.player)}`))
      return { text: lines.join('\n'), mentions: event.standings.map((s) => s.player) }
    }

    case 'concentration_terminated':
      return { text: `Concentration stopped.`, mentions: [] }

    case 'riddle_start': {
      return {
        text: `🧩 *RIDDLE QUEST* (Round ${event.round}/${event.totalRounds})\n───────────────────\n❓ _"${event.riddle}"_\n\n⏳ *Time:* 20s`,
        mentions: [],
      }
    }

    case 'riddle_solved': {
      return {
        text: `🎯 ${mention(event.player)} solved it!\n💡 *Answer:* ${event.answer}`,
        mentions: [event.player],
      }
    }

    case 'riddle_timeout': {
      return {
        text: `⏰ *Time's up! Nobody solved it.*\n💡 *Answer:* ${event.answer}`,
        mentions: [],
      }
    }

    case 'riddle_game_over': {
      const lines = [`🏆 *RIDDLE QUEST RESULTS*`, `───────────────────`]
      const mentions = []
      if (!event.scores || event.scores.length === 0) {
        lines.push(`Nobody solved any riddles this round.`)
        return { text: lines.join('\n'), mentions }
      }
      const medals = ['🥇', '🥈', '🥉']
      event.scores.forEach((s, idx) => {
        const medal = medals[idx] ?? '▫️'
        const ptsBonus = idx === 0 ? ' (+3 pts)' : idx === 1 ? ' (+1 pt)' : ''
        lines.push(`${medal} ${idx + 1}${idx === 0 ? 'st' : idx === 1 ? 'nd' : idx === 2 ? 'rd' : 'th'}: ${mention(s.player)} — ${s.score} riddle${s.score === 1 ? '' : 's'}${ptsBonus}`)
        mentions.push(s.player)
      })
      return { text: lines.join('\n'), mentions }
    }

    case 'riddle_terminated':
      return { text: `Riddle Quest stopped.`, mentions: [] }


    case 'tournament_registration_open':
      return {
        text: `🏆 *TOURNAMENT*\n━━━━━━━━━━━━━━━━\n${CATEGORY_LABEL[event.category] ?? event.category}\nType *join* — registration closes in ${event.seconds}s.`,
        mentions: [],
      }

    case 'tournament_joined':
      return { text: `${mention(event.player)} is in 🙋 (${event.count} joined)`, mentions: [event.player] }

    case 'tournament_cancelled':
      return { text: `🏆 Tournament cancelled — only ${event.count} joined, need at least 2.`, mentions: [] }

    case 'tournament_bracket_ready': {
      const lines = [`🏆 *BRACKET SET* — ${event.players.length} players, ${event.totalRounds} round${event.totalRounds === 1 ? '' : 's'}`, '']
      const mentions = []
      if (event.byes.length > 0) {
        lines.push('_Byes (advance to round 2):_')
        for (const p of event.byes) lines.push(`▸ ${mention(p)}`)
        mentions.push(...event.byes)
        lines.push('')
      }
      lines.push('*Round 1 matches:*')
      event.matches.forEach((m, i) => {
        lines.push(`${i + 1}. ${mention(m.p1)}  🆚  ${mention(m.p2)}`)
        mentions.push(m.p1, m.p2)
      })
      lines.push('', `Admin: run ${PREFIX}tourney next to start the first match.`)
      return { text: lines.join('\n'), mentions }
    }

    case 'tournament_match_start':
      return {
        text: `🏆 *ROUND ${event.round}/${event.totalRounds}*\n${mention(event.p1)} 🆚 ${mention(event.p2)}\n\nHighest score after 10 questions wins.`,
        mentions: [event.p1, event.p2],
      }

    case 'tournament_question_result': {
      const line = (p, isWinner) => (isWinner ? `✅ ${mention(p)}` : `▫️ ${mention(p)}`)
      const lines = [
        `📊 *Q${event.index}/${event.total}* — *${event.correctLetter}) ${event.correctAnswer}*`,
        line(event.p1, event.winner === event.p1),
        line(event.p2, event.winner === event.p2),
      ]
      if (!event.sd) lines.push(`Score: ${event.scoreP1} - ${event.scoreP2}`)
      return { text: lines.join('\n'), mentions: [event.p1, event.p2] }
    }

    case 'tournament_sudden_death':
      return {
        text: `⚔️ *Tied!* Sudden death — one question at a time until exactly one of you is right.\n${mention(event.p1)} 🆚 ${mention(event.p2)}`,
        mentions: [event.p1, event.p2],
      }

    case 'tournament_sudden_death_repeat':
      return {
        text: `⚔️ Still tied — another sudden-death question.\n${mention(event.p1)} 🆚 ${mention(event.p2)}`,
        mentions: [event.p1, event.p2],
      }

    case 'tournament_match_over': {
      const lines = [
        `🏁 *MATCH RESULT*${event.suddenDeath ? ' (sudden death)' : ''}`,
        `${mention(event.p1)} ${event.scoreP1} — ${event.scoreP2} ${mention(event.p2)}`,
        `Winner: ${mention(event.winner)} 🏆`,
        '',
        event.roundComplete
          ? `Round ${event.round} complete! Admin: run ${PREFIX}tourney next for round ${event.round + 1}.`
          : `Admin: run ${PREFIX}tourney next for the next match.`,
      ]
      return { text: lines.join('\n'), mentions: [event.p1, event.p2, event.winner] }
    }

    case 'tournament_champion':
      return {
        text: `👑 *TOURNAMENT CHAMPION*\n━━━━━━━━━━━━━━━━\n${mention(event.player)} takes it all after ${event.rounds} round${event.rounds === 1 ? '' : 's'}! 🏆🎉`,
        mentions: [event.player],
      }

    case 'tournament_ended':
      return { text: `Tournament cancelled.`, mentions: [] }

    case 'tournament_next_denied': {
      const TEXT = {
        still_registering: `Registration is still open — it closes on its own timer.`,
        match_in_progress: `A match is already in progress.`,
        no_active_tournament: `No tournament to advance here.`,
      }
      return { text: TEXT[event.reason] ?? `Can't advance the tournament right now.`, mentions: [] }
    }

    case 'tournament_status': {
      if (event.state === 'registering') {
        return { text: `🏆 *TOURNAMENT* — registration open\n${event.players.length} joined so far.`, mentions: [] }
      }
      if (event.state === 'over') {
        return event.champion
          ? { text: `🏆 Tournament over. Champion: ${mention(event.champion)}`, mentions: [event.champion] }
          : { text: `🏆 No tournament running here.`, mentions: [] }
      }
      const lines = [`🏆 *BRACKET* — round ${event.round}/${event.totalRounds}`, '']
      const mentions = []
      for (const f of event.fixtures) {
        if (f.type === 'bye') {
          lines.push(`　${mention(f.player)} (bye)`)
          mentions.push(f.player)
        } else {
          const decided = f.winner ? ` → ${mention(f.winner)}` : ''
          lines.push(`▸ ${mention(f.p1)} vs ${mention(f.p2)}${decided}`)
          mentions.push(f.p1, f.p2)
          if (f.winner) mentions.push(f.winner)
        }
      }
      return { text: lines.join('\n'), mentions }
    }

    case 'wordle_tournament_registration_open':
      return {
        text: `🔤 *WORDLE TOURNAMENT*\n━━━━━━━━━━━━━━━━\nMode: *${event.tier ?? 'easy'}*\nType *join* — registration closes in ${event.seconds}s.`,
        mentions: [],
      }

    case 'wordle_tournament_joined':
      return { text: `${mention(event.player)} is in 🙋 (${event.count} joined)`, mentions: [event.player] }

    case 'wordle_tournament_cancelled':
      return { text: `🔤 Wordle Tournament cancelled — only ${event.count} joined, need at least 2.`, mentions: [] }

    case 'wordle_tournament_bracket_ready': {
      const lines = [`🔤 *BRACKET SET* — ${event.players.length} players, ${event.totalRounds} round${event.totalRounds === 1 ? '' : 's'}`, '']
      const mentions = []
      if (event.byes.length > 0) {
        lines.push('_Byes (advance to round 2):_')
        for (const p of event.byes) lines.push(`▸ ${mention(p)}`)
        mentions.push(...event.byes)
        lines.push('')
      }
      lines.push('*Round 1 matches:*')
      event.matches.forEach((m, i) => {
        lines.push(`${i + 1}. ${mention(m.p1)}  🆚  ${mention(m.p2)}`)
        mentions.push(m.p1, m.p2)
      })
      lines.push('', `Admin: run ${PREFIX}wordle next to start the first match.`)
      return { text: lines.join('\n'), mentions }
    }

    case 'wordle_tournament_match_start':
      return {
        text: `🔤 *ROUND ${event.round}/${event.totalRounds}*\n${mention(event.p1)} 🆚 ${mention(event.p2)}\n\n` +
          `Mode: *${event.tier}* — ${event.wordLength}-letter word, ${event.maxGuesses} guesses, ${event.clockSeconds / 60}min clock.\n` +
          `Different word each, first to solve wins.\nGuess by typing the word — no command needed.`,
        mentions: [event.p1, event.p2],
      }

    case 'wordle_tournament_sudden_death':
      return {
        text: `⚔️ *Tied!* Sudden death — new ${event.wordLength}-letter word each, ${event.maxGuesses} guesses, ${event.clockSeconds / 60}min clock.\n${mention(event.p1)} 🆚 ${mention(event.p2)}`,
        mentions: [event.p1, event.p2],
      }

    case 'wordle_guess': {
      const SQUARE = { green: '🟩', yellow: '🟨', gray: '⬜' }
      const rows = event.guesses.map((g) => `${g.word.toUpperCase()}  ${g.feedback.map((c) => SQUARE[c]).join('')}`)
      const left = event.maxGuesses - event.guessNumber
      return {
        text: `🎯 ${mention(event.player)}  (guess ${event.guessNumber}/${event.maxGuesses})\n${rows.join('\n')}\n⏳ ${left} left`,
        mentions: [event.player],
      }
    }

    case 'wordle_cooldown': {
      const waitSec = Math.ceil(event.waitMs / 1000)
      return { text: `⏳ ${mention(event.player)} wait ${waitSec}s before guessing again.`, mentions: [event.player] }
    }

    case 'wordle_invalid':
      return { text: `❌ ${mention(event.player)} "${event.guess}" isn't a valid word — try again (doesn't cost a guess).`, mentions: [event.player] }

    case 'wordle_exhausted':
      return { text: `💀 ${mention(event.player)} is out of guesses — your opponent can still win outright.`, mentions: [event.player] }

    case 'wordle_tournament_match_over': {
      const lines = [
        `🏁 *MATCH RESULT*${event.suddenDeath ? ' (sudden death)' : ''}`,
        event.winner
          ? `Winner: ${mention(event.winner)} 🏆`
          : `Resolved by progress: ${mention(event.p1)} — ${mention(event.p2)}`,
      ]
      // Always name the words — a player who lost, ran out of guesses, or
      // watched the clock expire never otherwise finds out what they missed.
      if (event.p1Word || event.p2Word) {
        lines.push(
          '',
          `💡 Words: ${mention(event.p1)} — *${(event.p1Word ?? '?').toUpperCase()}*  ·  ${mention(event.p2)} — *${(event.p2Word ?? '?').toUpperCase()}*`,
        )
      }
      lines.push(
        '',
        event.roundComplete
          ? `Round ${event.round} complete! Admin: run ${PREFIX}wordle next for round ${event.round + 1}.`
          : `Admin: run ${PREFIX}wordle next for the next match.`,
      )
      const mentions = [event.p1, event.p2]
      if (event.winner) mentions.push(event.winner)
      return { text: lines.join('\n'), mentions }
    }

    case 'wordle_tournament_champion':
      return {
        text: `👑 *WORDLE CHAMPION*\n━━━━━━━━━━━━━━━━\n${mention(event.player)} takes it all after ${event.rounds} round${event.rounds === 1 ? '' : 's'}! 🏆🎉`,
        mentions: [event.player],
      }

    case 'wordle_tournament_ended':
      return { text: `Wordle Tournament cancelled.`, mentions: [] }

    case 'wordle_tournament_next_denied': {
      const TEXT = {
        still_registering: `Registration is still open — it closes on its own timer.`,
        match_in_progress: `A match is already in progress.`,
        no_active_tournament: `No Wordle Tournament to advance here.`,
      }
      return { text: TEXT[event.reason] ?? `Can't advance the tournament right now.`, mentions: [] }
    }

    case 'wordle_tournament_status': {
      if (event.state === 'registering') {
        return { text: `🔤 *WORDLE TOURNAMENT* — registration open\n${event.players.length} joined so far.`, mentions: [] }
      }
      if (event.state === 'over') {
        return event.champion
          ? { text: `🔤 Wordle Tournament over. Champion: ${mention(event.champion)}`, mentions: [event.champion] }
          : { text: `🔤 No Wordle Tournament running here.`, mentions: [] }
      }
      const lines = [`🔤 *BRACKET* — round ${event.round}/${event.totalRounds}`, '']
      const mentions = []
      for (const f of event.fixtures) {
        if (f.type === 'bye') {
          lines.push(`　${mention(f.player)} (bye)`)
          mentions.push(f.player)
        } else {
          const decided = f.winner ? ` → ${mention(f.winner)}` : ''
          lines.push(`▸ ${mention(f.p1)} vs ${mention(f.p2)}${decided}`)
          mentions.push(f.p1, f.p2)
          if (f.winner) mentions.push(f.winner)
        }
      }
      return { text: lines.join('\n'), mentions }
    }

    default:
      return null
  }
}
