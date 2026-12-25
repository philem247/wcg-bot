import assert from 'node:assert/strict'

// config.js throws if PHONE_NUMBER is missing; set env before any import that touches it.
process.env.PHONE_NUMBER = '1234567890'
process.env.PREFIX = '/'

const { toHtml, toChunks, createTelegramSender, createTelegramHandlers, setCommandMenus } = await import('./telegram.js')
const { createTelegramPlatform } = await import('./platform-tg.js')
const { createRouter } = await import('./router.js')
const { openDb } = await import('../store/db.js')

const DAY = 24 * 60 * 60 * 1000
const OWNER = 1
const MEMBER = 5
const GID = -100500
const GROUP = `tg:${GID}`

// Real router and platform over an in-memory db and a fake api.
function rig({ ownerId = String(OWNER) } = {}) {
  const db = openDb(':memory:')
  const sent = []
  const games = new Map()
  const enqueue = (jid, m) => sent.push({ jid, ...m })
  const calls = [] // [method, ...args] for everything but the admin lookup
  const state = { member: 'member' }
  const record = (method) => async (...args) => { calls.push([method, ...args]) }
  const api = {
    getChatAdministrators: async () => [{ user: { id: 3, first_name: 'Ada', is_bot: false } }],
    getChatMember: async () => ({ status: state.member }),
    sendMessage: record('sendMessage'),
    leaveChat: record('leaveChat'),
    answerCallbackQuery: record('answerCallbackQuery'),
    editMessageText: record('editMessageText'),
    setMyCommands: record('setMyCommands'),
    sendDocument: record('sendDocument'),
  }
  const platform = createTelegramPlatform({ api, db, ownerId, adminIds: ['2'] })
  const router = createRouter({ dict: { has: () => true, randomLetter: () => 'a' }, games, enqueue, db, platform })
  const clock = { now: 1_000_000_000_000 }
  const handlers = createTelegramHandlers({ router, platform, api, db, enqueue, games, clock: () => clock.now, defer: (fn) => deferred(fn) })
  let deferred = (fn) => fn()
  const hold = () => { const held = []; deferred = (fn) => held.push(fn); return () => held.splice(0).forEach((fn) => fn()) }
  const tick = () => new Promise((r) => setImmediate(r))
  let messageId = 0
  const press = (by, data, message = { chat: { id: by }, message_id: ++messageId, from: { id: 99 } }) =>
    handlers.onCallbackQuery({ id: 'q', from: { id: by }, data, message })
  const of = (method) => calls.filter((c) => c[0] === method).map((c) => c.slice(1))
  const buttons = (call) => call[2].reply_markup.inline_keyboard[0].map((b) => b.text)
  const msg = (from, text, extra = {}) => ({
    chat: { id: GID, type: 'supergroup', title: 'Quiz' }, from: { id: from, first_name: `U${from}`, is_bot: false },
    text, date: clock.now / 1000, message_id: 1, ...extra,
  })
  const say = (from, text, extra) => handlers.onMessage(msg(from, text, extra), 'WcgBot')
  const dm = (from, text) => say(from, text, { chat: { id: from, type: 'private' } })
  const add = async (by, status = 'member', before = 'left') => {
    handlers.onMyChatMember({
      chat: { id: GID, type: 'supergroup', title: 'Quiz' }, from: { id: by },
      old_chat_member: { status: before }, new_chat_member: { status },
    })
    await tick()
  }
  return { db, api, sent, games, handlers, clock, say, dm, add, press, of, buttons, calls, state, hold, tick }
}

const tests = [
  {
    name: 'added by owner or global admin: approved; by anyone else: one line and a DM to the owner',
    run: async () => {
      for (const by of [1, 2]) {
        const r = rig()
        await r.add(by)
        assert.equal(r.db.tgChat(GROUP).expires_at, null)
        assert.match(r.sent[0].text, /Thanks for adding me/)
        const dms = r.of('sendMessage')
        assert.deepEqual(dms.map((c) => c[0]), [...new Set([by, 1])])
        assert.match(dms[0][1], /Added to Quiz/)
        assert.deepEqual(r.buttons(dms[0]), ['30 days', 'Forever', 'Remove'])
      }
      const r = rig()
      await r.add(MEMBER)
      assert.equal(r.db.tgChat(GROUP), undefined)
      assert.deepEqual(r.sent.map((m) => m.jid), [GROUP])
      assert.match(r.sent[0].text, /needs owner approval, id tg:-100500/)
      const [request] = r.of('sendMessage')
      assert.equal(request[0], 1)
      assert.deepEqual(r.buttons(request), ['Forever', '30 days', 'Reject'])
      await r.add(1, 'administrator', 'member') // a promotion is not an add
      assert.equal(r.db.tgChat(GROUP), undefined)

      // Unapproved: silent, nothing reaches the router, names not stored.
      await r.say(MEMBER, '/ping')
      await r.say(3, '/wcg start')
      await r.say(3, '/approve tg:-100500') // group admin is not the owner
      assert.equal(r.sent.length, 1)
      assert.equal(r.games.size, 0)
      assert.equal(r.db.tgName('3'), undefined)
    },
  },
  {
    name: '/approve, /groups, expiry, /unapprove',
    run: async () => {
      const r = rig()
      await r.dm(OWNER, '/approve tg:-100500 30')
      assert.equal(r.db.tgChat(GROUP).expires_at, r.clock.now + 30 * DAY)
      await r.say(3, '/ping')
      assert.equal(r.sent.at(-1).text, 'pong')

      const before = r.sent.length
      await r.say(3, '/approve -100999')
      await r.say(3, '/unapprove -100500')
      await r.say(3, '/groups')
      await r.dm(MEMBER, '/approve -100999')
      assert.equal(r.sent.length, before)
      assert.equal(r.db.tgChat('tg:-100999'), undefined)
      assert.ok(r.db.tgChat(GROUP))

      await r.dm(2, '/groups') // global admin
      assert.match(r.sent.at(-1).text, /tg:-100500 Quiz \(until \d{4}-\d\d-\d\d\)/)
      r.db.approveTgChat('dc:900', null)
      await r.dm(2, '/groups')
      assert.doesNotMatch(r.sent.at(-1).text, /dc:/)
      await r.dm(OWNER, '/approve abc')
      assert.match(r.sent.at(-1).text, /Use \/approve/)

      r.games.set(GROUP, {})
      r.clock.now += 31 * DAY
      const n = r.sent.length
      await r.say(3, '/ping')
      await r.say(3, '/ping')
      assert.equal(r.sent.length, n + 1)
      assert.match(r.sent.at(-1).text, /expired/)
      assert.equal(r.games.size, 0)

      await r.say(OWNER, '/groups') // in a group: refused, ids not listed
      assert.equal(r.sent.at(-1).text, 'Use this in a private chat with me.')
      await r.say(OWNER, '/approve -100500')
      assert.equal(r.sent.at(-1).text, 'Use this in a private chat with me.')
      await r.dm(OWNER, '/approve -100500')
      await r.say(3, '/ping')
      assert.equal(r.sent.at(-1).text, 'pong')
      r.games.set(GROUP, {})
      await r.dm(OWNER, '/unapprove -100500')
      assert.equal(r.games.size, 0)
      assert.equal(r.db.tgChat(GROUP), undefined)
      assert.deepEqual(r.of('leaveChat'), [[GID]])
      assert.match(r.of('sendMessage').at(-1)[1], /Goodbye/)
    },
  },
  {
    name: 'buttons: non-owner refused; approve, extend, reject, stale and double presses',
    run: async () => {
      const r = rig()
      await r.add(MEMBER)
      for (const data of ['f:-100500', 'm:-100500', 'r:-100500']) await r.press(3, data)
      assert.equal(r.db.tgChat(GROUP), undefined)
      assert.equal(r.of('leaveChat').length, 0)
      assert.equal(r.of('editMessageText').length, 0)
      assert.equal(r.of('answerCallbackQuery').length, 3)

      const message = { chat: { id: 1 }, message_id: 50, from: { id: 99 } }
      await r.press(OWNER, 'm:-100500', message)
      await r.press(OWNER, 'm:-100500', message) // double press
      assert.equal(r.db.tgChat(GROUP).expires_at, r.clock.now + 30 * DAY)
      await r.press(2, 'm:-100500') // extends the current expiry
      assert.equal(r.db.tgChat(GROUP).expires_at, r.clock.now + 60 * DAY)
      await r.press(OWNER, 'f:-100500')
      assert.equal(r.db.tgChat(GROUP).expires_at, null)
      await r.press(OWNER, 'm:-100500') // permanent -> 30 days from now
      assert.equal(r.db.tgChat(GROUP).expires_at, r.clock.now + 30 * DAY)
      assert.match(r.of('editMessageText').at(-1)[2], /Approved .*until/)

      r.games.set(GROUP, {})
      await r.press(OWNER, 'r:-100500')
      assert.equal(r.db.tgChat(GROUP), undefined)
      assert.equal(r.games.size, 0)
      assert.deepEqual(r.of('leaveChat'), [[GID]])
      r.state.member = 'left'
      await r.press(OWNER, 'f:-100500') // old button after leaving
      assert.equal(r.db.tgChat(GROUP), undefined)

      const fresh = rig()
      await fresh.add(MEMBER)
      await fresh.press(OWNER, 'r:-100500') // reject with no approval row
      assert.deepEqual(fresh.of('leaveChat'), [[GID]])
    },
  },
  {
    name: 'expiry reminder once within 3 days; renewing resets it',
    run: async () => {
      const r = rig()
      r.db.approveTgChat(GROUP, r.clock.now + 10 * DAY, 'Quiz')
      r.db.approveTgChat('tg:-7', null)
      r.db.approveTgChat('dc:900', r.clock.now + 9 * DAY) // Discord's row: never reminded here
      await r.handlers.remindExpiring()
      assert.equal(r.of('sendMessage').length, 0)
      r.clock.now += 8 * DAY
      await r.handlers.remindExpiring()
      await r.handlers.remindExpiring()
      assert.equal(r.of('sendMessage').length, 1)
      assert.deepEqual(r.buttons(r.of('sendMessage')[0]), ['+30 days', 'Forever'])
      await r.press(OWNER, 'm:-100500')
      assert.equal(r.db.tgChat(GROUP).reminded, 0)
    },
  },
  {
    name: 'supergroup migration moves every row, twice is harmless, no spurious approval request',
    run: async () => {
      const OLD = 'tg:-5'
      const migrate = async (r) => {
        await r.handlers.onMessage({ chat: { id: -5, type: 'group' }, migrate_to_chat_id: GID }, 'WcgBot')
        await r.handlers.onMessage({ chat: { id: GID, type: 'supergroup' }, migrate_from_chat_id: -5 }, 'WcgBot')
      }
      // Added event first (held), then the migration.
      const r = rig()
      const expiry = r.clock.now + DAY
      r.db.approveTgChat(OLD, expiry)
      r.db.addBan(OLD, '5')
      r.db.addBan(GROUP, '5') // conflicting row at the new id
      r.db.addBotAdmin(OLD, '6', { addedBy: '1', ts: 1 })
      r.db.recordTournamentWin(OLD, 'tg:6', 1)
      r.db.recordGameActivity(OLD, 1)
      const release = r.hold()
      await r.add(MEMBER)
      await migrate(r)
      release()
      await r.tick()
      assert.equal(r.sent.length, 0)
      assert.equal(r.of('sendMessage').length, 0)
      assert.equal(r.db.tgChat(OLD), undefined)
      assert.equal(r.db.tgChat(GROUP).expires_at, expiry)
      assert.deepEqual(r.db.bans(GROUP), ['5'])
      assert.deepEqual(r.db.bans(OLD), [])
      assert.deepEqual(r.db.botAdmins(GROUP), ['6'])
      assert.equal(r.db.tournamentStats(GROUP).length, 1)
      assert.equal(r.db.lastGameActivity(GROUP), 1)

      // Migration first: an owner-triggered added event must not make it permanent.
      const s = rig()
      s.db.approveTgChat(OLD, expiry)
      await migrate(s)
      await s.add(OWNER)
      assert.equal(s.db.tgChat(GROUP).expires_at, expiry)
      assert.equal(s.of('sendMessage').length, 0)
    },
  },
  {
    name: '/backup and /help line: owner only, private chat only',
    run: async () => {
      const r = rig()
      r.db.approveTgChat(GROUP, null)
      await r.say(OWNER, '/backup') // group
      await r.say(3, '/backup') // group admin
      await r.dm(2, '/backup') // global admin
      await r.dm(MEMBER, '/backup')
      assert.equal(r.of('sendDocument').length, 0)
      assert.equal(r.sent.length, 0)
      await r.dm(OWNER, '/backup')
      const [[to, file]] = r.of('sendDocument')
      assert.equal(to, OWNER)
      assert.match(file.filename, /^wcg-backup-\d{4}-\d\d-\d\d\.db$/)
      await r.dm(2, '/help')
      assert.doesNotMatch(r.sent.at(-1).text, /\/backup/)
      await r.dm(OWNER, '/help')
      assert.match(r.sent.at(-1).text, /\/backup/)
    },
  },
  {
    name: 'weekly backup: due at first run, then after 7 days; failures retry; no owner does nothing',
    run: async () => {
      const r = rig()
      const send = r.api.sendDocument
      r.api.sendDocument = async () => { throw new Error('down') }
      await r.handlers.backupIfDue()
      assert.equal(r.db.getSetting('tg', 'backupSentAt'), null)
      r.api.sendDocument = send
      await r.handlers.backupIfDue()
      r.clock.now += 7 * DAY - 1
      await r.handlers.backupIfDue()
      assert.equal(r.of('sendDocument').length, 1)
      r.clock.now += 1
      await r.handlers.backupIfDue()
      assert.equal(r.of('sendDocument').length, 2)
      const none = rig({ ownerId: '' })
      await none.handlers.backupIfDue()
      assert.equal(none.of('sendDocument').length, 0)
    },
  },
  {
    name: 'command menus; owner /start and /help list the access commands',
    run: async () => {
      const r = rig()
      await setCommandMenus({ api: { setMyCommands: async (commands, options) => r.calls.push(['menu', commands.map((c) => c.command), options.scope.type]) }, ownerId: '1' })
      const [group, owner] = r.of('menu')
      assert.equal(group[1], 'all_chat_administrators')
      for (const c of ['logo', 'flag', 'spell']) assert.ok(group[0].includes(c), c)
      assert.ok(!group[0].some((c) => ['approve', 'groups'].includes(c)))
      assert.deepEqual(owner[0].slice(-3), ['unapprove', 'groups', 'backup'])
      await r.dm(OWNER, '/start')
      for (const c of ['approve <id>', 'unapprove <id>', 'groups']) assert.ok(r.sent.at(-1).text.includes(`/${c}`), c)
    },
  },
  {
    name: 'DM: non-owners get only /start, once; works with no owner set',
    run: async () => {
      const r = rig({ ownerId: '' })
      await r.dm(MEMBER, 'hello')
      await r.dm(MEMBER, '/help')
      assert.equal(r.sent.length, 0)
      await r.dm(MEMBER, '/start')
      await r.dm(MEMBER, '/start')
      assert.equal(r.sent.length, 1)
      assert.equal(r.sent[0].text, `I run games in groups. Add me to a group.\nYour Telegram ID: ${MEMBER}`)
      await r.dm(2, '/ping')
      assert.equal(r.sent.at(-1).text, 'pong')
      await r.add(MEMBER) // no owner to DM
      assert.equal(r.sent.length, 3)
      assert.equal(r.of('sendMessage').length, 0)
    },
  },
  {
    name: 'DM: with an owner set, strangers are pointed to the owner, no ID shown',
    run: async () => {
      const r = rig()
      await r.dm(MEMBER, '/start')
      assert.match(r.sent[0].text, /owner's approval/)
      assert.ok(!r.sent[0].text.includes(String(MEMBER)))
    },
  },
  {
    name: '@botname, ignored senders, anonymous admin, help',
    run: async () => {
      const r = rig()
      r.db.approveTgChat(GROUP, null)
      await r.say(3, '/ping@wcgbot')
      assert.equal(r.sent.length, 1)
      await r.say(3, '/ping@OtherBot')
      await r.say(3, '/ping', { from: { id: 9, is_bot: true } })
      await r.say(3, '/ping', { sender_chat: { id: -100999 } })
      await r.say(3, '/ping', { date: r.clock.now / 1000 - 121 })
      assert.equal(r.sent.length, 1)
      const anon = { sender_chat: { id: GID }, from: { id: 1087968824, is_bot: true } }
      await r.say(0, '/ping', anon)
      assert.equal(r.sent.at(-1).text, 'pong')
      await r.say(OWNER, '/help')
      const help = r.sent.at(-1).text
      assert.doesNotMatch(help, /WhatsApp/)
      for (const c of ['logo start', 'flag start', 'spell end', 'spell block|unblock']) assert.ok(help.includes(`/${c}`), c)
      assert.match(help, /\/ban \(reply to them\)/)

      await r.say(OWNER, '/ban', { reply_to_message: { from: { id: MEMBER, first_name: 'Eve', is_bot: false } } })
      assert.deepEqual(r.db.bans(GROUP), [String(MEMBER)])
      r.clock.now += 31_000 // past the router's command flood window
      await r.say(OWNER, '/admin')
      assert.match(r.sent.at(-1).text, /Owner: @1\n/)
      assert.deepEqual(r.sent.at(-1).mentions, ['tg:1', 'tg:2', 'tg:3'])
    },
  },
  {
    name: 'formatting: escaping, paired markers only',
    run: async () => {
      assert.equal(toHtml('a<b & *bold* _it_'), 'a&lt;b &amp; <b>bold</b> <i>it</i>')
      assert.equal(toHtml('2*3*4 snake_case_name * alone _ _ _'), '2*3*4 snake_case_name * alone _ _ _')
      assert.equal(toHtml('*A* _(start: *x*)_'), '<b>A</b> <i>(start: <b>x</b>)</i>')
      assert.equal(toHtml('_a *b_ c*'), '_a <b>b_ c</b>')
    },
  },
  {
    name: 'mentions: names escaped, longest first, no partial digits',
    run: async () => {
      const names = { 12: '<b>x', 123: '*Bo* @12', '-100500': 'Anonymous admin' }
      assert.equal(
        toHtml('@tg:12 @123 @1234 @tg:-100500', ['tg:12', 'tg:123', GROUP], (id) => names[id]),
        '<a href="tg://user?id=12">&lt;b&gt;x</a> <a href="tg://user?id=123">*Bo* @12</a> @1234 Anonymous admin',
      )
    },
  },
  {
    name: 'long messages split on newlines; 429 retried once; reply; react without a target ignored; errors scrubbed',
    run: async () => {
      const chunks = toChunks(Array(100).fill('*' + 'x'.repeat(98) + '*').join('\n'), [], () => {})
      assert.equal(chunks.length, 3)
      assert.ok(chunks.every((c) => c.startsWith('<b>') && c.endsWith('</b>')))
      assert.equal(toChunks('y'.repeat(9000), [], () => {}).length, 3)

      const calls = []
      const waits = []
      let fail = { error_code: 429, parameters: { retry_after: 2 } }
      const api = {
        sendMessage: async (...args) => {
          calls.push(args)
          if (fail) { const e = fail; fail = null; throw e }
        },
      }
      const send = createTelegramSender({ api, db: openDb(':memory:'), sleep: async (ms) => waits.push(ms) })
      await send(GROUP, { text: 'hi', quoted: { message_id: 7 } })
      assert.deepEqual(waits, [2000])
      assert.equal(calls.length, 2)
      assert.equal(calls[1][0], GID)
      assert.equal(calls[1][2].reply_parameters.message_id, 7)
      await send(GROUP, { react: { text: 'ok' } })
      assert.equal(calls.length, 2)
      fail = new Error('https://api.telegram.org/botSECRET/sendMessage')
      await assert.rejects(send(GROUP, { text: 'hi' }), (e) => !e.message.includes('SECRET'))
    },
  },
  {
    name: 'photo with caption, overflow follows; voice; neutral file names; 429 and failures',
    run: async () => {
      const calls = []
      let fail
      const record = (method) => async (...args) => {
        calls.push([method, ...args])
        if (fail) { const e = fail; fail = null; throw e }
      }
      const api = { sendPhoto: record('sendPhoto'), sendVoice: record('sendVoice'), sendMessage: record('sendMessage') }
      const send = createTelegramSender({ api, db: openDb(':memory:'), sleep: async () => {} })

      fail = { error_code: 429, parameters: { retry_after: 1 } }
      await send(GROUP, { text: '*hi*', imagePath: 'data/logos/Apple.jpg' })
      assert.deepEqual(calls.map((c) => c[0]), ['sendPhoto', 'sendPhoto'])
      assert.equal(calls[1][2].filename, 'image.jpg')
      assert.deepEqual(calls[1][3], { caption: '<b>hi</b>', parse_mode: 'HTML' })

      calls.length = 0
      await send(GROUP, { text: `${'a'.repeat(1000)}\n${'b'.repeat(100)}`, imagePath: 'x.jpg', quoted: { message_id: 7 } })
      assert.deepEqual(calls.map((c) => c[0]), ['sendPhoto', 'sendMessage'])
      assert.equal(calls[0][3].caption, 'a'.repeat(1000))
      assert.equal(calls[0][3].reply_parameters.message_id, 7)
      assert.equal(calls[1][2], 'b'.repeat(100))
      assert.equal(calls[1][3].reply_parameters, undefined)

      calls.length = 0
      await send(GROUP, { audioPath: 'data/spelling-cache/secretword.mp3' })
      assert.deepEqual(calls.map((c) => c[0]), ['sendVoice'])
      assert.equal(calls[0][2].filename, 'clip.mp3')
      fail = new Error('https://api.telegram.org/botSECRET/sendVoice')
      await assert.rejects(send(GROUP, { audioPath: 'x.mp3' }), (e) => !e.message.includes('SECRET'))
    },
  },
  {
    name: 'reactions: tick becomes thumbs up, empty clears, failure swallowed',
    run: async () => {
      const calls = []
      const api = { setMessageReaction: async (...args) => { calls.push(args); throw new Error('REACTION_INVALID') } }
      const send = createTelegramSender({ api, db: openDb(':memory:') })
      await send(GROUP, { react: { text: '✅', key: { message_id: 7 } } })
      await send(GROUP, { react: { text: '' }, quoted: { message_id: 8 } })
      assert.deepEqual(calls, [[GID, 7, [{ type: 'emoji', emoji: '👍' }]], [GID, 8, []]])
    },
  },
  {
    name: 'backticks become <code>, unformatted inside and never crossing tags',
    run: async () => {
      assert.equal(toHtml('*go*: `a_*b*_<` (30s)'), '<b>go</b>: <code>a_*b*_&lt;</code> (30s)')
      assert.equal(toHtml('*a `x` b* `'), '*a <code>x</code> b* `')
    },
  },
]

let failed = 0
for (const t of tests) {
  try {
    await t.run()
    console.log(`ok - ${t.name}`)
  } catch (e) {
    failed++
    console.error(`FAIL - ${t.name}\n${e.stack}`)
  }
}
if (failed) process.exit(1)
console.log(`telegram: ${tests.length} passed`)
