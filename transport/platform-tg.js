// Telegram identity: chats are "tg:-100..", users "tg:123". Same methods as platform-wa.js.
import { PREFIX, TELEGRAM_OWNER, TELEGRAM_ADMINS } from '../config.js'

const ADMIN_CACHE_MS = 5 * 60 * 1000
export const ANONYMOUS_NAME = 'Anonymous admin'

export function displayName(user) {
  const name = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || ''
  return name.replace(/\s+/g, ' ').trim().slice(0, 64)
}

export function createTelegramPlatform({ api, db, logger, ownerId = TELEGRAM_OWNER, adminIds = TELEGRAM_ADMINS }) {
  const adminCache = new Map() // jid -> { ts, admins }
  const names = new Map() // id -> name already stored, so unchanged names are not rewritten

  function rememberName(id, name) {
    id = String(id)
    if (!name || names.get(id) === name) return
    try {
      if (db.tgName(id) !== name) db.setTgName(id, name)
      names.set(id, name)
    } catch (e) {
      logger?.error({ err: e }, 'telegram: failed storing name')
    }
  }
  const rememberUser = (user) => { if (user?.id && !user.is_bot) rememberName(user.id, displayName(user)) }

  const idOf = (sender) => sender.slice(3)
  const isOwnerOrGlobalAdmin = (sender) => {
    const id = idOf(sender)
    return id === ownerId || adminIds.includes(id)
  }

  return {
    ownerId,
    globalAdminIds: adminIds,
    riskNotice: undefined,
    unsupported: new Set(),
    userArg: '(reply to them)',
    // Extra /help lines for the owner and global admins (handled in telegram.js).
    ownerHelp: [
      `▸ ${PREFIX}approve <id> [days] (private chat)`,
      `▸ ${PREFIX}unapprove <id> (private chat)`,
      `▸ ${PREFIX}groups (private chat)`,
    ],
    ownerOnlyHelp: [`▸ ${PREFIX}backup (private chat)`],
    rememberName,
    rememberUser,

    async groupAdmins(jid, isGroup) {
      if (!isGroup) return []
      const cached = adminCache.get(jid)
      if (cached && Date.now() - cached.ts < ADMIN_CACHE_MS) return cached.admins
      try {
        const members = await api.getChatAdministrators(Number(idOf(jid)))
        // Anonymous admins post as the chat, so listing their account would only unmask them.
        const admins = members.filter((m) => !m.user.is_bot && !m.is_anonymous).map((m) => {
          rememberUser(m.user)
          return `tg:${m.user.id}`
        })
        adminCache.set(jid, { ts: Date.now(), admins })
        return admins
      } catch (e) {
        logger?.warn(`telegram: admin lookup failed for ${jid}: ${e?.description ?? 'network error'}`)
        return cached?.admins ?? []
      }
    },

    // A negative sender is the chat itself: an anonymous admin (other channels are dropped earlier).
    isBotAdmin({ sender, isGroup, groupAdmins, extraAdmins = [] }) {
      if (isGroup && (sender.startsWith('tg:-') || groupAdmins?.includes(sender))) return true
      return isOwnerOrGlobalAdmin(sender) || extraAdmins.includes(idOf(sender))
    },

    isOwnerOrGlobalAdmin,
    isOwnerOnly: (sender) => idOf(sender) === ownerId,
    phoneNumber: (sender) => idOf(sender),

    // text_mention entity, else the replied-to user. { number: undefined } means
    // "someone was named but cannot be resolved", so typed digits are not used
    // (an @username containing digits must not target an unrelated id).
    mentionedUser(raw) {
      const named = raw?.entities?.find((e) => e.type === 'text_mention')?.user
      const reply = raw?.reply_to_message
      const replied = reply && !reply.sender_chat && !reply.forum_topic_created ? reply.from : undefined
      const user = named ?? (raw?.entities?.some((e) => e.type === 'mention') ? undefined : replied)
      if (user && !user.is_bot) {
        rememberUser(user)
        return { number: String(user.id) }
      }
      return user || raw?.entities?.some((e) => e.type === 'mention') ? { number: undefined } : undefined
    },

    mentionId: (number) => `tg:${number}`,
  }
}
