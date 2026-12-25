// Discord identity: chats are "dc:<channelId>", users "dc:<userId>". Same methods as platform-wa.js.
import { PREFIX, DISCORD_OWNER, DISCORD_ADMINS } from '../config.js'

export function createDiscordPlatform({ ownerId = DISCORD_OWNER, adminIds = DISCORD_ADMINS } = {}) {
  // Listing a server's members needs a privileged intent, so admins are learned
  // from their own messages and commands, which always arrive before the check.
  // ponytail: /admin lists only admins seen since the last restart.
  const seen = new Map() // jid -> Set of admin ids

  const idOf = (sender) => sender.slice(3)
  const isOwnerOrGlobalAdmin = (sender) => {
    const id = idOf(sender)
    return id === ownerId || adminIds.includes(id)
  }

  return {
    ownerId,
    globalAdminIds: adminIds,
    riskNotice: undefined,
    unsupported: new Set(['logo', 'flag', 'spell']), // images and audio: stage C2
    userArg: '(pick the user)',
    // Extra /help lines for the owner and global admins (handled in discord.js).
    ownerHelp: [
      `▸ ${PREFIX}approve <server id> [days] (private chat)`,
      `▸ ${PREFIX}unapprove <server id> (private chat)`,
      `▸ ${PREFIX}groups (private chat)`,
    ],

    noteAdmin(jid, sender, isAdmin) {
      let set = seen.get(jid)
      if (!set) seen.set(jid, (set = new Set()))
      if (isAdmin) set.add(sender)
      else set.delete(sender)
    },
    async groupAdmins(jid, isGroup) {
      return isGroup ? [...(seen.get(jid) ?? [])] : []
    },

    isBotAdmin({ sender, isGroup, groupAdmins, extraAdmins = [] }) {
      if (isGroup && groupAdmins?.includes(sender)) return true
      return isOwnerOrGlobalAdmin(sender) || extraAdmins.includes(idOf(sender))
    },

    isOwnerOrGlobalAdmin,
    isOwnerOnly: (sender) => idOf(sender) === ownerId,
    phoneNumber: (sender) => idOf(sender),

    // raw is a message, or { targetUser } from a slash command's user picker.
    mentionedUser(raw) {
      const user = raw?.targetUser ?? raw?.mentions?.users?.first()
      if (!user) return undefined
      return { number: user.bot ? undefined : String(user.id) }
    },

    mentionId: (number) => `dc:${number}`,
  }
}
