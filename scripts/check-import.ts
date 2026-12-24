// Self-check for bringing in lists from IMDb and Letterboxd: `bun scripts/check-import.ts`.
//
// Both write files nobody promised the shape of, and what is read out of them
// is marked as watched in somebody's library. So the reading is held to the
// shapes both are known to write, and the matching to never saying yes to a
// film it isn't sure of. With --live it also asks TMDB itself.
import assert from 'node:assert'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { findTitle, findTitles, foldTitle, parseCsv, readImport, readRows, roomFor } from '../app/utils/import'
import './i18n-stub'

const bytes = (text: string) => new TextEncoder().encode(text)
const day = (at: number) => at && new Date(at).toLocaleDateString('sv-SE')

// --- The file --------------------------------------------------------------------

assert.deepEqual(parseCsv('a,"b, ""c""\nd",e\r\n1,,3'), [['a', 'b, "c"\nd', 'e'], ['1', '', '3']], 'quotes hold commas, quotes and line breaks')

const IMDB_LIST = `\uFEFFPosition,Const,Created,Modified,Description,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors,Your Rating,Date Rated
1,tt0017136,2024-05-06,2024-05-06,"Seen it, twice.
Again soon",Metropolis,Metropolis,https://www.imdb.com/title/tt0017136/,Movie,8.3,153,1927,"Drama, Sci-Fi",190000,1927-01-10,Fritz Lang,9,2023-04-05`
const [metropolis] = readRows(IMDB_LIST)
assert.deepEqual([metropolis!.imdb, metropolis!.title, metropolis!.year, day(metropolis!.added), day(metropolis!.seen)], ['tt0017136', 'Metropolis', '1927', '2024-05-06', '2023-04-05'])

const IMDB_RATINGS = `Const,Your Rating,Date Rated,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors
tt0013442,10,2021-10-31,"Nosferatu","Nosferatu, eine Symphonie des Grauens",https://www.imdb.com/title/tt0013442,Movie,7.8,94,1922,"Fantasy, Horror",110000,"1922-03-04","F.W. Murnau"`
assert.equal((await readImport('0f3a.csv', bytes(IMDB_RATINGS))).guess, 'watched', 'rated is watched, whatever the file is called')
assert.equal((await readImport('WATCHLIST.csv', bytes(IMDB_LIST))).guess, 'watchlist')
assert.equal((await readImport('list.csv', bytes(IMDB_LIST))).guess, 'watchlist', 'and a list that says nothing is asked about')

assert.equal(readRows('Letterboxd list export v7\nDate,Name,Tags,URL,Description\n2024-01-01,Silent ones,,https://boxd.it/l,\n\nPosition,Name,Year,URL,Description\n1,Metropolis,1927,https://boxd.it/a,\n')[0]!.title, 'Metropolis', 'a Letterboxd list opens with a table about itself')
assert.equal(readRows('Name;Year\nMetropolis;1927')[0]!.year, '1927', 'saved again by a spreadsheet that separates with semicolons')
assert.equal(readRows('Name,Year\nMetropolis,\n,1927').length, 0, 'a title with no year is anybody\'s guess')
assert.deepEqual((await readImport('holiday.csv', bytes('Item,Price\nTent,120'))).lists, {}, 'any other table is nothing to import')
assert.equal(readRows('Date,Name,Year\n2999-01-01,Metropolis,1927')[0]!.added, 0, 'a day that hasn\'t come is no day')
{
  const old = new Uint8Array([...bytes('Const,Title,Year\ntt0050986,Smultronst'), 0xE4, ...bytes('llet,1957')])
  assert.equal((await readImport('ratings.csv', old)).lists.watched![0]!.title, 'Smultronstället', 'IMDb wrote Windows-1252 for years')
}

/** A Letterboxd export as its ZIP is laid out, by Python's zipfile. */
const ZIP = [
  'UEsDBBQAAAAIAIAYIlyPikjabgAAAIYAAAAzAAAAbGV0dGVyYm94ZC1zb21lb25lLTIwMjYtMDEtMDItMDMtMDQtdXRjL3dhdGNoZWQuY3N2c0ksSdXxS8',
  'xN1YlMTSzS8UktKUktSsqvSFEIDfLkMjIwMtE1MNI1MNTxyy9OSy1KLCnVMbQ0MtLJKCkpKLbS1wcp1css0U9EqDXSUXLPz09R8M0vysvMS9dR8M0sLlZw',
  'yS9LVQLqNTXF0JvEBQBQSwMEFAAAAAgAgBgiXAC7TNqCAAAAuAAAADEAAABsZXR0ZXJib3hkLXNvbWVvbmUtMjAyNi0wMS0wMi0wMy0wNC11dGMvZGlhcn',
  'kuY3N2jc47DsIwEATQnlPkAGP8iSmgToOEUlggRLnES5ICguxFcHwc4AB0U8wbTUPCaOnKODEl7FiE03l6xeoQtggk461H4CdJN2BPfcZxjhyrpsiFM84r',
  '45SxaKd84UTygF07h0Hknjdaz1vLUXQHD6D0a2WNqu2XWvsHjViVd/mj/U+/AVBLAwQUAAAACACAGCJcCuloo0sAAABLAAAANQAAAGxldHRlcmJveGQtc2',
  '9tZW9uZS0yMDI2LTAxLTAyLTAzLTA0LXV0Yy93YXRjaGxpc3QuY3N2c0ksSdXxS8xN1YlMTSzS8UktKUktSsqvSFEIDfLkMjIwMtE1MNY1MNTxTS0pyi/I',
  'z8ks1jG0NDLXySgpKSi20tcHqdXLLNFP5QIAUEsDBBQAAAAIAIAYIlwItBkySgAAAEoAAAA3AAAAbGV0dGVyYm94ZC1zb21lb25lLTIwMjYtMDEtMDItMD',
  'MtMDQtdXRjL2xpa2VzL2ZpbG1zLmNzdnNJLEnV8UvMTdWJTE0s0vFJLSlJLUrKr0hRCA3y5DIyMDLRNTDSNTDW8csvTkstSiwp1TG0NDLSySgpKSi20tcH',
  'KdXLLNFP5AIAUEsDBBQAAAAIAIAYIlw9kpFwagAAAHsAAAA5AAAAbGV0dGVyYm94ZC1zb21lb25lLTIwMjYtMDEtMDItMDMtMDQtdXRjL2RlbGV0ZWQvZG',
  'lhcnkuY3N2RYzNCkBAFIX3nmIe4DBjlpayUbKYSJYXNyQ/cYvHN1bqLM7p6zsZCaOkldEynShYhM9ufwZVuxyOZN5GOL5J+gkVjRear/KgMm8G1lgTmtjH',
  'w4U3lVK/wBq/J5HjSrT+zqJZ9IMYwC8EL1BLAwQUAAAACACAGCJcDjCSeCgAAAAoAAAAMwAAAGxldHRlcmJveGQtc29tZW9uZS0yMDI2LTAxLTAyLTAzLT',
  'A0LXV0Yy9wcm9maWxlLmNzdnNJLElV8MrPzEtN0QktTi3KS8xN5TIyMDLQNTAEIp3i/NzU/LxULgBQSwECFAMUAAAACACAGCJcj4pI2m4AAACGAAAAMwAA',
  'AAAAAAAAAAAAgAEAAAAAbGV0dGVyYm94ZC1zb21lb25lLTIwMjYtMDEtMDItMDMtMDQtdXRjL3dhdGNoZWQuY3N2UEsBAhQDFAAAAAgAgBgiXAC7TNqCAA',
  'AAuAAAADEAAAAAAAAAAAAAAIABvwAAAGxldHRlcmJveGQtc29tZW9uZS0yMDI2LTAxLTAyLTAzLTA0LXV0Yy9kaWFyeS5jc3ZQSwECFAMUAAAACACAGCJc',
  'Culoo0sAAABLAAAANQAAAAAAAAAAAAAAgAGQAQAAbGV0dGVyYm94ZC1zb21lb25lLTIwMjYtMDEtMDItMDMtMDQtdXRjL3dhdGNobGlzdC5jc3ZQSwECFA',
  'MUAAAACACAGCJcCLQZMkoAAABKAAAANwAAAAAAAAAAAAAAgAEuAgAAbGV0dGVyYm94ZC1zb21lb25lLTIwMjYtMDEtMDItMDMtMDQtdXRjL2xpa2VzL2Zp',
  'bG1zLmNzdlBLAQIUAxQAAAAIAIAYIlw9kpFwagAAAHsAAAA5AAAAAAAAAAAAAACAAc0CAABsZXR0ZXJib3hkLXNvbWVvbmUtMjAyNi0wMS0wMi0wMy0wNC',
  '11dGMvZGVsZXRlZC9kaWFyeS5jc3ZQSwECFAMUAAAACACAGCJcDjCSeCgAAAAoAAAAMwAAAAAAAAAAAAAAgAGOAwAAbGV0dGVyYm94ZC1zb21lb25lLTIw',
  'MjYtMDEtMDItMDMtMDQtdXRjL3Byb2ZpbGUuY3N2UEsFBgAAAAAGAAYAUAIAAAcEAAAAAA==',
].join('')
const box = await readImport('letterboxd-someone.zip', Buffer.from(ZIP, 'base64'))
assert.equal(box.guess, undefined, 'its files say which list each is')
assert.deepEqual(box.lists.watched!.map(r => [r.title, r.year, day(r.seen)]), [['Nosferatu', '1922', '2024-10-31'], ['Good Morning, Miss Dove', '1955', 0]], 'the diary dates what was watched, at its latest, and what was deleted from it stays deleted')
assert.deepEqual(box.lists.watchlist!.map(r => r.title), ['Metropolis'])
assert.deepEqual(box.lists.favourites!.map(r => r.title), ['Nosferatu'])

// --- The match ---------------------------------------------------------------------

assert.equal(foldTitle('Amélie & Me!'), foldTitle('amelie and me'))
assert.notEqual(foldTitle('$'), foldTitle('!'), 'a title that is all punctuation is still a title')

const g = globalThis as Record<string, unknown>
const live = process.argv.includes('--live')
let language = 'en-US'
g.tmdbLanguage = () => language
g.useSettingsStore = () => ({ tmdbKey: '' })
g.useRuntimeConfig = () => ({ public: { TMDB_API: live ? readFileSync('.env', 'utf8').match(/TMDB_API\w*=["']?([^"'\n]+)/)?.[1] : '' } })

const FILMS = [
  { id: 1, title: 'Fall', original_title: 'Fall', release_date: '2022-08-11' },
  { id: 2, title: 'Fall', original_title: 'Fall', release_date: '1997-01-01' },
  { id: 3, title: 'The Fall', original_title: 'The Fall', release_date: '2006-09-09' },
]
let asked: string[] = []
let refuse = 0
g.$fetch = async (path: string, { params }: { params: Record<string, unknown> }) => {
  asked.push(`${path} ${params.query ?? ''} ${params.language}`)
  if (refuse && refuse--)
    throw Object.assign(new Error('429'), { response: { status: 429 } })
  if (path.startsWith('/find/'))
    return path === '/find/tt1' ? { movie_results: [], tv_results: [{ id: 9, name: 'Serie', first_air_date: '2001-01-01' }] } : { movie_results: [], tv_results: [] }
  const found = path === '/search/movie' ? FILMS.filter(f => f.title.includes(String(params.query)) && (!params.year || f.release_date.startsWith(String(params.year)))) : []
  return { results: params.language === 'sl-SI' ? found.map(f => ({ ...f, title: `${f.title} (sl)` })) : found }
}
const row = (title: string, year: string, imdb = '') => ({ title, year, imdb, added: 0, seen: 0 })

if (!live) {
  assert.equal((await findTitle(row('Fall', '2022')))?.id, 1)
  assert.equal((await findTitle(row('Fall', '1996')))?.id, 2, 'a year out is two catalogues disagreeing on a premiere')
  assert.equal(await findTitle(row('Fall', '2010')), null, 'and further out is another film')
  assert.equal(await findTitle(row('Fal', '2022')), null, 'as is one that only starts the same')
  const show = await findTitle(row('', '', 'tt1'))
  assert.deepEqual([show?.id, show?.type], [9, 'tv'], 'an IMDb id is asked for by itself, and says film or show')
  assert.equal(await findTitle(row('Fall', '2022', 'tt2')), null, 'one TMDB has never heard of isn\'t looked for by name')

  language = 'sl-SI'
  assert.equal((await findTitle(row('Fall', '2022')))?.title, 'Fall (sl)', 'matched in English and kept in the user\'s language')
  language = 'en-US'

  refuse = 2
  assert.equal((await findTitle(row('Fall', '2022'), 1))?.id, 1, 'told to slow down, it asks again')

  asked = []
  const got: (number | undefined)[] = []
  await findTitles([row('Fall', '2022'), row('Fall', '1997'), row('Fall', '2022')], (_, m) => got.push(m?.id))
  assert.deepEqual(got.sort(), [1, 1, 2])
  assert.equal(asked.length, 2, 'a film on two lists is looked up once')

  const stop = new AbortController()
  let n = 0
  await findTitles(Array.from({ length: 60 }, (_, i) => row(`Film ${i}`, '2000')), () => ++n === 5 && stop.abort(), stop.signal)
  assert.ok(n < 15, `stopping stops (${n} looked up)`)

  refuse = 1e6
  await assert.rejects(findTitles(Array.from({ length: 60 }, (_, i) => row(`Film ${i}`, '2000')), () => {}, undefined, 1), 'and TMDB gone for good is said, not a list of films nobody could find')
  refuse = 0
}
else {
  delete g.$fetch
  g.$fetch = async (path: string, { baseURL, params, headers }: { baseURL: string, params: Record<string, string>, headers: Record<string, string> }) => {
    const res = await fetch(`${baseURL}${path}?${new URLSearchParams(params)}`, { headers })
    if (!res.ok)
      throw Object.assign(new Error(String(res.status)), { response: res })
    return res.json()
  }
  for (const r of [row('', '', 'tt0017136'), row('', '', 'tt0903747'), row('Nosferatu', '1922'), row('Dekalog', '1989'), row('Imagine Me & You', '2005'), row('Hannah Gadsby: Nanette', '2018'), row('Vivre Sa Vie', '1962'), row('Fall', '2022'), row('No Such Film At All', '1999')]) {
    const m = await findTitle(r)
    console.info(`${r.imdb || `${r.title} (${r.year})`} -> ${m ? `${m.type} ${m.id} ${m.title} (${m.year})` : 'not sure'}`)
  }
}

// --- Keeping it --------------------------------------------------------------------

{
  const held = new Map<string, string>()
  const storage = {
    setItem: (k: string, v: string) => {
      if (v.length > 5000)
        throw new Error('QuotaExceededError')
      held.set(k, v)
    },
    removeItem: (k: string) => held.delete(k),
  }
  const card = { media: { id: 1, type: 'movie' as const, title: 'Fall', year: '2022', poster: null, backdrop: null, overview: '', rating: 0, genreIds: [] } }
  assert.equal(roomFor([card], storage), true)
  assert.equal(roomFor(Array.from<typeof card>({ length: 1000 }).fill(card), storage), false, 'a full device is noticed before anything is written, not after a restart')
  assert.equal(held.size, 0, 'and asking leaves nothing behind')
}
const store = readFileSync('app/stores/library.ts', 'utf8')
assert.match(store, /if \(key in map\.value \|\| key in added/, 'what the library already says about a title stays')
assert.match(store, /deleted\.value\[`\$\{name\}:\$\{key\}`\] \?\? 0\) >= at \? Date\.now\(\) : at/, 'and a title once taken off is put back in a way the next sync believes')

console.info('import: ok')
