// Everything about WhatsApp identity: who is owner/admin, phone numbers, @lid, mentions.
// Another platform (Telegram) swaps in its own object with these methods.
import { isAdmin, isAdminEither, toNumber } from './admin.js'
import { RISK_NOTICE } from './render.js'
import { OWNER, ADMINS } from '../config.js'

export function createWhatsAppPlatform({ getGroupAdmins, resolvePn = () => undefined }) {
  return {
    // Shown by /admin and /help.
    ownerId: OWNER,
    globalAdminIds: ADMINS,
    riskNotice: RISK_NOTICE,
    userArg: '@user',

    // Never query group metadata for a non-group JID: WhatsApp simply never answers,
    // so baileys blocks for its full 60s query timeout before the command can run.
    // Group admins are a group-only concept anyway; [] in a DM is the right answer,
    // and the OWNER/ADMINS/bot-admin checks still apply.
    async groupAdmins(jid, isGroup) {
      return isGroup ? await getGroupAdmins(jid) : []
    },

    // Also accepts db-stored bot admins (extraAdmins), and resolves a @lid sender's
    // phone-form JID via resolvePn when senderPn wasn't already supplied.
    isBotAdmin({ sender, senderPn, isGroup, groupAdmins, extraAdmins }) {
      return isAdminEither({ sender, senderPn: senderPn ?? resolvePn(sender), isGroup, groupAdmins, extraAdmins })
    },

    isOwnerOrGlobalAdmin(sender, senderPn) {
      const pn = senderPn ?? resolvePn(sender)
      return isAdmin({ sender: pn, isGroup: false, groupAdmins: [] }) || isAdmin({ sender, isGroup: false, groupAdmins: [] })
    },

    // OWNER only, global ADMINS excluded. @lid digits never count (see admin.js).
    isOwnerOnly(sender, senderPn) {
      return [senderPn ?? resolvePn(sender), sender].some((j) => j && !j.endsWith('@lid') && toNumber(j) === OWNER)
    },

    // sender may arrive as an @lid JID, so resolve to phone-form first.
    phoneNumber(sender, senderPn) {
      return toNumber(senderPn ?? resolvePn(sender))
    },

    // First @-mention in the raw message: undefined if there is none, else
    // { number }, where number is undefined for an unresolvable @lid.
    mentionedUser(raw) {
      const mentionedJid = raw?.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0]
      if (!mentionedJid) return undefined
      const pnJid = mentionedJid.endsWith('@lid') ? resolvePn(mentionedJid) : mentionedJid
      return { number: pnJid ? toNumber(pnJid) : undefined }
    },

    mentionId(number) {
      return `${number}@s.whatsapp.net`
    },
  }
}
