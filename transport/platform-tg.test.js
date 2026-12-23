import assert from 'node:assert/strict'

// config.js throws if PHONE_NUMBER is missing; set env before any import that touches it.
process.env.PHONE_NUMBER = '1234567890'

const { createTelegramPlatform } = await import('./platform-tg.js')
const { openDb } = await import('../store/db.js')

const GROUP = 'tg:-100500'
const member = (id, extra = {}) => ({ user: { id, first_name: `U${id}`, is_bot: false }, ...extra })

function make() {
  const db = openDb(':memory:')
  let lookups = 0
  const api = {
    getChatAdministrators: async () => {
      lookups++
      return [member(3), member(7, { is_anonymous: true }), { user: { id: 8, is_bot: true } }]
    },
  }
  const platform = createTelegramPlatform({ api, db, ownerId: '1', adminIds: ['2'] })
  return { db, platform, lookups: () => lookups }
}

const tests = [
  {
    name: 'roles, including anonymous admin; admin list cached',
    run: async () => {
      const { db, platform: p, lookups } = make()
      const groupAdmins = await p.groupAdmins(GROUP, true)
      assert.deepEqual(groupAdmins, ['tg:3']) // anonymous and bot admins left out
      await p.groupAdmins(GROUP, true)
      assert.equal(lookups(), 1)
      assert.deepEqual(await p.groupAdmins('tg:4', false), [])
      assert.equal(db.tgName('3'), 'U3')

      // [sender, botAdmin, ownerOrGlobal, ownerOnly]
      for (const [sender, admin, global, owner] of [
        ['tg:1', true, true, true],
        ['tg:2', true, true, false],
        ['tg:3', true, false, false],
        ['tg:4', true, false, false], // /promote'd
        [GROUP, true, false, false], // anonymous admin
        ['tg:5', false, false, false],
      ]) {
        assert.equal(p.isBotAdmin({ sender, isGroup: true, groupAdmins, extraAdmins: ['4'] }), admin, sender)
        assert.equal(p.isOwnerOrGlobalAdmin(sender), global, sender)
        assert.equal(p.isOwnerOnly(sender), owner, sender)
      }
      assert.equal(p.phoneNumber('tg:5'), '5')
      assert.equal(p.mentionId('5'), 'tg:5')
    },
  },
  {
    name: 'target: text_mention, else reply; never digits out of an @username',
    run: async () => {
      const { db, platform: p } = make()
      const from = { id: 9, first_name: 'Nine', is_bot: false }
      assert.deepEqual(p.mentionedUser({ reply_to_message: { from } }), { number: '9' })
      assert.equal(db.tgName('9'), 'Nine')
      assert.deepEqual(p.mentionedUser({ entities: [{ type: 'text_mention', user: { id: 6, first_name: 'Six' } }], reply_to_message: { from } }), { number: '6' })
      assert.deepEqual(p.mentionedUser({ entities: [{ type: 'mention' }], reply_to_message: { from } }), { number: undefined })
      assert.deepEqual(p.mentionedUser({ reply_to_message: { from: { id: 8, is_bot: true } } }), { number: undefined })
      assert.equal(p.mentionedUser({ reply_to_message: { from, sender_chat: { id: -100500 } } }), undefined)
      assert.equal(p.mentionedUser({}), undefined)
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
console.log(`platform-tg: ${tests.length} passed`)
