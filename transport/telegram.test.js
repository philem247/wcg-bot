import assert from 'node:assert/strict'

// config.js throws if PHONE_NUMBER is missing; set env before any import that touches it.
process.env.PHONE_NUMBER = '1234567890'
process.env.PREFIX = '/'

const { toHtml, toChunks, createTelegramSender, createTelegramHandlers } = await import('./telegram.js')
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
  const api = { getChatAdministrators: async () => [{ user: { id: 3, first_name: 'Ada', is_bot: false } }] }
  const platform = createTelegramPlatform({ api, db, ownerId, adminIds: ['2'] })
  const router = createRouter({ dict: { has: () => true, randomLetter: () => 'a' }, games, enqueue, db, platform })
  const clock = { now: 1_000_000_000_000 }
  const handlers = createTelegramHandlers({ router, platform, db, enqueue, games, clock: () => clock.now })
  const msg = (from, text, extra = {}) => ({
    chat: { id: GID, type: 'supergroup', title: 'Quiz' }, from: { id: from, first_name: `U${from}`, is_bot: false },
    text, date: clock.now / 1000, message_id: 1, ...extra,
  })
  const say = (from, text, extra) => handlers.onMessage(msg(from, text, extra), 'WcgBot')
  const dm = (from, text) => say(from, text, { chat: { id: from, type: 'private' } })
  const add = (by, status = 'member', before = 'left') => handlers.onMyChatMember({
    chat: { id: GID, type: 'supergroup', title: 'Quiz' }, from: { id: by },
    old_chat_member: { status: before }, new_chat_member: { status },
  })
  return { db, sent, games, handlers, clock, say, dm, add }
}

const tests = [
  {
    name: 'added by owner or global admin: approved; by anyone else: one line and a DM to the owner',
    run: async () => {
      for (const by of [1, 2]) {
        const r = rig()
        r.add(by)
        assert.equal(r.db.tgChat(GROUP).expires_at, null)
        assert.match(r.sent[0].text, /Thanks for adding me/)
      }
      const r = rig()
      r.add(MEMBER)
      assert.equal(r.db.tgChat(GROUP), undefined)
      assert.deepEqual(r.sent.map((m) => m.jid), [GROUP, 'tg:1'])
      assert.match(r.sent[0].text, /needs owner approval, id tg:-100500/)
      r.add(1, 'administrator', 'member') // a promotion is not an add
      assert.equal(r.db.tgChat(GROUP), undefined)

      // Unapproved: silent, nothing reaches the router, names not stored.
      await r.say(MEMBER, '/ping')
      await r.say(3, '/wcg start')
      await r.say(3, '/approve tg:-100500') // group admin is not the owner
      assert.equal(r.sent.length, 2)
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
      await r.dm(MEMBER, '/approve -100999')
      assert.equal(r.sent.length, before)
      assert.equal(r.db.tgChat('tg:-100999'), undefined)
      assert.ok(r.db.tgChat(GROUP))

      await r.dm(2, '/groups') // global admin
      assert.match(r.sent.at(-1).text, /tg:-100500 Quiz \(until \d{4}-\d\d-\d\d\)/)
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

      await r.say(OWNER, '/approve -100500') // in the group itself
      await r.say(3, '/ping')
      assert.equal(r.sent.at(-1).text, 'pong')
      r.games.set(GROUP, {})
      await r.dm(OWNER, '/unapprove -100500')
      assert.equal(r.games.size, 0)
      assert.equal(r.db.tgChat(GROUP), undefined)
    },
  },
  {
    name: 'supergroup migration keeps the approval',
    run: async () => {
      const r = rig()
      r.db.approveTgChat('tg:-5', null)
      await r.handlers.onMessage({ chat: { id: -5, type: 'group' }, migrate_to_chat_id: GID }, 'WcgBot')
      assert.equal(r.db.tgChat('tg:-5'), undefined)
      assert.ok(r.db.tgChat(GROUP))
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
      r.add(MEMBER) // no owner to DM
      assert.equal(r.sent.length, 3)
    },
  },
  {
    name: '@botname, ignored senders, anonymous admin, unsupported commands, help',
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
      for (const cmd of ['logo', 'flag', 'spell']) {
        await r.say(OWNER, `/${cmd} start`)
        assert.equal(r.sent.at(-1).text, `/${cmd} is coming soon.`)
      }
      assert.equal(r.games.size, 0)
      await r.say(OWNER, '/help')
      const help = r.sent.at(-1).text
      assert.doesNotMatch(help, /\/(logo|flag|spell)\b|WhatsApp/)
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
    name: 'long messages split on newlines; 429 retried once; reply; reactions dropped; errors scrubbed',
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
