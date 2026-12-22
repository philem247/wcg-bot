// Spelling clips: downloaded on first use from sabrina-aip/spellcheck (no
// licence — never commit the audio) and cached on disk, oldest deleted first.
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const BASE = 'https://raw.githubusercontent.com/sabrina-aip/spellcheck/HEAD/assets/audio'
const FOLDERS = { easy: 'levelOneNEW', medium: 'levelTwoNEW', hard: 'levelThreeNEW' }
const MIN_BYTES = 1000 // anything smaller is an error page, not a clip

export function createSpellingAudio({
  dir = join('data', 'spelling-cache'),
  fetch = globalThis.fetch,
  maxBytes = 200 * 1024 * 1024,
  timeoutMs = 10_000,
} = {}) {
  const pathOf = (word) => resolve(dir, `${word}.mp3`)
  const isCached = (word) => existsSync(pathOf(word))

  function prune(keep) {
    const files = readdirSync(dir).filter((f) => f.endsWith('.mp3')).map((f) => {
      const path = resolve(dir, f)
      const s = statSync(path)
      return { path, size: s.size, at: s.mtimeMs }
    })
    let total = files.reduce((n, f) => n + f.size, 0)
    for (const f of files.sort((a, b) => a.at - b.at)) {
      if (total <= maxBytes) break
      if (f.path === keep) continue
      try { unlinkSync(f.path); total -= f.size } catch { /* in use or gone */ }
    }
  }

  async function getClip(word, level) {
    if (!/^[a-z]+$/.test(word) || !FOLDERS[level]) throw new Error('bad clip request')
    const path = pathOf(word)
    if (existsSync(path)) return path
    const res = await fetch(`${BASE}/${FOLDERS[level]}/${word}.mp3`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`clip download failed: HTTP ${res.status}`)
    const data = Buffer.from(await res.arrayBuffer())
    if (data.length < MIN_BYTES) throw new Error(`clip download failed: only ${data.length} bytes`)
    mkdirSync(dir, { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, data)
    renameSync(tmp, path)
    prune(path)
    return path
  }

  return { getClip, isCached }
}
