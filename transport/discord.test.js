import assert from 'node:assert/strict'

// config.js throws if PHONE_NUMBER is missing; set env before any import that touches it.
process.env.PHONE_NUMBER = '1234567890'
process.env.PREFIX = '/'

const { toDiscord, toChunks, createDiscordSender, createDiscordHandlers, slashCommands } = await import('./discord.js')
const { createDiscordPlatform } = await import('./platform-dc.js')
const { createRouter } = await import('./router.js')
const { openDb } = await import('../store/db.js')

const DAY = 24 * 60 * 60 * 1000
const GUILD = '900'
const SERVER = `dc:${GUILD}`
const CHANNEL = 'dc:100'

// Real router and platform over an in-memory db and a fake api.
function rig() {
  const db = openDb(':memory:')
  const sent = []
  const games = new Map()
  const enqueue = (jid, m) => sent.push({ jid, ...m })
  const calls = [] // [method, ...args]
  const state = { member: true }
  const record = (method) => async (...args) => { calls.push([method, ...args]) }
  const api = {
    dm: record('dm'),
    announce: record('announce'),
    leave: record('leave'),
    guild: () => (state.member ? { id: GUILD, name: 'Quiz' } : undefined),
  }
  const platform = createDiscordPlatform({ ownerId: '1', adminIds: ['2'] })
  const router = createRouter({ dict: { has: () => true, randomLetter: () => 'a' }, games, enqueue, db, platform })
  const clock = { now: 1_000_000_000_000 }
  const handlers = createDiscordHandlers({ router, platform, api, db, enqueue, games, clock: () => clock.now })
  const say = (user, content, extra = {}) => handlers.onMessage({
    author: { id: String(user), bot: false }, content, createdTimestamp: clock.now, channelId: '100', guildId: GUILD,
    guild: { name: 'Quiz' }, member: { permissions: { has: () => user === 3 } }, mentions: { users: { first: () => undefined } }, ...extra,
  })
  const dm = (user, content) => say(user, content, { channelId: `7${user}`, guildId: null, guild: null, member: null })
  const slash = async (user, commandName, { args = null, target = null, guildId = GUILD } = {}) => {
    const replies = []
    await handlers.onInteraction({
      isButton: () => false, isChatInputCommand: () => true, inCachedGuild: () => true,
      commandName, guildId, channelId: guildId ? '100' : `7${user}`, user: { id: String(user) }, guild: guildId ? { name: 'Quiz' } : null,
      memberPermissions: { has: () => user === 3 },
      options: { getUser: () => target, getString: () => args },
      reply: async (r) => replies.push({ ...r, sentBefore: sent.length }),
    })
    return replies
  }
  let messageId = 0
  const press = async (user, customId, id = ++messageId) => {
    const out = []
    await handlers.onInteraction({
      isButton: () => true, customId, user: { id: String(user) }, message: { id },
      reply: async (r) => out.push(r.content), deferUpdate: async () => {}, editReply: async (r) => out.push(r.content),
    })
    return out
  }
  const of = (method) => calls.filter((c) => c[0] === method).map((c) => c.slice(1))
  const buttons = (call) => call[1].components[0].components.map((b) => b.label)
  return { db, api, sent, games, handlers, clock, state, say, dm, slash, press, of, buttons }
}

const tests = [
  {
    name: 'a server the owner owns is approved at once',
    run: async () => {
      const r = rig()
      await r.handlers.onGuildCreate({ id: GUILD, name: 'Mine', ownerId: '1' })
      assert.equal(r.db.tgChat(`dc:${GUILD}`).expires_at, null)
      assert.equal(r.of('announce').length, 0)
      assert.deepEqual(r.buttons(r.of('dm')[0]), ['30 days', 'Forever', 'Remove'])
    },
  },
  {
    name: 'new server: pending, notice and buttons to the owner; silent until approved',
    run: async () => {
      const r = rig()
      await r.handlers.onGuildCreate({ id: GUILD, name: 'Quiz' })
      assert.match(r.of('announce')[0][1].content, /needs owner approval, id dc:900/)
      assert.equal(r.of('dm')[0][0], '1')
      assert.deepEqual(r.buttons(r.of('dm')[0]), ['Forever', '30 days', 'Reject'])
      await r.handlers.onReady([{ id: GUILD, name: 'Quiz' }]) // already asked
      assert.equal(r.of('dm').length, 1)

      await r.say(3, '/ping')
      const [reply] = await r.slash(3, 'ping')
      assert.match(reply.content, /needs owner approval/)
      assert.equal(r.sent.length, 0)

      assert.deepEqual(await r.press(3, 'f:900'), ['Not allowed.'])
      const [outcome] = await r.press(1, 'f:900', 50)
      assert.match(outcome, /Approved Quiz \(dc:900\) \(no expiry\)/)
      assert.deepEqual(await r.press(1, 'f:900', 50), ['Already done.'])
      await r.say(3, '/ping')
      assert.equal(r.sent.at(-1).text, 'pong')

      r.games.set(CHANNEL, {})
      await r.press(2, 'r:900')
      assert.equal(r.db.tgChat(SERVER), undefined)
      assert.equal(r.games.size, 0)
      assert.deepEqual(r.of('leave'), [[GUILD]])
      assert.match(r.of('announce').at(-1)[1].content, /Goodbye/)
      r.state.member = false
      assert.match((await r.press(1, 'f:900'))[0], /no longer in/)
      assert.equal(r.db.tgChat(SERVER), undefined)
    },
  },
  {
    name: 'slash commands: acknowledged first, admins only, args and user picker reach the router',
    run: async () => {
      const r = rig()
      r.db.approveTgChat(SERVER, null)
      const [ack] = await r.slash(3, 'ping')
      assert.equal(ack.content, '👍')
      assert.ok(ack.flags)
      assert.equal(ack.sentBefore, 0)
      assert.equal(r.sent.at(-1).text, 'pong')
      await r.slash(5, 'ping')
      assert.equal(r.sent.at(-1).text, 'Only admins and owners can use bot commands.')
      await r.slash(3, 'ban', { target: { id: '5', bot: false } })
      assert.equal(r.sent.at(-1).text, 'Only the owner can ban.')
      await r.slash(1, 'ban', { target: { id: '5', bot: false } })
      assert.deepEqual(r.db.bans(CHANNEL), ['5'])
      assert.equal(toDiscord(r.sent.at(-1).text, r.sent.at(-1).mentions), 'Banned <@5> from games.')
      await r.slash(1, 'logo', { args: 'start' })
      assert.doesNotMatch(r.sent.at(-1).text, /coming soon/)
      r.games.delete(CHANNEL)
      await r.slash(3, 'wcg', { args: 'start' })
      assert.ok(r.games.has(CHANNEL))
      await r.say(5, 'join')
      assert.match(r.sent.at(-1).text, /dc:5|joined/i)
      await r.slash(2, 'help')
      assert.doesNotMatch(r.sent.at(-1).text, /WhatsApp|\/backup/)
      for (const c of ['/logo', '/flag', '/spell']) assert.ok(r.sent.at(-1).text.includes(c), c)
      assert.ok(r.sent.at(-1).text.includes('/approve <server id>'))
    },
  },
  {
    name: '/approve, /groups and reminders: owner, private chat, Discord rows only; expiry',
    run: async () => {
      const r = rig()
      r.db.approveTgChat('tg:-100500', r.clock.now + DAY, 'Telegram group')
      await r.dm(1, '/approve dc:900 30')
      assert.equal(r.db.tgChat(SERVER).expires_at, r.clock.now + 30 * DAY)
      await r.dm(1, '/approve -100500')
      assert.match(r.sent.at(-1).text, /Use \/approve <server id>/)
      await r.slash(1, 'groups', { guildId: null })
      assert.match(r.sent.at(-1).text, /^dc:900 \(until/)
      assert.doesNotMatch(r.sent.at(-1).text, /tg:/)
      const [refused] = await r.slash(1, 'groups')
      assert.equal(refused.content, 'Use this in a private chat with me.')
      const before = r.sent.length
      await r.say(3, '/unapprove 900')
      assert.ok(r.db.tgChat(SERVER))
      assert.equal(r.sent.length, before)

      await r.handlers.remindExpiring()
      assert.equal(r.of('dm').length, 0) // the Telegram row is Telegram's
      r.clock.now += 28 * DAY
      await r.handlers.remindExpiring()
      await r.handlers.remindExpiring()
      assert.equal(r.of('dm').length, 1)
      assert.deepEqual(r.buttons(r.of('dm')[0]), ['+30 days', 'Forever'])

      await r.say(3, '/ping')
      r.games.set(CHANNEL, {})
      r.clock.now += 3 * DAY
      const n = r.sent.length
      await r.say(3, '/ping')
      await r.say(3, '/ping')
      assert.equal(r.sent.length, n + 1)
      assert.match(r.sent.at(-1).text, /expired/)
      assert.equal(r.games.size, 0)
    },
  },
  {
    name: 'ignored: bots, self, stale; DMs from strangers get one line',
    run: async () => {
      const r = rig()
      r.db.approveTgChat(SERVER, null)
      await r.say(3, '/ping', { author: { id: '9', bot: true } })
      await r.say(3, '/ping', { createdTimestamp: r.clock.now - 3 * 60 * 1000 })
      assert.equal(r.sent.length, 0)
      await r.dm(5, 'hi')
      await r.dm(5, '/help')
      assert.equal(r.sent.length, 1)
      assert.match(r.sent[0].text, /owner's approval/)
      const [reply] = await r.slash(6, 'help', { guildId: null })
      assert.match(reply.content, /owner's approval/)
      assert.equal(r.sent.length, 1)
      await r.dm(2, '/ping')
      assert.equal(r.sent.at(-1).text, 'pong')
    },
  },
  {
    name: 'formatting: bold, italic, escaping, mentions',
    run: async () => {
      assert.equal(toDiscord('*bold* _it_ *a_b*'), '**bold** _it_ **a\\_b**')
      assert.equal(toDiscord('2*3 _ _ _ ~~x~~ ||y||'), '2\\*3 \\_ \\_ \\_ \\~\\~x\\~\\~ \\|\\|y\\|\\|')
      assert.equal(toDiscord('> q\n# h\n- l\n[a](http://x)'), '\\> q\n\\# h\n\\- l\n[a]\\(http://x)')
      assert.equal(toDiscord('`a_*b` c`'), '`a_*b` c\\`')
      assert.equal(toDiscord('@dc:12 @12 @123', ['dc:12']), '<@12> <@12> @123')
    },
  },
  {
    name: 'sending: split at 2000, only listed users pinged, reply, errors scrubbed',
    run: async () => {
      assert.equal(toChunks(Array(50).fill('x'.repeat(100)).join('\n'), []).length, 3)
      assert.ok(toChunks('*'.repeat(9000), []).every((c) => c.length <= 2000))
      const calls = []
      let fail
      const send = createDiscordSender({ api: { send: async (...args) => { if (fail) throw fail; calls.push(args) } } })
      await send(CHANNEL, { text: '@everyone @dc:5', mentions: ['dc:5'], quoted: { id: '42' } })
      assert.equal(calls[0][0], '100')
      assert.deepEqual(calls[0][1].allowedMentions, { parse: [], users: ['5'], repliedUser: false })
      assert.equal(calls[0][1].reply.messageReference, '42')
      await send(CHANNEL, { react: { text: 'ok' } }) // no target
      assert.equal(calls.length, 1)
      fail = Object.assign(new Error('token SECRET'), { code: 50013 })
      await assert.rejects(send(CHANNEL, { text: 'hi' }), (e) => e.message === 'discord send failed: 50013')
    },
  },
  {
    name: 'files: neutral names, caption on the first message, upload failure is scrubbed',
    run: async () => {
      const calls = []
      let fail
      const send = createDiscordSender({ api: { send: async (...args) => { if (fail) throw fail; calls.push(args[1]) } } })
      await send(CHANNEL, { audioPath: '/x/necessary.mp3' })
      assert.deepEqual(calls[0].files, [{ attachment: '/x/necessary.mp3', name: 'clip.mp3' }])
      assert.equal(calls[0].content, '')
      await send(CHANNEL, { imagePath: '/x/Nigeria.PNG', text: '*who?* @dc:5', mentions: ['dc:5'] })
      assert.deepEqual(calls[1].files, [{ attachment: '/x/Nigeria.PNG', name: 'image.png' }])
      assert.equal(calls[1].content, '**who?** <@5>')
      assert.deepEqual(calls[1].allowedMentions.users, ['5'])
      await send(CHANNEL, { imagePath: '/x/3M.jpg', text: Array(50).fill('x'.repeat(100)).join('\n') })
      assert.deepEqual(calls.slice(2).map((c) => !!c.files), [true, false, false])
      fail = Object.assign(new Error('token SECRET'), { code: 50013 })
      await assert.rejects(send(CHANNEL, { audioPath: 'a.mp3' }), (e) => e.message === 'discord send failed: 50013')
    },
  },
  {
    name: 'reactions: added, cleared, failure swallowed',
    run: async () => {
      const calls = []
      const api = {
        react: async (...args) => { calls.push(['react', ...args]); throw new Error('Missing Permissions') },
        unreact: async (...args) => { calls.push(['unreact', ...args]) },
      }
      const send = createDiscordSender({ api })
      await send(CHANNEL, { react: { text: '✅', key: { id: '7' } } })
      await send(CHANNEL, { react: { text: '' }, quoted: { id: '8' } })
      assert.deepEqual(calls, [['react', '100', '7', '✅'], ['unreact', '100', '8', '✅']])
    },
  },
  {
    name: 'slash command list',
    run: async () => {
      const list = slashCommands(createDiscordPlatform().unsupported)
      const names = list.map((c) => c.name)
      for (const c of ['wcg', 'trivia', 'logo', 'flag', 'spell', 'approve', 'groups', 'ban']) assert.ok(names.includes(c), c)
      assert.ok(!names.includes('backup'))
      assert.ok(list.length <= 100 && list.every((c) => /^[a-z]{1,32}$/.test(c.name) && c.description && c.options.length === 1))
      assert.equal(list.find((c) => c.name === 'ban').options[0].type, 6)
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
