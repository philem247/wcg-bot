// Telegram transport: sending, access control (groups need approval) and long polling.
import { Bot, InputFile } from 'grammy'
import { parseCommand } from './commands.js'
import { createOutbox } from './outbox.js'
import { createTelegramPlatform, ANONYMOUS_NAME } from './platform-tg.js'
import { PREFIX, TELEGRAM_CONTACT } from '../config.js'

const MAX_CHARS = 4096
const MAX_CAPTION = 1024
// Telegram only allows a fixed set of reaction emoji, and a tick is not one.
const REACTIONS = { '✅': '👍' }
const STALE_MS = 2 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const REMIND_BEFORE_MS = 3 * DAY_MS
const REMIND_EVERY_MS = 60 * 60 * 1000
const BACKUP_EVERY_MS = 7 * DAY_MS
// Lets a supergroup migration message arrive before an "added" event is acted on.
const ADD_DELAY_MS = 5000
const GOODBYE = '👋 This group is no longer approved, so I am leaving. Goodbye.'
// Longer waits would outlast the outbox's 30s send timeout and send twice.
const MAX_RETRY_AFTER_S = 25
const WELCOME = `👋 Thanks for adding me. Send ${PREFIX}help to see the games.`
const DM_LINE = 'I run games in groups. Add me to a group.'
const CONTACT = TELEGRAM_CONTACT ? ` Contact ${TELEGRAM_CONTACT} for access.` : ''

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// WhatsApp-style *bold* / _italic_, only paired markers at word boundaries.
const BOLD = /(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\p{L}\p{N}*])/gu
// May wrap a whole <b> pair but never cross one, which Telegram would reject.
const ITALIC = /(?<![\p{L}\p{N}_])_(?=[^\s_])((?:<b>[^_\n<>]*<\/b>|[^_\n<>])+?)(?<!\s)_(?![\p{L}\p{N}_])/gu

// Telegram rejects <code> inside <b>/<i>, so the text around each `code` span
// is formatted on its own and no tag ever crosses one.
const CODE = /`([^`\n]+)`/

export function toHtml(text, mentions = [], nameOf = () => undefined) {
  return escapeHtml(text)
    .split(CODE)
    .map((part, i) => (i % 2 ? `<code>${part}</code>` : format(part, mentions, nameOf)))
    .join('')
}

function format(escaped, mentions, nameOf) {
  const html = escaped.replace(BOLD, '<b>$1</b>').replace(ITALIC, '<i>$1</i>')
  const ids = [...new Set(mentions.map((m) => String(m).replace(/^tg:/, '')))]
    .filter((id) => /^-?\d+$/.test(id))
    .sort((a, b) => b.length - a.length)
  if (ids.length === 0) return html
  // One pass, so a name that itself contains "@123" is not replaced again.
  return html.replace(new RegExp(`@(?:tg:)?(${ids.join('|')})(?!\\d)`, 'g'), (_, id) => {
    const name = escapeHtml(nameOf(id) ?? `user ${id}`)
    return id.startsWith('-') ? name : `<a href="tg://user?id=${id}">${name}</a>`
  })
}

// Formats line by line and packs lines up to Telegram's limit, which counts
// visible characters. Markers never span lines, so no tag is ever cut.
export function toChunks(text, mentions, nameOf, max = MAX_CHARS) {
  const chunks = []
  let chunk = null
  let size = 0
  for (const line of text.split('\n')) {
    for (let i = 0; i === 0 || i < line.length; i += max) {
      const html = toHtml(line.slice(i, i + max), mentions, nameOf)
      const length = html.replace(/<[^>]+>/g, '').replace(/&\w+;/g, '.').length
      if (chunk !== null && size + 1 + length <= max) {
        chunk += `\n${html}`
        size += 1 + length
      } else {
        if (chunk !== null) chunks.push(chunk)
        chunk = html
        size = length
      }
    }
  }
  chunks.push(chunk)
  return chunks.filter((c) => c.trim() !== '')
}

export function createTelegramSender({ api, db, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const nameOf = (id) => db.tgName(id)

  async function call(method, ...args) {
    try {
      return await api[method](...args)
    } catch (e) {
      const wait = e?.parameters?.retry_after
      if (e?.error_code !== 429 || !(wait <= MAX_RETRY_AFTER_S)) throw e
      await sleep(wait * 1000)
      return api[method](...args)
    }
  }

  return async function send(jid, { text, mentions, quoted, react, imagePath, audioPath }) {
    const chatId = Number(jid.slice(3))
    if (react) {
      const messageId = react.key?.message_id ?? quoted?.message_id
      if (!messageId) return
      const emoji = REACTIONS[react.text] ?? react.text
      // Cosmetic: a failure (reactions off, emoji not allowed) is dropped, not retried.
      return call('setMessageReaction', chatId, messageId, emoji ? [{ type: 'emoji', emoji }] : []).catch(() => {})
    }
    if (!text && !imagePath && !audioPath) return
    let reply = quoted?.message_id
      ? { reply_parameters: { message_id: quoted.message_id, allow_sending_without_reply: true } }
      : {}
    try {
      const chunks = text ? toChunks(text, mentions, nameOf, imagePath ? MAX_CAPTION : MAX_CHARS) : []
      // Upload names are fixed: the source file is named after the answer.
      if (audioPath) {
        // A voice note, not audio: that would show the title tags and file name.
        await call('sendVoice', chatId, new InputFile(audioPath, 'clip.mp3'), reply)
        reply = {}
      }
      if (imagePath) {
        const caption = chunks.shift()
        await call('sendPhoto', chatId, new InputFile(imagePath, 'image.jpg'), {
          ...(caption ? { caption, parse_mode: 'HTML' } : {}), ...reply,
        })
        reply = {}
      }
      for (const html of chunks) {
        await call('sendMessage', chatId, html, { parse_mode: 'HTML', ...reply })
        reply = {}
      }
    } catch (e) {
      // Never rethrow grammY's error: a network error carries the URL, which holds the token.
      throw new Error(`telegram send failed: ${e?.description ?? 'network error'}`)
    }
  }
}

// Menu shown when typing "/": only commands that work on Telegram.
const MENU = [
  ['help', 'all commands'],
  ['wcg', 'word chain'],
  ['wrg', 'word chain, random letters'],
  ['trivia', 'trivia quiz'],
  ['scramble', 'word scramble'],
  ['spell', 'spelling bee'],
  ['logo', 'logo quiz'],
  ['flag', 'guess the flag'],
  ['ttt', 'TicTacToe'],
  ['concentration', 'name things in a category'],
  ['riddle', 'riddle quest'],
  ['careerpath', 'guess the footballer'],
  ['tourney', 'trivia tournament'],
  ['wordle', 'wordle tournament'],
  ['stats', 'scores'],
  ['admin', 'list admins'],
  ['pending', 'most rejected words'],
  ['ping', 'check I am online'],
]
const OWNER_MENU = [
  ['approve', 'approve a group'],
  ['unapprove', 'remove a group and leave it'],
  ['groups', 'list approved groups'],
  ['backup', 'send me a database backup'],
]

export async function setCommandMenus({ api, ownerId, logger }) {
  const list = (menu) => menu.map(([command, description]) => ({ command, description }))
  const set = async (commands, scope) => {
    try {
      await api.setMyCommands(list(commands), { scope })
    } catch (e) {
      logger?.warn(`telegram: could not set the command menu: ${e?.description ?? 'network error'}`)
    }
  }
  if (PREFIX !== '/') return // Telegram menus only send "/" commands
  await set(MENU, { type: 'all_chat_administrators' })
  if (ownerId) await set([...MENU, ...OWNER_MENU], { type: 'chat', chat_id: Number(ownerId) })
}

export function createTelegramHandlers({
  router, platform, api, db, enqueue, games, logger, clock = Date.now,
  defer = (fn) => setTimeout(fn, ADD_DELAY_MS).unref(),
}) {
  const greeted = new Set() // user ids already answered in DM, once per process
  const pendingAdds = new Map() // jid -> the latest deferred "added" event
  const migrated = new Set() // new supergroup ids: their "added" event is not a real add
  const pressed = new Set() // button messages already acted on

  const say = (jid, text) => enqueue(jid, { text, mentions: [], kind: 'misc' })
  const approved = (row, now) => !!row && (row.expires_at === null || row.expires_at > now)
  const until = (ts) => (ts === null ? 'no expiry' : `until ${new Date(ts).toISOString().slice(0, 10)}`)

  // Direct API calls (buttons, goodbye) log their failures and carry on.
  async function attempt(what, fn) {
    try {
      await fn()
      return true
    } catch (e) {
      logger?.warn(`telegram: ${what} failed: ${e?.description ?? 'network error'}`)
      return false
    }
  }

  // Buttons: "f:<chat>" forever, "m:<chat>" 30 days, "r:<chat>" remove.
  const dm = (userId, text, jid, buttons) => attempt(`DM to ${userId}`, () => api.sendMessage(Number(userId), text, {
    reply_markup: { inline_keyboard: [buttons.map(([label, action]) => ({ text: label, callback_data: `${action}:${jid.slice(3)}` }))] },
  }))

  // Says goodbye directly: a queued message would go out after leaving.
  async function removeGroup(jid) {
    const chatId = Number(jid.slice(3))
    pendingAdds.delete(jid)
    games.delete(jid)
    const removed = db.removeTgChat(jid)
    await attempt(`goodbye to ${jid}`, () => api.sendMessage(chatId, GOODBYE))
    const left = await attempt(`leaving ${jid}`, () => api.leaveChat(chatId))
    return removed || left
  }

  // /approve, /unapprove, /groups. Owner and global admins, private chat only.
  async function accessCommand(jid, { cmd, args }, now) {
    if (cmd === 'groups') {
      const rows = db.tgChats().filter((r) => r.jid.startsWith('tg:')) // table shared with Discord
      return say(jid, rows.length === 0
        ? 'No approved groups.'
        : rows.map((r) => `${r.jid}${r.title ? ` ${r.title}` : ''} (${approved(r, now) ? '' : 'expired, '}${until(r.expires_at)})`).join('\n'))
    }
    const id = (args[0] ?? '').replace(/^tg:/i, '')
    const days = args[1] === undefined ? null : Number(args[1])
    if (!/^-\d+$/.test(id) || (days !== null && !(Number.isInteger(days) && days > 0 && days <= 36500))) {
      return say(jid, `Use ${PREFIX}${cmd} <group id>${cmd === 'approve' ? ' [days]' : ''}`)
    }
    const target = `tg:${id}`
    if (cmd === 'unapprove') {
      return say(jid, (await removeGroup(target)) ? `Removed ${target}.` : `${target} is not approved.`)
    }
    const expiresAt = days === null ? null : now + days * DAY_MS
    db.approveTgChat(target, expiresAt)
    say(jid, `Approved ${target} (${until(expiresAt)}).`)
  }

  // To the owner only. The time of the last successful send is kept in the db.
  async function sendBackup() {
    if (!platform.ownerId) return false
    let file
    try {
      file = db.snapshot()
    } catch (e) {
      logger?.error(`telegram: backup failed: ${e?.message}`)
      return false
    }
    const now = clock()
    const name = `wcg-backup-${new Date(now).toISOString().slice(0, 10)}.db`
    if (!await attempt('sending the backup', () => api.sendDocument(Number(platform.ownerId), new InputFile(file, name)))) return false
    db.setSetting('tg', 'backupSentAt', String(now))
    return true
  }

  function migrate(from, to) {
    migrated.add(to)
    pendingAdds.delete(to)
    games.delete(from)
    db.migrateTgChat(from, to)
  }

  return {
    async onMessage(msg, botUsername) {
      const chat = msg.chat
      const jid = `tg:${chat.id}`
      if (msg.migrate_to_chat_id) return migrate(jid, `tg:${msg.migrate_to_chat_id}`)
      if (msg.migrate_from_chat_id) return migrate(`tg:${msg.migrate_from_chat_id}`, jid)

      const isGroup = chat.type === 'group' || chat.type === 'supergroup'
      if (!isGroup && chat.type !== 'private') return
      const anonymous = isGroup && msg.sender_chat?.id === chat.id
      if (!anonymous && (msg.sender_chat || !msg.from || msg.from.is_bot)) return
      const now = clock()
      if (typeof msg.text !== 'string' || now - msg.date * 1000 > STALE_MS) return

      let text = msg.text.trim()
      if (text.startsWith(PREFIX) || text.startsWith('/')) {
        const at = /^([^\s@]+)@(\w+)(\s[\s\S]*)?$/.exec(text)
        if (at) {
          if (at[2].toLowerCase() !== botUsername?.toLowerCase()) return // another bot's command
          text = at[1] + (at[3] ?? '')
        }
      }

      const sender = anonymous ? jid : `tg:${msg.from.id}`
      const owner = !anonymous && platform.isOwnerOrGlobalAdmin(sender)

      if (!isGroup && !owner) {
        if (text.split(/\s+/)[0] === '/start' && !greeted.has(sender)) {
          greeted.add(sender)
          say(jid, platform.ownerId
            ? `${DM_LINE}\nGroups need the owner's approval.${CONTACT}`
            : `${DM_LINE}\nYour Telegram ID: ${msg.from.id}`)
        }
        return
      }

      // Pressing Start is how the owner opens the chat: answer with the help text.
      if (!isGroup && text.split(/\s+/)[0] === '/start') text = `${PREFIX}help`

      const parsed = parseCommand(text, PREFIX)
      if (parsed && ['approve', 'unapprove', 'groups'].includes(parsed.cmd)) {
        // In a group, /groups would show other groups' ids to everyone there.
        if (!owner) return
        if (isGroup) return say(jid, 'Use this in a private chat with me.')
        return accessCommand(jid, parsed, now)
      }

      if (parsed?.cmd === 'backup') {
        // Owner only, private chat only; everyone else gets no answer.
        if (isGroup || !platform.isOwnerOnly(sender)) return
        if (!await sendBackup()) say(jid, 'Backup failed. Check the log.')
        return
      }

      if (isGroup) {
        const row = db.tgChat(jid)
        if (!row) return
        if (!approved(row, now)) {
          if (!row.notified) {
            db.markTgExpiryNotified(jid)
            games.delete(jid)
            say(jid, `This group's approval has expired. Ask the owner to renew it.${CONTACT} ID: ${jid}`)
          }
          return
        }
        if (chat.title && chat.title !== row.title) db.setTgChatTitle(jid, chat.title)
      }

      if (anonymous) platform.rememberName(chat.id, ANONYMOUS_NAME)
      else platform.rememberUser(msg.from)
      platform.rememberUser(msg.reply_to_message?.from)
      await router.handleMessage({ jid, sender, text, isGroup, raw: msg }, now)
    },

    onMyChatMember({ chat, from, old_chat_member: before, new_chat_member: after }) {
      if (chat.type !== 'group' && chat.type !== 'supergroup') return
      const present = (m) => ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member)
      const jid = `tg:${chat.id}`
      if (!present(after)) {
        pendingAdds.delete(jid)
        return void games.delete(jid)
      }
      if (present(before)) return // promoted or demoted, not added
      const event = {}
      pendingAdds.set(jid, event)
      defer(() => {
        if (pendingAdds.get(jid) !== event) return // left again, or it was a migration
        pendingAdds.delete(jid)
        if (!migrated.has(jid)) added(jid, chat, from).catch((e) => logger?.error(`telegram: add to ${jid} failed: ${e?.message}`))
      })
    },

    async onCallbackQuery({ id, from, data, message }) {
      const answer = (text) => attempt('answering a button', () => api.answerCallbackQuery(id, text ? { text } : {}))
      const match = /^([fmr]):(-\d+)$/.exec(data ?? '')
      if (!match || !platform.isOwnerOrGlobalAdmin(`tg:${from.id}`)) return void await answer()
      const [, action, chatId] = match
      const jid = `tg:${chatId}`
      const key = message ? `${message.chat.id}:${message.message_id}` : id
      if (pressed.has(key)) return void await answer('Already done.')
      pressed.add(key)

      const row = db.tgChat(jid)
      const name = row?.title ? `${row.title} (${jid})` : jid
      let outcome
      if (action === 'r') {
        await removeGroup(jid)
        outcome = `Removed ${name}.`
      } else {
        // An old button must not approve a group the bot is no longer in.
        let member
        try {
          member = await api.getChatMember(Number(chatId), message.from.id)
        } catch (e) {
          if (!e?.error_code) {
            pressed.delete(key)
            return void await answer('Could not check that group. Try again.')
          }
        }
        if (!member || member.status === 'left' || member.status === 'kicked') {
          outcome = `I am no longer in ${name}. Nothing changed.`
        } else {
          const now = clock()
          const expiresAt = action === 'f' ? null : Math.max(now, row?.expires_at ?? now) + 30 * DAY_MS
          db.approveTgChat(jid, expiresAt)
          outcome = `Approved ${name} (${until(expiresAt)}).`
        }
      }
      await answer()
      if (message) {
        await attempt('editing a button message', () => api.editMessageText(message.chat.id, message.message_id, outcome))
      }
    },

    async backupIfDue() {
      if (clock() - Number(db.getSetting('tg', 'backupSentAt', 0)) >= BACKUP_EVERY_MS) await sendBackup()
    },

    // DMs the owner once about each approval ending within 3 days.
    async remindExpiring() {
      if (!platform.ownerId) return
      const now = clock()
      for (const r of db.tgChats().filter((r) => r.jid.startsWith('tg:'))) {
        if (r.reminded || r.expires_at === null || r.expires_at <= now || r.expires_at > now + REMIND_BEFORE_MS) continue
        const text = `Approval ends soon: ${r.title ?? 'a group'} (${r.jid}), ${until(r.expires_at)}.`
        if (await dm(platform.ownerId, text, r.jid, [['+30 days', 'm'], ['Forever', 'f']])) db.markTgReminded(r.jid)
      }
    },
  }

  async function added(jid, chat, from) {
    const now = clock()
    if (platform.isOwnerOrGlobalAdmin(`tg:${from.id}`)) {
      db.approveTgChat(jid, null, chat.title)
      say(jid, WELCOME)
      const text = `Added to ${chat.title ?? 'a group'} (${jid}). Approved permanently.`
      for (const to of new Set([String(from.id), platform.ownerId].filter(Boolean))) {
        await dm(to, text, jid, [['30 days', 'm'], ['Forever', 'f'], ['Remove', 'r']])
      }
      return
    }
    if (approved(db.tgChat(jid), now)) return
    logger?.info(`telegram: added to unapproved group ${jid}`)
    say(jid, `This group needs owner approval, id ${jid}.${CONTACT}`)
    if (platform.ownerId) {
      await dm(platform.ownerId, `Approval needed: ${chat.title ?? 'a group'} (${jid})`, jid, [['Forever', 'f'], ['30 days', 'm'], ['Reject', 'r']])
    }
  }
}

export function createTelegram({ token, db, games, logger, makeRouter }) {
  const bot = new Bot(token)
  // grammY errors can embed the request URL, so only ever log a scrubbed string.
  const safe = (e) => String(e?.description ?? e?.stack ?? e).replaceAll(token, '***')

  const outbox = createOutbox({ sendFn: createTelegramSender({ api: bot.api, db }), logger, perChatGapMs: 3000, globalPerSecond: 20 })
  const platform = createTelegramPlatform({ api: bot.api, db, logger })
  const router = makeRouter({ platform, enqueue: outbox.enqueue })
  const handlers = createTelegramHandlers({ router, platform, api: bot.api, db, enqueue: outbox.enqueue, games, logger })
  const remind = () => handlers.remindExpiring().catch((e) => logger.error(`telegram: reminder failed: ${safe(e)}`))

  bot.on('message', (ctx) => handlers.onMessage(ctx.message, ctx.me.username))
  bot.on('my_chat_member', (ctx) => handlers.onMyChatMember(ctx.myChatMember))
  bot.on('callback_query:data', (ctx) => handlers.onCallbackQuery(ctx.callbackQuery))
  bot.catch((err) => logger.error(`telegram: update failed: ${safe(err.error)}`))

  let stopped = false
  const backup = () => handlers.backupIfDue().catch((e) => logger.error(`telegram: backup failed: ${safe(e)}`))

  let retry
  let reminders
  let announced = false
  async function onConnected(me) {
    logger.info(`Telegram connected as @${me.username}`)
    if (announced) return // polling restarted
    announced = true
    reminders = setInterval(() => { remind(); backup() }, REMIND_EVERY_MS)
    await setCommandMenus({ api: bot.api, ownerId: platform.ownerId, logger })
    if (platform.ownerId) {
      await bot.api.sendMessage(Number(platform.ownerId), '✅ Bot is online.')
        .catch((e) => logger.warn(`telegram: startup DM failed: ${safe(e)}`))
    }
    await remind()
    await backup()
  }
  function poll() {
    bot.start({
      allowed_updates: ['message', 'my_chat_member', 'callback_query'],
      // Not awaited: polling must not wait for these.
      onStart: (me) => { onConnected(me).catch((e) => logger.error(`telegram: startup failed: ${safe(e)}`)) },
    }).catch((e) => {
      // 409: another instance is polling (or the last one has not let go yet).
      const again = !stopped && e?.error_code === 409
      logger.error(`telegram: polling stopped${again ? ', retrying in 30s' : ''}: ${safe(e)}`)
      if (again) retry = setTimeout(poll, 30_000)
    })
  }
  outbox.start()
  poll()

  return {
    enqueue: outbox.enqueue,
    stop() {
      stopped = true
      clearTimeout(retry)
      clearInterval(reminders)
      outbox.stop()
      bot.stop().catch((e) => logger.warn(`telegram: stop failed: ${safe(e)}`))
    },
  }
}
