import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fold, isWord } from '../engine/normalize.js'

// Diagnostics only (see HANDOVER.md phase 7): logs when a gameplay-hot SQLite
// call blocks the (single-threaded, fully-sync) event loop for longer than
// expected. node:sqlite is synchronous — a slow call here freezes everything,
// timers included, for exactly as long as it takes. Threshold is generous
// (normal local SQLite ops are sub-millisecond) so this stays silent in the
// common case.
const SLOW_MS = 100
function timed(label, fn) {
  const start = performance.now()
  const result = fn()
  const ms = performance.now() - start
  if (ms > SLOW_MS) console.warn(`SLOW: db.${label} took ${ms.toFixed(1)}ms`)
  return result
}

export function openDb(path = process.env.DB_PATH ?? 'wcg.db') {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  // synchronous=FULL (SQLite's default) fsyncs on every commit; on a contended
  // container disk that costs 100-300ms per write and node:sqlite is fully
  // synchronous, so it freezes the whole event loop mid-game. NORMAL is WAL
  // mode's own officially-recommended setting: still crash-safe, only the very
  // last transaction is at risk on an OS-level crash/power loss. Do not set
  // this back to FULL.
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA busy_timeout = 5000')

  // Create schema if not exists
  db.exec(`
    CREATE TABLE IF NOT EXISTS games (
      id INTEGER PRIMARY KEY,
      jid TEXT NOT NULL,
      mode TEXT, type TEXT,
      started_at INTEGER, ended_at INTEGER,
      words INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS results (
      game_id INTEGER NOT NULL,
      jid TEXT NOT NULL,
      player TEXT NOT NULL,
      placement INTEGER NOT NULL,
      player_count INTEGER NOT NULL,
      ended_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rejections (
      jid TEXT NOT NULL, word TEXT NOT NULL, player TEXT, ts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS custom_words (
      word TEXT PRIMARY KEY, jid TEXT, added_by TEXT, ts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      jid TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY (jid, key)
    );
    CREATE TABLE IF NOT EXISTS bot_admins (
      jid TEXT NOT NULL, number TEXT NOT NULL, added_by TEXT, added_at INTEGER,
      PRIMARY KEY (jid, number)
    );
    CREATE TABLE IF NOT EXISTS asked_questions (
      jid TEXT NOT NULL, category TEXT NOT NULL, qid TEXT NOT NULL, ts INTEGER NOT NULL,
      PRIMARY KEY (jid, qid)
    );
    CREATE TABLE IF NOT EXISTS spelling_blocked (
      word TEXT PRIMARY KEY, ts INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS asked_riddles (
      jid TEXT NOT NULL, rid TEXT NOT NULL, ts INTEGER NOT NULL,
      PRIMARY KEY (jid, rid)
    );
    CREATE TABLE IF NOT EXISTS asked_flags (
      jid TEXT NOT NULL, code TEXT NOT NULL, ts INTEGER NOT NULL,
      PRIMARY KEY (jid, code)
    );
    CREATE TABLE IF NOT EXISTS asked_wordle (
      jid TEXT NOT NULL, word TEXT NOT NULL, ts INTEGER NOT NULL,
      PRIMARY KEY (jid, word)
    );
    CREATE TABLE IF NOT EXISTS asked_category_ids (
      jid TEXT NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL,
      PRIMARY KEY (jid, id)
    );
    CREATE TABLE IF NOT EXISTS trivia_bans (
      jid TEXT NOT NULL, number TEXT NOT NULL,
      PRIMARY KEY (jid, number)
    );
    CREATE TABLE IF NOT EXISTS tournament_wins (
      jid TEXT NOT NULL, player TEXT NOT NULL, won_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tournaments (
      jid TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS game_activity (
      jid TEXT PRIMARY KEY, last_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tg_names (
      id TEXT PRIMARY KEY, name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tg_chats (
      jid TEXT PRIMARY KEY, title TEXT, expires_at INTEGER, notified INTEGER NOT NULL DEFAULT 0,
      reminded INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_results_jid_ended ON results(jid, ended_at);
    CREATE INDEX IF NOT EXISTS idx_rejections_jid_word ON rejections(jid, word);
    CREATE INDEX IF NOT EXISTS idx_tournament_wins_jid ON tournament_wins(jid);
  `)

  // Migration: add player_pn column for phone-form JID aggregation.
  // Same person can appear under @s.whatsapp.net and @lid namespaces;
  // player_pn stores the phone-form JID so leaderboard groups correctly.
  try {
    db.exec('ALTER TABLE results ADD COLUMN player_pn TEXT')
  } catch {
    // Column already exists — expected on every run after the first migration.
  }

  // Migration: type-tag tournament_wins so Wordle Tournament titles and
  // trivia tournament titles are two separate counts, not one merged number.
  // DEFAULT 'trivia' backfills every existing row correctly, not just
  // conveniently — every row written before this migration IS a trivia title.
  try {
    db.exec("ALTER TABLE tournament_wins ADD COLUMN type TEXT NOT NULL DEFAULT 'trivia'")
  } catch {
    // Column already exists — expected on every run after the first migration.
  }

  // Migration: expiry reminder flag, for a tg_chats table created before it.
  try {
    db.exec('ALTER TABLE tg_chats ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0')
  } catch {
    // Column already exists.
  }

  // Cleanup: Emoji Puzzle mode was removed. Drop its table if an earlier
  // run already created one.
  try {
    db.exec('DROP TABLE IF EXISTS asked_emoji')
  } catch {
    // Ignore — best-effort cleanup only.
  }

  // Prepare statements once
  const stmtInsertGame = db.prepare(
    'INSERT INTO games (jid, mode, type, started_at, ended_at, words) VALUES (?, ?, ?, ?, ?, ?)'
  )
  const stmtInsertResult = db.prepare(
    'INSERT INTO results (game_id, jid, player, player_pn, placement, player_count, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
  const stmtInsertRejection = db.prepare(
    'INSERT INTO rejections (jid, word, player, ts) VALUES (?, ?, ?, ?)'
  )
  const stmtSelectRejections = db.prepare(`
    SELECT word, COUNT(*) as count
    FROM rejections
    WHERE jid = ?
      AND word NOT IN (SELECT word FROM custom_words)
    GROUP BY word
    ORDER BY count DESC
    LIMIT ?
  `)
  const stmtInsertCustomWord = db.prepare(
    'INSERT OR IGNORE INTO custom_words (word, jid, added_by, ts) VALUES (?, ?, ?, ?)'
  )
  const stmtDeleteCustomWord = db.prepare(
    'DELETE FROM custom_words WHERE word = ?'
  )
  const stmtSelectCustomWords = db.prepare(
    'SELECT word FROM custom_words ORDER BY word'
  )
  const stmtSelectResultsTrivia = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type = 'trivia'
    ORDER BY player
  `)
  const stmtSelectResultsChain = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type NOT IN ('trivia', 'scramble', 'logo', 'riddle', 'flag', 'concentration', 'careerpath', 'ttt')
    ORDER BY player
  `)
  const stmtSelectResultsScramble = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type = 'scramble'
    ORDER BY player
  `)
  const stmtSelectResultsLogo = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type = 'logo'
    ORDER BY player
  `)
  const stmtSelectResultsFlag = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type = 'flag'
    ORDER BY player
  `)
  const stmtSelectResultsConcentration = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type = 'concentration'
    ORDER BY player
  `)
  const stmtSelectResultsRiddle = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type = 'riddle'
    ORDER BY player
  `)
  const stmtSelectResultsCareerPath = db.prepare(`
    SELECT COALESCE(r.player_pn, r.player) AS player, r.placement, r.player_count
    FROM results r JOIN games g ON g.id = r.game_id
    WHERE r.jid = ? AND r.ended_at >= ? AND g.type = 'careerpath'
    ORDER BY player
  `)
  const stmtMarkAsked = db.prepare(
    'INSERT OR IGNORE INTO asked_questions (jid, category, qid, ts) VALUES (?, ?, ?, ?)'
  )
  const stmtAskedIds = db.prepare(
    'SELECT qid FROM asked_questions WHERE jid = ?'
  )
  const stmtClearAsked = db.prepare(
    'DELETE FROM asked_questions WHERE jid = ? AND category = ?'
  )
  const stmtBlockSpelling = db.prepare(
    'INSERT OR IGNORE INTO spelling_blocked (word, ts) VALUES (?, ?)'
  )
  const stmtUnblockSpelling = db.prepare(
    'DELETE FROM spelling_blocked WHERE word = ?'
  )
  const stmtBlockedSpelling = db.prepare(
    'SELECT word FROM spelling_blocked'
  )
  const stmtMarkAskedRiddles = db.prepare(
    'INSERT OR IGNORE INTO asked_riddles (jid, rid, ts) VALUES (?, ?, ?)'
  )
  const stmtAskedRiddleIds = db.prepare(
    'SELECT rid FROM asked_riddles WHERE jid = ?'
  )
  const stmtClearAskedRiddles = db.prepare(
    'DELETE FROM asked_riddles WHERE jid = ?'
  )
  const stmtMarkAskedFlags = db.prepare(
    'INSERT OR IGNORE INTO asked_flags (jid, code, ts) VALUES (?, ?, ?)'
  )
  const stmtAskedFlagCodes = db.prepare(
    'SELECT code FROM asked_flags WHERE jid = ?'
  )
  const stmtClearAskedFlags = db.prepare(
    'DELETE FROM asked_flags WHERE jid = ?'
  )
  const stmtMarkAskedCategory = db.prepare(
    'INSERT OR IGNORE INTO asked_category_ids (jid, id, ts) VALUES (?, ?, ?)'
  )
  const stmtAskedCategoryIds = db.prepare(
    'SELECT id FROM asked_category_ids WHERE jid = ?'
  )
  const stmtClearAskedCategories = db.prepare(
    'DELETE FROM asked_category_ids WHERE jid = ?'
  )
  const stmtMarkAskedWordle = db.prepare(
    'INSERT OR IGNORE INTO asked_wordle (jid, word, ts) VALUES (?, ?, ?)'
  )
  const stmtAskedWordleWords = db.prepare(
    'SELECT word FROM asked_wordle WHERE jid = ?'
  )
  const stmtClearAskedWordle = db.prepare(
    'DELETE FROM asked_wordle WHERE jid = ?'
  )
  const stmtGetSetting = db.prepare(
    'SELECT value FROM settings WHERE jid = ? AND key = ?'
  )
  const stmtSetSetting = db.prepare(
    'INSERT INTO settings (jid, key, value) VALUES (?, ?, ?) ON CONFLICT(jid, key) DO UPDATE SET value = excluded.value'
  )
  const stmtInsertBotAdmin = db.prepare(
    'INSERT OR IGNORE INTO bot_admins (jid, number, added_by, added_at) VALUES (?, ?, ?, ?)'
  )
  const stmtDeleteBotAdmin = db.prepare(
    'DELETE FROM bot_admins WHERE jid = ? AND number = ?'
  )
  const stmtSelectBotAdmins = db.prepare(
    'SELECT number FROM bot_admins WHERE jid = ? ORDER BY number'
  )
  const stmtInsertBan = db.prepare(
    'INSERT OR IGNORE INTO trivia_bans (jid, number) VALUES (?, ?)'
  )
  const stmtDeleteBan = db.prepare(
    'DELETE FROM trivia_bans WHERE jid = ? AND number = ?'
  )
  const stmtSelectBans = db.prepare(
    'SELECT number FROM trivia_bans WHERE jid = ? ORDER BY number'
  )
  const stmtInsertTournamentWin = db.prepare(
    'INSERT INTO tournament_wins (jid, player, won_at, type) VALUES (?, ?, ?, ?)'
  )
  const stmtSelectTournamentWins = db.prepare(`
    SELECT player, COUNT(*) as wins FROM tournament_wins
    WHERE jid = ? AND type = ? AND won_at >= ? GROUP BY player ORDER BY wins DESC, player ASC LIMIT ?
  `)
  const stmtSaveTournament = db.prepare(
    'INSERT INTO tournaments (jid, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(jid) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
  )
  const stmtLoadTournament = db.prepare(
    'SELECT data FROM tournaments WHERE jid = ?'
  )
  const stmtDeleteTournament = db.prepare(
    'DELETE FROM tournaments WHERE jid = ?'
  )
  const stmtUpsertActivity = db.prepare(
    'INSERT INTO game_activity (jid, last_at) VALUES (?, ?) ON CONFLICT(jid) DO UPDATE SET last_at = excluded.last_at'
  )
  const stmtGetActivity = db.prepare(
    'SELECT last_at FROM game_activity WHERE jid = ?'
  )

  // db file + WAL on disk; 0 for :memory:.
  const diskBytes = () => [path, `${path}-wal`].reduce((n, f) => n + (statSync(f, { throwIfNoEntry: false })?.size ?? 0), 0)

  // Approximate: summed column byte lengths, ignores index/page overhead.
  function topTables(limit = 5) {
    return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
      .map(({ name }) => {
        const size = db.prepare(`PRAGMA table_info("${name}")`).all()
          .map((c) => `IFNULL(LENGTH(CAST("${c.name}" AS BLOB)), 0)`).join(' + ')
        return { name, ...db.prepare(`SELECT COUNT(*) AS rows, IFNULL(SUM(${size}), 0) AS bytes FROM "${name}"`).get() }
      })
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, limit)
  }

  return {
    sqlite: db,

    // Telegram display names and approved groups (transport/telegram.js).
    tgName(id) {
      return db.prepare('SELECT name FROM tg_names WHERE id = ?').get(id)?.name
    },
    setTgName(id, name) {
      db.prepare('INSERT INTO tg_names (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name').run(id, name)
    },
    tgChat(jid) {
      return db.prepare('SELECT jid, title, expires_at, notified, reminded FROM tg_chats WHERE jid = ?').get(jid)
    },
    tgChats() {
      return db.prepare('SELECT jid, title, expires_at, notified, reminded FROM tg_chats ORDER BY jid').all()
    },
    approveTgChat(jid, expiresAt, title = null) {
      db.prepare(`INSERT INTO tg_chats (jid, title, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(jid) DO UPDATE SET expires_at = excluded.expires_at, title = COALESCE(excluded.title, title), notified = 0, reminded = 0`).run(jid, title, expiresAt)
    },
    setTgChatTitle(jid, title) {
      db.prepare('UPDATE tg_chats SET title = ? WHERE jid = ?').run(title, jid)
    },
    markTgExpiryNotified(jid) {
      db.prepare('UPDATE tg_chats SET notified = 1 WHERE jid = ?').run(jid)
    },
    markTgReminded(jid) {
      db.prepare('UPDATE tg_chats SET reminded = 1 WHERE jid = ?').run(jid)
    },
    removeTgChat(jid) {
      return db.prepare('DELETE FROM tg_chats WHERE jid = ?').run(jid).changes > 0
    },
    // A group upgraded to a supergroup gets a new id: move every per-chat row.
    // Safe to repeat. The old approval replaces one already at the new id;
    // elsewhere a row already at the new id wins.
    migrateTgChat(from, to) {
      const tables = db.prepare("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'jid' WHERE m.type = 'table'").all()
      db.exec('BEGIN')
      try {
        for (const { name } of tables) {
          db.prepare(`UPDATE OR ${name === 'tg_chats' ? 'REPLACE' : 'IGNORE'} "${name}" SET jid = ? WHERE jid = ?`).run(to, from)
          db.prepare(`DELETE FROM "${name}" WHERE jid = ?`).run(from)
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },

    // Blocks the event loop; caller must ensure no game is running. Throws on
    // SQLITE_BUSY (another process) or if a transaction is open.
    vacuum() {
      const before = diskBytes()
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      db.exec('VACUUM')
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      return { before, after: diskBytes(), tables: topTables() }
    },

    // A copy of the database as a Buffer, without WhatsApp credentials: wa_*
    // tables (store/auth.js) are created empty. Built table by table into a fresh
    // file, so secrets never touch it (copy-then-delete would leave them in free pages).
    // ponytail: synchronous, blocks the event loop; fine while the db is small.
    snapshot() {
      const dir = mkdtempSync(join(tmpdir(), 'wcg-backup-'))
      try {
        const file = join(dir, 'backup.db')
        db.prepare('ATTACH DATABASE ? AS bak').run(file)
        try {
          db.exec('BEGIN')
          try {
            const schema = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'index'").all()
            for (const { type, name, sql } of schema) {
              db.exec(sql.replace(/^CREATE (TABLE|(UNIQUE )?INDEX) /, '$&bak.'))
              if (type === 'table' && !name.startsWith('wa_')) db.exec(`INSERT INTO bak."${name}" SELECT * FROM main."${name}"`)
            }
            db.exec('COMMIT')
          } catch (e) {
            db.exec('ROLLBACK')
            throw e
          }
        } finally {
          db.exec('DETACH DATABASE bak')
        }
        return readFileSync(file)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },

    recordGame({ jid, mode, type, startedAt, endedAt, words, results }) {
      return timed('recordGame', () => {
        db.exec('BEGIN')
        try {
          const info = stmtInsertGame.run(jid, mode, type, startedAt, endedAt, words)
          const gameId = info.lastInsertRowid

          for (const { player, placement, player_pn } of results) {
            stmtInsertResult.run(gameId, jid, player, player_pn ?? null, placement, results.length, endedAt)
          }

          db.exec('COMMIT')
          return gameId
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
      })
    },

    recordRejection({ jid, word, player, ts }) {
      if (!isWord(word)) return // junk (punctuation/digits/too-short) never enters pending/addword-all
      timed('recordRejection', () => stmtInsertRejection.run(jid, fold(word), player, ts))
    },

    pending(jid, limit = 10) {
      return stmtSelectRejections.all(jid, limit)
    },

    addWord(word, { jid, addedBy, ts }) {
      const result = stmtInsertCustomWord.run(fold(word), jid, addedBy, ts)
      return result.changes > 0
    },

    delWord(word) {
      const result = stmtDeleteCustomWord.run(fold(word))
      return result.changes > 0
    },

    customWords() {
      return stmtSelectCustomWords.all().map(row => row.word)
    },

    leaderboard({ jid, since = 0, limit = 10, type = 'chain' }) {
      let stmt;
      if (type === 'trivia') stmt = stmtSelectResultsTrivia;
      else if (type === 'scramble') stmt = stmtSelectResultsScramble;
      else if (type === 'logo') stmt = stmtSelectResultsLogo;
      else if (type === 'flag') stmt = stmtSelectResultsFlag;
      else if (type === 'concentration') stmt = stmtSelectResultsConcentration;
      else if (type === 'riddle') stmt = stmtSelectResultsRiddle;
      else if (type === 'careerpath') stmt = stmtSelectResultsCareerPath;
      else stmt = stmtSelectResultsChain;
      const rows = stmt.all(jid, since)

      const agg = new Map()
      for (const { player, placement } of rows) {
        if (!agg.has(player)) {
          agg.set(player, { score: 0, wins: 0, games: 0 })
        }
        const stats = agg.get(player)
        stats.games++
        // Football scoring: a win is 3, second place is the "draw" at 1, and
        // nobody else takes anything. Points are derived from placement on every
        // read rather than stored, so changing this re-scores all past games.
        if (placement === 1) stats.score += 3
        else if (placement === 2) stats.score += 1
        if (placement === 1) stats.wins++
      }

      const result = Array.from(agg.entries()).map(([player, stats]) => ({
        player,
        score: stats.score,
        wins: stats.wins,
        games: stats.games,
      }))

      return result.sort((a, b) => b.score - a.score || a.games - b.games).slice(0, limit)
    },

    // `questions` are tagged with their own source category (engine/bank.js's
    // pick() attaches it), not the mode that served them — a mixed-mode pick
    // still tags each row with the category it actually came from. This is
    // what lets askedIds(jid) enforce "never repeat" across modes while
    // clearAsked(jid, category) still recycles one category at a time.
    markAsked(jid, questions, ts) {
      timed('markAsked', () => {
        for (const q of questions) stmtMarkAsked.run(jid, q.category, q.id, ts)
      })
    },

    // No category filter: a question already seen via ANY mode must not be
    // served again by any other mode.
    askedIds(jid) {
      return new Set(stmtAskedIds.all(jid).map((r) => r.qid))
    },

    clearAsked(jid, category) {
      stmtClearAsked.run(jid, category)
    },

    // Moves every asked_questions row tagged `from` to the category
    // `categoryOf(qid)` returns (rows it can't place are left alone).
    retagAsked(from, categoryOf) {
      const rows = db.prepare('SELECT DISTINCT qid FROM asked_questions WHERE category = ?').all(from)
      if (rows.length === 0) return 0
      const stmt = db.prepare('UPDATE asked_questions SET category = ? WHERE category = ? AND qid = ?')
      let n = 0
      db.exec('BEGIN')
      try {
        for (const { qid } of rows) {
          const c = categoryOf(qid)
          if (c && c !== from) n += stmt.run(c, from, qid).changes
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
      return n
    },

    markAskedRiddles(jid, riddles, ts) {
      timed('markAskedRiddles', () => {
        for (const r of riddles) stmtMarkAskedRiddles.run(jid, r.id, ts)
      })
    },

    askedRiddleIds(jid) {
      return new Set(stmtAskedRiddleIds.all(jid).map((r) => r.rid))
    },

    clearAskedRiddles(jid) {
      stmtClearAskedRiddles.run(jid)
    },

    markAskedFlags(jid, flags, ts) {
      timed('markAskedFlags', () => {
        for (const f of flags) stmtMarkAskedFlags.run(jid, f.code, ts)
      })
    },

    askedFlagCodes(jid) {
      return new Set(stmtAskedFlagCodes.all(jid).map((r) => r.code))
    },

    clearAskedFlags(jid) {
      stmtClearAskedFlags.run(jid)
    },

    // One row per category actually used in a game (marked incrementally as each
    // category is switched into, not pre-picked up front like Flag/Riddle, since
    // Concentration doesn't know how many categories a game will use until it ends).
    markAskedCategory(jid, id, ts) {
      stmtMarkAskedCategory.run(jid, id, ts)
    },

    askedCategoryIds(jid) {
      return new Set(stmtAskedCategoryIds.all(jid).map((r) => r.id))
    },

    clearAskedCategories(jid) {
      stmtClearAskedCategories.run(jid)
    },

    // Cross-tournament repeat-avoidance for Wordle Tournament — separate from
    // the in-bracket `exclude` set the tournament itself tracks, which only
    // stops the same word appearing twice within one bracket.
    markAskedWordle(jid, words, ts) {
      timed('markAskedWordle', () => {
        for (const w of words) stmtMarkAskedWordle.run(jid, w, ts)
      })
    },

    askedWordleWords(jid) {
      return new Set(stmtAskedWordleWords.all(jid).map((r) => r.word))
    },

    clearAskedWordle(jid) {
      stmtClearAskedWordle.run(jid)
    },

    getSetting(jid, key, fallback = null) {
      const row = stmtGetSetting.get(jid, key)
      return row ? row.value : fallback
    },

    setSetting(jid, key, value) {
      stmtSetSetting.run(jid, key, value)
    },

    addBotAdmin(jid, number, { addedBy, ts }) {
      const result = stmtInsertBotAdmin.run(jid, number, addedBy, ts)
      return result.changes > 0
    },

    delBotAdmin(jid, number) {
      const result = stmtDeleteBotAdmin.run(jid, number)
      return result.changes > 0
    },

    botAdmins(jid) {
      return stmtSelectBotAdmins.all(jid).map(row => row.number)
    },

    addBan(jid, number) {
      const result = stmtInsertBan.run(jid, number)
      return result.changes > 0
    },

    delBan(jid, number) {
      const result = stmtDeleteBan.run(jid, number)
      return result.changes > 0
    },

    // Spelling bee words with a bad clip (/spell block); global to the bot.
    blockSpelling(word, ts) {
      return stmtBlockSpelling.run(word, ts).changes > 0
    },

    unblockSpelling(word) {
      return stmtUnblockSpelling.run(word).changes > 0
    },

    blockedSpelling() {
      return stmtBlockedSpelling.all().map(row => row.word)
    },

    bans(jid) {
      return stmtSelectBans.all(jid).map(row => row.number)
    },

    // Tournament wins only — one row per championship. Never reads/writes
    // `results` (trivia/chain leaderboard), so /tourney stats can never leak or
    // be leaked into by the other game modes. `type` keeps trivia tournament
    // titles and Wordle Tournament titles as two separate counts under one
    // table — see the migration above for why the default is 'trivia'.
    recordTournamentWin(jid, player, ts, type = 'trivia') {
      stmtInsertTournamentWin.run(jid, player, ts, type)
    },

    // Titles are rare events (not a recurring weekly board like the other
    // leaderboards), so unlike leaderboard() this shows every title holder
    // by default (limit -1 = unlimited in SQLite), not just a top 10.
    tournamentStats(jid, limit = -1, type = 'trivia', since = 0) {
      return stmtSelectTournamentWins.all(jid, type, since, limit)
    },

    // Single-row-per-group JSON blob: the whole bracket (entrants, rounds,
    // fixtures, whose turn it is) so a tournament survives a restart. See
    // engine/tournament.js's serialize()/restore.
    saveTournament(jid, data, ts) {
      timed('saveTournament', () => stmtSaveTournament.run(jid, JSON.stringify(data), ts))
    },

    loadTournament(jid) {
      const row = stmtLoadTournament.get(jid)
      if (!row) return null
      try {
        return JSON.parse(row.data)
      } catch {
        return null // corrupt row: caller must treat this the same as "not found"
      }
    },

    deleteTournament(jid) {
      stmtDeleteTournament.run(jid)
    },

    // Last time ANY game (wcg/trivia/tournament) started or ran in this chat.
    // Gates the "bot restarted" orphan notice so it only fires in a chat that
    // was actually mid-game, not every group the bot happens to sit in.
    recordGameActivity(jid, ts) {
      timed('recordGameActivity', () => stmtUpsertActivity.run(jid, ts))
    },

    lastGameActivity(jid) {
      const row = stmtGetActivity.get(jid)
      return row ? row.last_at : undefined
    },

    close() {
      db.close()
    },
  }
}

export function startOfWeek(now) {
  const date = new Date(now)
  const dayOfWeek = date.getUTCDay()
  // Monday is 1, so subtract (dayOfWeek - 1) days
  const daysBack = dayOfWeek === 0 ? 6 : dayOfWeek - 1
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() - daysBack)
  return date.getTime()
}
