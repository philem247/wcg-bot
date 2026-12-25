import assert from 'node:assert/strict'

// config.js throws if PHONE_NUMBER is missing; set env before any import that touches it.
process.env.PHONE_NUMBER = '1234567890'

const { createDiscordPlatform } = await import('./platform-dc.js')

const platform = createDiscordPlatform({ ownerId: '1', adminIds: ['2'] })
const admin = async (sender, extra = {}) =>
  platform.isBotAdmin({ sender, isGroup: true, groupAdmins: await platform.groupAdmins('dc:100', true), ...extra })

platform.noteAdmin('dc:100', 'dc:3', true)
assert.equal(await admin('dc:3'), true)
assert.equal(await admin('dc:5'), false)
assert.equal(await admin('dc:1'), true)
assert.equal(await admin('dc:2'), true)
assert.equal(await admin('dc:5', { extraAdmins: ['5'] }), true)
assert.deepEqual(await platform.groupAdmins('dc:101', true), []) // other channel
assert.deepEqual(await platform.groupAdmins('dc:100', false), [])
platform.noteAdmin('dc:100', 'dc:3', false) // lost Manage Server
assert.equal(await admin('dc:3'), false)
assert.equal(platform.isOwnerOnly('dc:2'), false)
assert.equal(platform.phoneNumber('dc:5'), '5')
assert.equal(platform.mentionId('5'), 'dc:5')
assert.deepEqual(platform.mentionedUser({ targetUser: { id: '7' } }), { number: '7' })
assert.deepEqual(platform.mentionedUser({ mentions: { users: { first: () => ({ id: '8' }) } } }), { number: '8' })
assert.deepEqual(platform.mentionedUser({ targetUser: { id: '9', bot: true } }), { number: undefined })
assert.equal(platform.mentionedUser({}), undefined)
console.log('ok - discord platform')
