// Telegram transport: sending, access control (groups need approval) and long polling.
import { Bot } from 'grammy'
import { parseCommand } from './commands.js'
import { createOutbox } from './outbox.js'
import { createTelegramPlatform, ANONYMOUS_NAME } from './platform-tg.js'
import { PREFIX } from '../config.js'

const MAX_CHARS = 4096
const STALE_MS = 2 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
// Longer waits would outlast the outbox's 30s send timeout and send twice.
const MAX_RETRY_AFTER_S = 25
const WELCOME = `👋 Thanks for adding me. Send ${PREFIX}help to see the games.`
const DM_LINE = 'I run games in groups. Add me to a group.'

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// WhatsApp-style *bold* / _italic_, only paired markers at word boundaries.
const BOLD = /(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\p{L}\p{N}*])/gu
// May wrap a whole <b> pair but never cross one, which Telegram would reject.
const ITALIC = /(?<![\p{L}\p{N}_])_(?=[^\s_])((?:<b>[^_\n<>]*<\/b>|[^_\n<>])+?)(?<!\s)_(?![\p{L}\p{N}_])/gu

export function toHtml(text, mentions = [], nameOf = () => undefined) {
  let html = escapeHtml(text).replace(BOLD, '<b>$1</b>').replace(ITALIC, '<i>$1</i>')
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
export function toChunks(text, mentions, nameOf) {
  const chunks = []
  let chunk = null
  let size = 0
  for (const line of text.split('\n')) {
    for (let i = 0; i === 0 || i < line.length; i += MAX_CHARS) {
      const html = toHtml(line.slice(i, i + MAX_CHARS), mentions, nameOf)
      const length = html.replace(/<[^>]+>/g, '').replace(/&\w+;/g, '.').length
      if (chunk !== null && size + 1 + length <= MAX_CHARS) {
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

  async function call(chatId, html, options) {
    try {
      return await api.sendMessage(chatId, html, options)
    } catch (e) {
      const wait = e?.parameters?.retry_after
      if (e?.error_code !== 429 || !(wait <= MAX_RETRY_AFTER_S)) throw e
      await sleep(wait * 1000)
      return api.sendMessage(chatId, html, options)
    }
  }

  // Reactions are not supported yet (stage B2), so `react` payloads are dropped.
  return async function send(jid, { text, mentions, quoted, react }) {
    if (react || !text) return
    const chatId = Number(jid.slice(3))
    const reply = quoted?.message_id
      ? { reply_parameters: { message_id: quoted.message_id, allow_sending_without_reply: true } }
      : {}
    try {
      for (const [i, html] of toChunks(text, mentions, nameOf).entries()) {
        await call(chatId, html, { parse_mode: 'HTML', ...(i === 0 ? reply : {}) })
      }
    } catch (e) {
      // Never rethrow grammY's error: a network error carries the URL, which holds the token.
      throw new Error(`telegram send failed: ${e?.description ?? 'network error'}`)
    }
  }
}

export function createTelegramHandlers({ router, platform, db, enqueue, games, logger, clock = Date.now }) {
  const greeted = new Set() // user ids already answered in DM, once per process

  const say = (jid, text) => enqueue(jid, { text, mentions: [], kind: 'misc' })
  const approved = (row, now) => !!row && (row.expires_at === null || row.expires_at > now)
  const until = (ts) => (ts === null ? 'no expiry' : `until ${new Date(ts).toISOString().slice(0, 10)}`)

  // /approve, /unapprove, /groups. Owner and global admins only.
  function accessCommand(jid, { cmd, args }, now) {
    if (cmd === 'groups') {
      const rows = db.tgChats()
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
      const removed = db.removeTgChat(target)
      games.delete(target)
      return say(jid, removed ? `Removed ${target}.` : `${target} is not approved.`)
    }
    const expiresAt = days === null ? null : now + days * DAY_MS
    db.approveTgChat(target, expiresAt)
    say(jid, `Approved ${target} (${until(expiresAt)}).`)
  }

  // A group upgraded to a supergroup gets a new id: carry the approval over.
  function migrate(from, to) {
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
          say(jid, `${DM_LINE}\nYour Telegram ID: ${msg.from.id}`)
        }
        return
      }

      const parsed = parseCommand(text, PREFIX)
      if (parsed && ['approve', 'unapprove', 'groups'].includes(parsed.cmd)) {
        if (owner) accessCommand(jid, parsed, now)
        return
      }

      if (isGroup) {
        const row = db.tgChat(jid)
        if (!row) return
        if (!approved(row, now)) {
          if (!row.notified) {
            db.markTgExpiryNotified(jid)
            games.delete(jid)
            say(jid, `This group's approval has expired. Ask the owner to renew it. ID: ${jid}`)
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
      if (!present(after)) return void games.delete(jid)
      if (present(before)) return // promoted or demoted, not added
      const now = clock()
      if (platform.isOwnerOrGlobalAdmin(`tg:${from.id}`)) {
        db.approveTgChat(jid, null, chat.title)
        return say(jid, WELCOME)
      }
      if (approved(db.tgChat(jid), now)) return
      logger?.info(`telegram: added to unapproved group ${jid}`)
      say(jid, `This group needs owner approval, id ${jid}`)
      if (platform.ownerId) {
        say(`tg:${platform.ownerId}`, `Approval needed: ${chat.title ?? 'a group'} (${jid})\n${PREFIX}approve ${jid} [days]`)
      }
    },
  }
}

export function createTelegram({ token, db, games, logger, makeRouter }) {
  const bot = new Bot(token)
  // grammY errors can embed the request URL, so only ever log a scrubbed string.
  const safe = (e) => String(e?.description ?? e?.stack ?? e).replaceAll(token, '***')

  const outbox = createOutbox({ sendFn: createTelegramSender({ api: bot.api, db }), logger, perChatGapMs: 3000, globalPerSecond: 20 })
  const platform = createTelegramPlatform({ api: bot.api, db, logger })
  const router = makeRouter({ platform, enqueue: outbox.enqueue })
  const handlers = createTelegramHandlers({ router, platform, db, enqueue: outbox.enqueue, games, logger })

  bot.on('message', (ctx) => handlers.onMessage(ctx.message, ctx.me.username))
  bot.on('my_chat_member', (ctx) => handlers.onMyChatMember(ctx.myChatMember))
  bot.catch((err) => logger.error(`telegram: update failed: ${safe(err.error)}`))

  let stopped = false
  let retry
  function poll() {
    bot.start({
      allowed_updates: ['message', 'my_chat_member'],
      onStart: (me) => logger.info(`Telegram connected as @${me.username}`),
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
      outbox.stop()
      bot.stop().catch((e) => logger.warn(`telegram: stop failed: ${safe(e)}`))
    },
  }
}
