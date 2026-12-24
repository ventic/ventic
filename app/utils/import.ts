/**
 * Somebody's lists from another place, read out of the file that place lets
 * them download: what they have watched, what they mean to, what they loved.
 *
 * A file and nothing else. There is no account to connect and nothing goes on
 * watching the other side, which is the line the library holds (see CLAUDE.md
 * on Trakt) — this is a box carried over once. IMDb hands out one CSV a list;
 * Letterboxd a ZIP of them, read whole. The columns are found by name, since
 * neither promises an order and both have changed theirs, so anything else that
 * writes an IMDb id or a title and a year reads as well.
 *
 * What a row becomes is TMDB's to say, and only when it is sure: by IMDb id, or
 * by a title and year that match exactly. A film marked watched that never was
 * is worse than one left for the user to mark, and those are listed for them.
 *
 * `bun run check:import` holds the reading and the matching.
 */
import type { Media, MediaType, TmdbItem, TmdbPage } from './tmdb'
import { slim } from './library'
import { mapLimit } from './profiles'
import { tmdb, toMedia } from './tmdb'
import { unzipEntry, zipEntries } from './zip'

/** Where a title goes: played, or on one of the two lists. */
export type ImportTo = 'watched' | 'watchlist' | 'favourites'

/** One title as the file has it. */
export interface ImportRow {
  imdb: string
  title: string
  year: string
  /** When it went on the list, in milliseconds — 0 for a file that doesn't say. */
  added: number
  /** When it was seen, where that is a column of its own. */
  seen: number
}

export interface ImportFile {
  lists: Partial<Record<ImportTo, ImportRow[]>>
  /** The file doesn't say which list it is, so the one named is a guess to ask about. */
  guess?: ImportTo
}

// --- Reading -------------------------------------------------------------------

/** RFC 4180: quoted fields hold commas, line breaks and doubled quotes. */
export function parseCsv(text: string, comma = ','): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const s = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (quoted) {
      if (c !== '"')
        field += c
      else if (s[i + 1] === '"')
        field += s[++i]
      else
        quoted = false
    }
    else if (c === '"' && !field) {
      quoted = true
    }
    else if (c === comma || c === '\n') {
      row.push(field.trim())
      field = ''
      if (c === '\n') {
        rows.push(row)
        row = []
      }
    }
    else {
      field += c
    }
  }
  if (field || row.length)
    rows.push([...row, field.trim()])
  return rows
}

/** The names each column goes by, as `heading` spells them. */
const COLUMNS = {
  imdb: ['const', 'tconst', 'imdbid', 'imdb'],
  title: ['title', 'name'],
  year: ['year'],
  added: ['created', 'date', 'dateadded'],
  seen: ['watcheddate', 'daterated'],
}

const heading = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')

/**
 * Midday where the user is. The files carry a day and no time, and read as UTC
 * midnight it is the evening before for half the world.
 */
function day(value = '') {
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(value) ?? []
  const at = y ? new Date(Number(y), Number(m) - 1, Number(d), 12).getTime() : 0
  return at > 0 && at <= Date.now() ? at : 0
}

export function readRows(text: string): ImportRow[] {
  for (const comma of [',', ';']) {
    const table = parseCsv(text, comma)
    // The first row that heads a list of titles, not the first row: a Letterboxd
    // list opens with a table about the list itself.
    const top = table.findIndex(row => {
      const names = row.map(heading)
      return COLUMNS.imdb.some(n => names.includes(n)) || (COLUMNS.title.some(n => names.includes(n)) && names.includes('year'))
    })
    if (top < 0)
      continue
    const names = table[top]!.map(heading)
    const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, called]) =>
      [key, names.findIndex(n => called.includes(n))])) as Record<keyof typeof COLUMNS, number>
    return latest(table.slice(top + 1).flatMap(row => {
      const imdb = /^tt\d+$/.test(row[at.imdb] ?? '') ? row[at.imdb]! : ''
      const title = row[at.title] ?? ''
      const year = /^\d{4}$/.test(row[at.year] ?? '') ? row[at.year]! : ''
      return imdb || (title && year) ? [{ imdb, title, year, added: day(row[at.added]), seen: day(row[at.seen]) }] : []
    }))
  }
  return []
}

const rowKey = (row: ImportRow) => row.imdb || `${foldTitle(row.title)}|${row.year}`

/** One row a title, at its latest: a diary has a line for every time it was seen. */
function latest(rows: ImportRow[]) {
  const out = new Map<string, ImportRow>()
  for (const row of rows) {
    const known = out.get(rowKey(row))
    if (known)
      Object.assign(known, { added: Math.max(known.added, row.added), seen: Math.max(known.seen, row.seen) })
    else
      out.set(rowKey(row), { ...row })
  }
  return [...out.values()]
}

function decode(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  catch {
    // What IMDb wrote until a few years ago, and people keep these files.
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** Letterboxd's own files, by where they sit in its ZIP. */
const LETTERBOXD: Record<string, ImportTo> = {
  'watched.csv': 'watched',
  'diary.csv': 'watched',
  'watchlist.csv': 'watchlist',
  'likes/films.csv': 'favourites',
}

export async function readImport(name: string, bytes: Uint8Array): Promise<ImportFile> {
  const lists: ImportFile['lists'] = {}
  const entries = zipEntries(bytes)
  if (!entries) {
    const rows = readRows(decode(bytes))
    const guess = /watchlist/i.test(name)
      ? 'watchlist'
      : /like|favou?rite/i.test(name)
        ? 'favourites'
        : /watched|rating|diary|review|history/i.test(name) || rows.some(r => r.seen && !r.added) ? 'watched' : 'watchlist'
    return rows.length ? { lists: { [guess]: rows }, guess } : { lists }
  }
  for (const entry of entries) {
    // Some of them come inside a folder named after the account and some don't.
    // One folder at most: `deleted/diary.csv` is what the user took back.
    const path = entry.name.replace(/^letterboxd-[^/]*\//, '')
    const to = LETTERBOXD[path]
    const file = to && await unzipEntry(bytes, entry)
    if (to && file)
      lists[to] = latest([...lists[to] ?? [], ...readRows(decode(file))])
  }
  for (const to of Object.keys(lists) as ImportTo[]) {
    if (!lists[to]!.length)
      delete lists[to]
  }
  return { lists }
}

// --- Matching ------------------------------------------------------------------

/** A title as two catalogues would agree on it: no case, accents or punctuation, unless that is all there is ("$"). */
export function foldTitle(title: string) {
  return title.normalize('NFKD').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '') || title.trim()
}

const yearOf = (item: TmdbItem) => Number((item.release_date ?? item.first_air_date ?? '').slice(0, 4))

/**
 * Asked again a few times before giving up: a few hundred lookups in a row is
 * where TMDB says 429, and that is a wait and not an answer.
 */
async function ask<T>(path: string, params: Record<string, unknown>, wait: number): Promise<T | null> {
  for (let tries = 0; ; tries++) {
    try {
      return await tmdb<T>(path, params)
    }
    catch (e) {
      if ((e as { response?: { status?: number } }).response?.status === 404)
        return null
      if (tries === 3)
        throw e
      await new Promise(resolve => setTimeout(resolve, wait * 2 ** tries))
    }
  }
}

/** The film or show a row means, or null where TMDB can't say for certain. */
export async function findTitle(row: ImportRow, wait = 1000): Promise<Media | null> {
  if (row.imdb) {
    const found = await ask<{ movie_results?: TmdbItem[], tv_results?: TmdbItem[] }>(`/find/${row.imdb}`, { external_source: 'imdb_id' }, wait)
    const film = found?.movie_results?.[0]
    const show = found?.tv_results?.[0]
    return film ? toMedia(film, 'movie') : show ? toMedia(show, 'tv') : null
  }

  // Asked in English, which is what the file's titles are in, whatever the app is.
  const search = async (type: MediaType, more: Record<string, unknown>, slack: number) => {
    const page = await ask<TmdbPage>(`/search/${type}`, { query: row.title, language: 'en-US', ...more }, wait)
    const same = (page?.results ?? []).filter(item =>
      Math.abs(yearOf(item) - Number(row.year)) <= slack
      && [item.title, item.name, item.original_title, item.original_name].some(t => t && foldTitle(t) === foldTitle(row.title)))
    // A remake a year on is another film, so the right year first.
    return same.find(item => yearOf(item) === Number(row.year)) ?? (same.length === 1 ? same[0] : undefined)
  }
  const film = await search('movie', { year: row.year }, 0) ?? await search('movie', {}, 1)
  const type: MediaType = film ? 'movie' : 'tv'
  const item = film ?? await search('tv', {}, 1)
  if (!item)
    return null
  // The card is kept, so it is kept in the user's language.
  const card = tmdbLanguage().startsWith('en') ? null : await ask<TmdbPage>(`/search/${type}`, { query: row.title }, wait)
  return toMedia(card?.results.find(i => i.id === item.id) ?? item, type)
}

/**
 * Every row looked up, a few at a time and each title once — a film somebody
 * loved is on their watched list too. Stops where it is when `signal` says so,
 * and throws when TMDB stops answering; either way `onFound` has had what was
 * found until then.
 */
export async function findTitles<T extends ImportRow>(rows: T[], onFound: (row: T, media: Media | null) => void, signal?: AbortSignal, wait = 1000) {
  const asked = new Map<string, Promise<Media | null>>()
  let over = false
  await mapLimit(rows, 5, async row => {
    if (over || signal?.aborted)
      return
    const key = rowKey(row)
    if (!asked.has(key))
      asked.set(key, findTitle(row, wait))
    try {
      onFound(row, await asked.get(key)!)
    }
    catch (e) {
      over = true
      throw e
    }
  })
}

/**
 * Is there room to keep all of these? Storage that runs out doesn't say so to
 * anyone: the map stays right on screen and is the old one after a restart, and
 * so is everything watched from then on. Asked by trying, since how much a
 * webview allows differs, in characters that take two bytes, as some count them.
 */
export function roomFor(titles: { media: Media }[], storage: Pick<Storage, 'setItem' | 'removeItem'>) {
  const size = titles.reduce((n, t) => n + JSON.stringify(slim(t.media)).length + 120, 0)
  try {
    storage.setItem('room', '\u0100'.repeat(size))
    return true
  }
  catch {
    return false
  }
  finally {
    storage.removeItem('room')
  }
}
