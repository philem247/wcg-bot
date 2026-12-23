import assert from 'node:assert/strict'

// config.js throws if PHONE_NUMBER is missing; set env before any import that touches it.
process.env.PHONE_NUMBER = '1234567890'
process.env.OWNER = '15550000000'
process.env.ADMINS = '15550000001'

const { createWhatsAppPlatform } = await import('./platform-wa.js')

const pn = (n) => `${n}@s.whatsapp.net`
const OWN = '15550000000'
const GLOBAL = '15550000001'
const GADMIN = '15550000002'
const BOTADMIN = '15550000003'
const MEMBER = '15550000004'
const LID = '999888777@lid'

const make = (resolvePn) => createWhatsAppPlatform({ getGroupAdmins: async () => [pn(GADMIN)], resolvePn })

// [who, botAdmin, ownerOrGlobal, ownerOnly]
const ROLES = [
  [OWN, true, true, true],
  [GLOBAL, true, true, false],
  [GADMIN, true, false, false],
  [BOTADMIN, true, false, false],
  [MEMBER, false, false, false],
]

// Each way a sender can arrive: [label, sender, senderPn, resolvePn, resolvable]
const FORMS = (n) => [
  ['phone JID', pn(n), undefined, () => undefined, true],
  ['@lid + senderPn', LID, pn(n), () => undefined, true],
  ['@lid + resolvePn', LID, undefined, (j) => (j === LID ? pn(n) : undefined), true],
  ['@lid unresolvable', LID, undefined, () => undefined, false],
]

const tests = [
  {
    name: 'every role, every sender form',
    run: async () => {
      for (const [n, admin, global, owner] of ROLES) {
        for (const [label, sender, senderPn, resolvePn, ok] of FORMS(n)) {
          const p = make(resolvePn)
          const groupAdmins = await p.groupAdmins('g@g.us', true)
          const msg = `${n} ${label}`
          assert.equal(p.isBotAdmin({ sender, senderPn, isGroup: true, groupAdmins, extraAdmins: [BOTADMIN] }), ok && admin, msg)
          assert.equal(p.isOwnerOrGlobalAdmin(sender, senderPn), ok && global, msg)
          assert.equal(p.isOwnerOnly(sender, senderPn), ok && owner, msg)
          // Ban lookup never falls back to sender itself (wa.js always sets senderPn for phone senders).
          assert.equal(p.phoneNumber(sender, senderPn), label === 'phone JID' || !ok ? undefined : n, msg)
        }
      }
    },
  },
  {
    name: '@lid group admin matches in the @lid namespace',
    run: async () => {
      const p = make(() => undefined)
      assert.equal(p.isBotAdmin({ sender: LID, isGroup: true, groupAdmins: [LID], extraAdmins: [] }), true)
    },
  },
  {
    name: '@lid digits never match owner, global or bot admin',
    run: async () => {
      const p = make(() => undefined)
      for (const n of [OWN, GLOBAL, BOTADMIN]) {
        const sender = `${n}@lid`
        assert.equal(p.isBotAdmin({ sender, isGroup: true, groupAdmins: [], extraAdmins: [BOTADMIN] }), false)
        assert.equal(p.isOwnerOrGlobalAdmin(sender), false)
        assert.equal(p.isOwnerOnly(sender), false)
      }
    },
  },
  {
    name: 'DM: no group lookup, group admin rights do not apply',
    run: async () => {
      const p = createWhatsAppPlatform({ getGroupAdmins: async () => { throw new Error('queried a DM') } })
      assert.deepEqual(await p.groupAdmins(pn(GADMIN), false), [])
      assert.equal(p.isBotAdmin({ sender: pn(GADMIN), isGroup: false, groupAdmins: [pn(GADMIN)], extraAdmins: [] }), false)
    },
  },
  {
    name: 'mentioned user: phone JID, @lid, unresolvable, none',
    run: async () => {
      const p = make((j) => (j === LID ? pn(MEMBER) : undefined))
      const raw = (j) => ({ message: { extendedTextMessage: { contextInfo: { mentionedJid: [j] } } } })
      assert.deepEqual(p.mentionedUser(raw(pn(MEMBER))), { number: MEMBER })
      assert.deepEqual(p.mentionedUser(raw(LID)), { number: MEMBER })
      assert.deepEqual(p.mentionedUser(raw('111@lid')), { number: undefined })
      assert.equal(p.mentionedUser(undefined), undefined)
      assert.equal(p.mentionId(MEMBER), pn(MEMBER))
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
    console.error(`FAIL - ${t.name}`, e)
  }
}
process.exit(failed ? 1 : 0)
