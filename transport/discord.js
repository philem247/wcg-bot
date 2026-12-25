// Discord transport: sending, slash commands and access control (servers need approval).
import { Client, Events, GatewayIntentBits, Partials, Options, PermissionFlagsBits, MessageFlags, ChannelType, Routes } from 'discord.js'
import { extname } from 'node:path'
import { parseCommand } from './commands.js'
import { createOutbox } from './outbox.js'
import { createDiscordPlatform } from './platform-dc.js'
import { KNOWN_COMMANDS } from './router.js'
import { PREFIX, DISCORD_CONTACT } from '../config.js'

const MAX_CHARS = 2000
const STALE_MS = 2 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const REMIND_BEFORE_MS = 3 * DAY_MS
const REMIND_EVERY_MS = 60 * 60 * 1000
const LOGIN_RETRY_MS = 60 * 1000
const GOODBYE = '👋 This server is no longer approved, so I am leaving. Goodbye.'
const DM_LINE = 'I run games in servers. Add me to a server.'
const CONTACT = DISCORD_CONTACT ? ` Contact ${DISCORD_CONTACT} for access.` : ''
const ACCESS = ['approve', 'unapprove', 'groups']

// WhatsApp-style *bold* / _italic_, only paired markers at word boundaries.
const BOLD = /(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\p{L}\p{N}*])/gu
const ITALIC = /(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu
const CODE = /(`[^`\n]+`)/

// Paired markers are set aside, everything else Discord would style is escaped.
const format = (part) => part
  .replace(BOLD, '\x01$1\x01')
  .replace(ITALIC, '\x02$1\x02')
  .replace(/[\\*_~|`]/g, '\\$&')
  .replace(/\]\(/g, ']\\(') // no masked links
  .replace(/^(\s*)(>|#|-(?=#? ))/gm, '$1\\$2')
  .replaceAll('\x01', '**')
  .replaceAll('\x02', '_')

export function toDiscord(text, mentions = []) {
  const out = text.split(CODE).map((part, i) => (i % 2 ? part : format(part))).join('')
  const ids = new Set(mentions.map((m) => String(m).replace(/^dc:/, '')))
  return out.replace(/@(?:dc:)?(\d+)/g, (all, id) => (ids.has(id) ? `<@${id}>` : all))
}

// Packs converted lines up to Discord's limit. Markers never span lines.
export function toChunks(text, mentions, max = MAX_CHARS) {
  const chunks = []
  let chunk = null
  const add = (line) => {
    if (chunk !== null && chunk.length + 1 + line.length <= max) return void (chunk += `\n${line}`)
    if (chunk !== null) chunks.push(chunk)
    chunk = line
  }
  for (const line of text.split('\n')) {
    const whole = toDiscord(line, mentions)
    if (whole.length <= max) add(whole)
    // Half size, because escaping can double a piece.
    else for (let i = 0; i < line.length; i += max / 2) add(toDiscord(line.slice(i, i + max / 2), mentions))
  }
  chunks.push(chunk)
  return chunks.filter((c) => c.trim() !== '')
}

// Only the listed users can be pinged: never @everyone, @here or a role.
const allowed = (content) => ({
  parse: [],
  users: [...new Set([...content.matchAll(/<@(\d+)>/g)].map((m) => m[1]))].slice(0, 100),
  repliedUser: false,
})

export function createDiscordSender({ api }) {
  return async function send(jid, { text, mentions, quoted, react, imagePath, audioPath }) {
    const channelId = jid.slice(3)
    if (react) {
      const messageId = react.key?.id ?? quoted?.id
      if (!messageId) return
      // Cosmetic: a failure (no Add Reactions permission) is dropped, not retried.
      // Empty text clears; the tick is the only reaction the bot uses.
      return (react.text ? api.react(channelId, messageId, react.text) : api.unreact(channelId, messageId, '✅')).catch(() => {})
    }
    if (!text && !imagePath && !audioPath) return
    // Upload names are fixed: the source file is named after the answer.
    const files = []
    if (audioPath) files.push({ attachment: audioPath, name: 'clip.mp3' })
    if (imagePath) files.push({ attachment: imagePath, name: `image${extname(imagePath).toLowerCase()}` })
    let reply = quoted?.id ? { reply: { messageReference: quoted.id, failIfNotExists: false } } : {}
    try {
      const chunks = text ? toChunks(text, mentions) : []
      // The files go on the first message, with the first chunk as their caption.
      for (let i = 0; i < Math.max(chunks.length, files.length ? 1 : 0); i++) {
        const content = chunks[i] ?? ''
        await api.send(channelId, { content, allowedMentions: allowed(content), ...(i === 0 && files.length ? { files } : {}), ...reply })
        reply = {}
      }
    } catch (e) {
      // Not rethrown: discord.js errors carry the request and its headers.
      throw new Error(`discord send failed: ${e?.code ?? e?.status ?? 'network error'}`)
    }
  }
}

const DESCRIPTIONS = {
  help: 'all commands', wcg: 'word chain', wrg: 'word chain, random letters', trivia: 'trivia quiz',
  scramble: 'word scramble', spell: 'spelling bee', logo: 'logo quiz', flag: 'guess the flag', ttt: 'TicTacToe', concentration: 'name things in a category',
  riddle: 'riddle quest', careerpath: 'guess the footballer', tourney: 'trivia tournament',
  wordle: 'wordle tournament', stats: 'scores', admin: 'list admins', pending: 'most rejected words',
  ping: 'check I am online', addword: 'add a word', delword: 'remove a word', promote: 'make a bot admin',
  demote: 'remove a bot admin', ban: 'ban from games', unban: 'lift a ban', bans: 'list bans',
  vacuum: 'compact the database', approve: 'approve a server', unapprove: 'remove a server and leave it',
  groups: 'list approved servers',
}
const USER_COMMANDS = new Set(['promote', 'demote', 'ban', 'unban'])
const OPTION_STRING = 3
const OPTION_USER = 6

export function slashCommands(unsupported = new Set()) {
  return [...KNOWN_COMMANDS, ...ACCESS].filter((name) => !unsupported.has(name)).map((name) => ({
    name,
    description: DESCRIPTIONS[name] ?? name,
    options: [USER_COMMANDS.has(name)
      ? { type: OPTION_USER, name: 'user', description: 'who', required: true }
      : { type: OPTION_STRING, name: 'args', description: 'extra words, e.g. start', required: false }],
    contexts: [0, 1], // server and bot DM
    integration_types: [0], // added to servers only
  }))
}

export function createDiscordHandlers({ router, platform, api, db, enqueue, games, logger, clock = Date.now }) {
  const greeted = new Set() // user ids already answered in DM, once per process
  const pressed = new Set() // button messages already acted on
  const channels = new Map() // channel jid -> server jid, to drop a server's games

  const say = (jid, text) => enqueue(jid, { text, mentions: [], kind: 'misc' })
  const approved = (row, now) => !!row && (row.expires_at === null || row.expires_at > now)
  const until = (ts) => (ts === null ? 'no expiry' : `until ${new Date(ts).toISOString().slice(0, 10)}`)
  const rows = () => db.tgChats().filter((r) => r.jid.startsWith('dc:')) // table shared with Telegram

  function dropGames(server) {
    for (const [jid, owner] of channels) if (owner === server) games.delete(jid)
  }

  async function attempt(what, fn) {
    try {
      await fn()
      return true
    } catch (e) {
      logger?.warn(`discord: ${what} failed: ${e?.code ?? e?.status ?? 'network error'}`)
      return false
    }
  }

  // Buttons: "f:<server>" forever, "m:<server>" 30 days, "r:<server>" remove.
  const dm = (userId, text, server, buttons) => attempt(`DM to ${userId}`, () => api.dm(userId, {
    content: toDiscord(text),
    allowedMentions: { parse: [] },
    components: [{
      type: 1,
      components: buttons.map(([label, action]) => ({ type: 2, style: action === 'r' ? 4 : 1, label, custom_id: `${action}:${server.slice(3)}` })),
    }],
  }))

  const announce = (server, text) => attempt(`message to ${server}`, () => api.announce(server.slice(3), { content: toDiscord(text), allowedMentions: { parse: [] } }))

  // Says goodbye directly: a queued message would go out after leaving.
  async function removeServer(server) {
    dropGames(server)
    const removed = db.removeTgChat(server)
    if (!api.guild(server.slice(3))) return removed
    await announce(server, GOODBYE)
    const left = await attempt(`leaving ${server}`, () => api.leave(server.slice(3)))
    return removed || left
  }

  // /approve, /unapprove, /groups. Owner and global admins, private chat only.
  async function accessCommand(jid, { cmd, args }, now) {
    if (cmd === 'groups') {
      const list = rows()
      return say(jid, list.length === 0
        ? 'No approved servers.'
        : list.map((r) => `${r.jid}${r.title ? ` ${r.title}` : ''} (${approved(r, now) ? '' : 'expired, '}${until(r.expires_at)})`).join('\n'))
    }
    const id = (args[0] ?? '').replace(/^dc:/i, '')
    const days = args[1] === undefined ? null : Number(args[1])
    if (!/^\d+$/.test(id) || (days !== null && !(Number.isInteger(days) && days > 0 && days <= 36500))) {
      return say(jid, `Use ${PREFIX}${cmd} <server id>${cmd === 'approve' ? ' [days]' : ''}`)
    }
    const server = `dc:${id}`
    if (cmd === 'unapprove') {
      return say(jid, (await removeServer(server)) ? `Removed ${server}.` : `${server} is not approved.`)
    }
    const expiresAt = days === null ? null : now + days * DAY_MS
    db.approveTgChat(server, expiresAt)
    say(jid, `Approved ${server} (${until(expiresAt)}).`)
  }

  // Common path for plain messages and slash commands. Returns a private note for
  // the sender when nothing was done, which only a slash command can show.
  async function receive({ jid, sender, guildId, guildName, text, isAdmin, raw }) {
    const now = clock()
    const isGroup = !!guildId
    const owner = platform.isOwnerOrGlobalAdmin(sender)

    if (!isGroup && !owner) {
      const line = platform.ownerId
        ? `${DM_LINE}\nServers need the owner's approval.${CONTACT}`
        : `${DM_LINE}\nYour Discord ID: ${sender.slice(3)}`
      if (!greeted.has(sender)) {
        greeted.add(sender)
        say(jid, line)
      }
      return line
    }

    const parsed = parseCommand(text, PREFIX)
    if (parsed && ACCESS.includes(parsed.cmd)) {
      // In a server, /groups would show other servers' ids to everyone there.
      if (!owner) return 'Only the owner can do that.'
      if (isGroup) return 'Use this in a private chat with me.'
      return accessCommand(jid, parsed, now)
    }

    if (isGroup) {
      const server = `dc:${guildId}`
      channels.set(jid, server)
      const row = db.tgChat(server)
      const note = `This server needs owner approval, id ${server}.${CONTACT}`
      if (!row) return note
      if (!approved(row, now)) {
        if (!row.notified) {
          db.markTgExpiryNotified(server)
          dropGames(server)
          say(jid, `This server's approval has expired. Ask the owner to renew it.${CONTACT} ID: ${server}`)
        }
        return note
      }
      if (guildName && guildName !== row.title) db.setTgChatTitle(server, guildName)
      if (isAdmin !== undefined) platform.noteAdmin(jid, sender, isAdmin)
    }

    await router.handleMessage({ jid, sender, text, isGroup, raw }, now)
  }

  async function onButton(interaction) {
    const match = /^([fmr]):(\d+)$/.exec(interaction.customId ?? '')
    const note = (content) => attempt('answering a button', () => interaction.reply({ content, flags: MessageFlags.Ephemeral }))
    if (!match || !platform.isOwnerOrGlobalAdmin(`dc:${interaction.user.id}`)) return void await note('Not allowed.')
    const [, action, guildId] = match
    const key = interaction.message.id
    if (pressed.has(key)) return void await note('Already done.')
    pressed.add(key)
    // Acknowledged first: leaving can take longer than the 3 seconds allowed.
    await attempt('answering a button', () => interaction.deferUpdate())

    const server = `dc:${guildId}`
    const row = db.tgChat(server)
    const name = row?.title ?? api.guild(guildId)?.name
    const label = name ? `${name} (${server})` : server
    let outcome
    if (action === 'r') {
      await removeServer(server)
      outcome = `Removed ${label}.`
    } else if (!api.guild(guildId)) {
      // An old button must not approve a server the bot is no longer in.
      outcome = `I am no longer in ${label}. Nothing changed.`
    } else {
      const now = clock()
      const expiresAt = action === 'f' ? null : Math.max(now, row?.expires_at ?? now) + 30 * DAY_MS
      db.approveTgChat(server, expiresAt, api.guild(guildId).name)
      outcome = `Approved ${label} (${until(expiresAt)}).`
    }
    await attempt('editing a button message', () => interaction.editReply({ content: toDiscord(outcome), components: [], allowedMentions: { parse: [] } }))
  }

  return {
    async onMessage(message) {
      if (message.author.bot || message.system || message.webhookId) return
      if (!message.content || clock() - message.createdTimestamp > STALE_MS) return
      await receive({
        jid: `dc:${message.channelId}`,
        sender: `dc:${message.author.id}`,
        guildId: message.guildId,
        guildName: message.guild?.name,
        text: message.content.trim(),
        isAdmin: message.member?.permissions.has(PermissionFlagsBits.ManageGuild),
        raw: message,
      })
    },

    async onInteraction(interaction) {
      if (interaction.isButton()) return onButton(interaction)
      if (!interaction.isChatInputCommand()) return
      const ack = (content) => attempt('acknowledging a command', () => interaction.reply({ content, flags: MessageFlags.Ephemeral }))
      if (interaction.guildId && !interaction.inCachedGuild()) return void await ack('Add me to the server as a bot first.')

      const jid = `dc:${interaction.channelId}`
      const sender = `dc:${interaction.user.id}`
      const owner = platform.isOwnerOrGlobalAdmin(sender)
      const server = interaction.guildId && `dc:${interaction.guildId}`
      const run = () => {
        const target = interaction.options.getUser('user') ?? undefined
        const args = target ? '' : (interaction.options.getString('args') ?? '')
        return receive({
          jid,
          sender,
          guildId: interaction.guildId,
          guildName: interaction.guild?.name,
          text: `${PREFIX}${interaction.commandName} ${args}`.trim(),
          isAdmin: interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false,
          raw: target ? { targetUser: target } : {},
        })
      }
      // Acknowledged before the work, which has no 3 second promise. Commands
      // that end in a private note are quick, so those reply with it instead.
      const blocked = server
        ? ACCESS.includes(interaction.commandName) || !approved(db.tgChat(server), clock())
        : !owner
      if (!server && !owner) greeted.add(sender) // the private note is the answer
      if (blocked) return void await ack((await run()) ?? '👍')
      await ack('👍')
      await run()
    },

    // Who added the bot needs the View Audit Log permission to see, but who owns
    // the server does not: the owner's own servers are approved at once, every
    // other one waits.
    async onGuildCreate(guild) {
      const server = `dc:${guild.id}`
      if (approved(db.tgChat(server), clock())) return
      if (platform.isOwnerOrGlobalAdmin(`dc:${guild.ownerId}`)) {
        db.approveTgChat(server, null, guild.name)
        if (platform.ownerId) await dm(platform.ownerId, `Approved your server: ${guild.name} (${server})`, server, [['30 days', 'm'], ['Forever', 'f'], ['Remove', 'r']])
        return
      }
      logger?.info(`discord: added to unapproved server ${server}`)
      await announce(server, `This server needs owner approval, id ${server}.${CONTACT}`)
      if (!platform.ownerId) return
      const sent = await dm(platform.ownerId, `Approval needed: ${guild.name} (${server})`, server, [['Forever', 'f'], ['30 days', 'm'], ['Reject', 'r']])
      if (sent) db.setSetting('dc', `asked:${guild.id}`, '1')
    },

    onGuildDelete(guild) {
      dropGames(`dc:${guild.id}`)
    },

    // Servers that added the bot while it was offline send no "added" event.
    async onReady(guilds) {
      for (const guild of guilds) {
        if (!db.tgChat(`dc:${guild.id}`) && !db.getSetting('dc', `asked:${guild.id}`)) await this.onGuildCreate(guild)
      }
    },

    // DMs the owner once about each approval ending within 3 days.
    async remindExpiring() {
      if (!platform.ownerId) return
      const now = clock()
      for (const r of rows()) {
        if (r.reminded || r.expires_at === null || r.expires_at <= now || r.expires_at > now + REMIND_BEFORE_MS) continue
        const text = `Approval ends soon: ${r.title ?? 'a server'} (${r.jid}), ${until(r.expires_at)}.`
        if (await dm(platform.ownerId, text, r.jid, [['+30 days', 'm'], ['Forever', 'f']])) db.markTgReminded(r.jid)
      }
    },
  }
}

function createClient() {
  return new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages],
    partials: [Partials.Channel], // DMs
    // The host has little memory: keep almost nothing.
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: 0,
      ReactionManager: 0,
      PresenceManager: 0,
      VoiceStateManager: 0,
      GuildEmojiManager: 0,
      GuildStickerManager: 0,
      UserManager: 0,
      // Not 0: a message's author permissions are read from this cache.
      GuildMemberManager: { maxSize: 50, keepOverLimit: (m) => m.id === m.client.user.id },
    }),
  })
}

export function createDiscord({ token, db, games, logger, makeRouter }) {
  const safe = (e) => String(e?.stack ?? e?.message ?? e).replaceAll(token, '***')
  let client
  const channel = async (id) => client.channels.cache.get(id) ?? client.channels.fetch(id)
  const api = {
    send: async (channelId, payload) => (await channel(channelId)).send(payload),
    react: async (channelId, messageId, emoji) => (await channel(channelId)).messages.react(messageId, emoji),
    unreact: async (channelId, messageId, emoji) => client.rest.delete(Routes.channelMessageOwnReaction(channelId, messageId, encodeURIComponent(emoji))),
    dm: (userId, payload) => client.users.send(userId, payload),
    guild: (id) => client.guilds.cache.get(id),
    leave: (id) => client.guilds.cache.get(id)?.leave(),
    // The system channel, else the first text channel the bot may write in.
    async announce(guildId, payload) {
      const guild = client.guilds.cache.get(guildId)
      const writable = (c) => c?.type === ChannelType.GuildText && guild.members.me &&
        c.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])
      const target = writable(guild?.systemChannel) ? guild.systemChannel : guild?.channels.cache.find(writable)
      await target?.send(payload)
    },
  }

  const platform = createDiscordPlatform()
  const outbox = createOutbox({ sendFn: createDiscordSender({ api }), logger, isReady: () => !!client?.isReady(), perChatGapMs: 1200, globalPerSecond: 20 })
  const router = makeRouter({ platform, enqueue: outbox.enqueue })
  const handlers = createDiscordHandlers({ router, platform, api, db, enqueue: outbox.enqueue, games, logger })
  const guard = (what, fn) => (...args) => {
    Promise.resolve().then(() => fn(...args)).catch((e) => logger.error(`discord: ${what} failed: ${safe(e)}`))
  }
  const remind = guard('reminder', () => handlers.remindExpiring())

  let stopped = false
  let retry
  let reminders
  async function onReady(ready) {
    logger.info(`Discord connected as ${ready.user.tag}`)
    reminders ??= setInterval(remind, REMIND_EVERY_MS)
    await ready.application.commands.set(slashCommands(platform.unsupported))
      .catch((e) => logger.warn(`discord: could not set the slash commands: ${safe(e)}`))
    if (platform.ownerId) {
      await api.dm(platform.ownerId, { content: '✅ Bot is online.' })
        .catch((e) => logger.warn(`discord: startup DM failed: ${safe(e)}`))
    }
    await handlers.onReady([...ready.guilds.cache.values()])
    remind()
  }

  async function connect() {
    client = createClient()
    client.once(Events.ClientReady, guard('startup', onReady))
    client.on(Events.MessageCreate, guard('message', (m) => handlers.onMessage(m)))
    client.on(Events.InteractionCreate, guard('command', (i) => handlers.onInteraction(i)))
    client.on(Events.GuildCreate, guard('server join', (g) => handlers.onGuildCreate(g)))
    client.on(Events.GuildDelete, guard('server leave', (g) => handlers.onGuildDelete(g)))
    // Without listeners an 'error' event would end the whole process.
    client.on(Events.Error, (e) => logger.error(`discord: ${safe(e)}`))
    client.on(Events.ShardError, (e) => logger.warn(`discord: connection error: ${safe(e)}`))
    client.on(Events.Invalidated, () => logger.error('discord: session invalidated, restart the bot'))
    try {
      await client.login(token)
    } catch (e) {
      client.destroy().catch(() => {})
      // A bad token or a missing intent will not fix itself.
      const fatal = e?.code === 'TokenInvalid' || e?.status === 401 || /disallowed intents|authentication failed/i.test(e?.message)
      const hint = /disallowed intents/i.test(e?.message) ? ' (turn on Message Content Intent in the Developer Portal)' : ''
      logger.error(`discord: login failed${fatal ? '' : ', retrying in 60s'}: ${String(e?.message).replaceAll(token, '***')}${hint}`)
      if (!fatal && !stopped) retry = setTimeout(guard('login', connect), LOGIN_RETRY_MS)
    }
  }
  outbox.start()
  guard('login', connect)()

  return {
    enqueue: outbox.enqueue,
    stop() {
      stopped = true
      clearTimeout(retry)
      clearInterval(reminders)
      outbox.stop()
      client?.destroy().catch((e) => logger.warn(`discord: stop failed: ${safe(e)}`))
    },
  }
}
