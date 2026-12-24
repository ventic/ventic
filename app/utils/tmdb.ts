// TMDB v3 — https://developer.themoviedb.org/reference/intro/getting-started
// The token in TMDB_API is the v4 "API Read Access Token" (sent as a Bearer).

import { mapLimit } from './profiles'
import { images, offlineTitles, shelve, shelved, unanswered } from './shelf'

export type MediaType = 'movie' | 'tv'

export interface TmdbItem {
  id: number
  media_type?: MediaType | 'person'
  title?: string
  name?: string
  release_date?: string
  first_air_date?: string
  poster_path?: string | null
  backdrop_path?: string | null
  overview?: string
  vote_average?: number
  vote_count?: number
  genre_ids?: number[]
  original_language?: string
  original_title?: string
  original_name?: string
}

export interface TmdbPage<T = TmdbItem> {
  page: number
  results: T[]
  total_pages: number
  total_results: number
}

export interface Genre {
  id: number
  name: string
}

/** TMDB's Animation genre, in both the movie and tv lists. */
export const ANIMATION = 16

/** Everything the UI renders, with movie/tv field differences already flattened. */
export interface Media {
  id: number
  type: MediaType
  title: string
  year: string
  /** Raw TMDB paths — size is picked at render time by posterUrl/backdropUrl. */
  poster: string | null
  backdrop: string | null
  overview: string
  rating: number
  genreIds: number[]
  /**
   * ISO 639-1 original language. Optional because a card snapshot stored before
   * it was kept has none — see `kindOf` for what stands in there.
   */
  lang?: string
  /**
   * Episode counts per season, and only on a *show's* snapshot. A list response
   * carries none — only a detail one fills this in — but once it has, the
   * library can work out which episode comes next without asking TMDB again,
   * which is what keeps a show in "Continue watching" across a season boundary
   * (see `continuing`).
   */
  seasons?: { number: number, episodes: number }[]
}

export function tmdb<T>(path: string, params?: Record<string, unknown>): Promise<T> {
  // The user's own token wins when they have set one — see `tmdbKey` in the
  // settings store for why that escape hatch exists.
  const key = useSettingsStore().tmdbKey || useRuntimeConfig().public.TMDB_API
  // Titles and overviews come back in whatever the app is set to, as the
  // regional tag TMDB wants (`pt-BR` for the `pt` the URL carries) — see
  // `tmdbLanguage`. A title it has no translation of falls back to the original
  // one; a description comes back empty, which is what `withEnglish` is for.
  const query = { language: tmdbLanguage(), ...params }
  // Typed as it resolves, not as Nitro's route types would have it — `.then` on
  // those is a type instantiation too deep for the checker.
  //
  // With a limit, because a network that blocks TMDB often says nothing at all
  // rather than no: without one a page waits on it for minutes, and nothing
  // ever says why. ofetch's own retry adds nothing to it: it reuses the signal
  // that has just run out.
  const asked = ($fetch<T>(path, { baseURL: 'https://api.themoviedb.org/3', params: query, headers: { Authorization: `Bearer ${key}` }, timeout: 15_000 }) as Promise<T>).catch(async e => {
    // No answer at all, where an HTTP error is an answer: offline, whatever
    // `navigator.onLine` says — an always-on VPN with nothing under it keeps
    // that true with Wi-Fi and data off. An answer is no proof of the
    // opposite, since the HTTP cache gives one with no network; `reachable`.
    // Waited for, so a page goes from loading to its offline list and not by
    // way of an error.
    if (!(e as { response?: unknown }).response)
      await unanswered()
    throw e
  })

  // A title downloaded to watch with no network keeps its pages: kept from what
  // is fetched while there is one, answered from when there isn't (see
  // utils/offline). Everything else is TMDB's to answer or not.
  const title = /^\/(movie|tv)\/(\d+)(?:\/|$)/.exec(path)
  if (!title)
    return asked
  const id = `${path}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`
  return asked.then(
    data => {
      if (offlineTitles.keeps(`${title[1]}:${title[2]}`))
        shelve('tmdb', id, data)
      return data
    },
    async e => (await shelved<T>('tmdb', id)) ?? Promise.reject(e),
  )
}

/**
 * An answer with the holes in its translation filled from the English one.
 *
 * TMDB sends an empty string for a description it has no translation of, and
 * "Episode 4" for an episode's name — in Slovenian that is every episode of
 * Breaking Bad. English is what the reader gets everywhere else the app has no
 * words of their own, so it is here too. Only an answer with something missing
 * costs the second request, and one that fails leaves the first as it was.
 */
export async function withEnglish<T>(path: string, params: Record<string, unknown> | undefined, lacks: (raw: T) => boolean, fill: (raw: T, english: T) => T): Promise<T> {
  const inEnglish = tmdbLanguage().startsWith('en')
  const raw = await tmdb<T>(path, params)
  if (inEnglish || !lacks(raw))
    return raw
  // Not `append_to_response`: nothing appended is ever filled in.
  const { append_to_response: _, ...rest } = params ?? {}
  const english = await tmdb<T>(path, { ...rest, language: 'en-US' }).catch(() => null)
  return english ? fill(raw, english) : raw
}

const IMAGE_BASE = 'https://image.tmdb.org/t/p'

/**
 * A picture by its TMDB path: the copy saved with a download first (see
 * `keepImage` and utils/offline), whatever size it was saved at — the one way
 * a poster shows with no network — else TMDB's, at the size asked for.
 */
function picture(path: string, size: string) {
  return images.get(path) ?? `${IMAGE_BASE}/${size}${path}`
}

const POSTER_SIZES = [92, 154, 185, 342, 500, 780] as const

export type PosterSize = `w${typeof POSTER_SIZES[number]}`

export function posterUrl(path?: string | null, size: PosterSize = 'w342') {
  return path ? picture(path, size) : null
}

/** Smallest bucket that still covers `width` device pixels — callers pass CSS px * dpr. */
export function posterFor(width: number): PosterSize {
  return `w${POSTER_SIZES.find(size => size >= width) ?? 780}`
}

export function backdropUrl(path?: string | null, size: 'w780' | 'w1280' | 'original' = 'w780') {
  return path ? picture(path, size) : null
}

/**
 * Which picture sits behind the app — and so, with "take the colour from what's
 * on screen", which one the palette is generated from. A picture of the user's
 * own is the background the app rests on: artwork covers it only while they are
 * on a title (`artWins`), never because a browse page opened on some row.
 */
export function backdropFor(mode: 'art' | 'custom' | 'off', artPath: string | null | undefined, image: string, artWins: boolean) {
  if (mode === 'off')
    return undefined
  const url = backdropUrl(artPath, 'w1280')
  if (mode === 'art')
    return url ?? undefined
  return (artWins && url) || image || undefined
}

export function profileUrl(path?: string | null, size: 'w45' | 'w185' | 'h632' = 'w185') {
  return path ? picture(path, size) : null
}

/** Episode thumbnails. */
export function stillUrl(path?: string | null, size: 'w300' | 'w780' = 'w300') {
  return path ? picture(path, size) : null
}

/** Title treatments (transparent PNG) — used instead of text in the hero. */
export function logoUrl(path?: string | null, size: 'w300' | 'w500' = 'w500') {
  return path ? picture(path, size) : null
}

/** A TMDB picture at a size, from TMDB — what `keepImage` saves for offline. */
export function tmdbImage(path: string, size: string) {
  return `${IMAGE_BASE}/${size}${path}`
}

/**
 * Route to a media detail page. Also the shape `[type]/[id].vue` validates.
 *
 * Every link helper here runs its path through `localePath`, which is the
 * identity under the app's `no_prefix` strategy — it is the one place that
 * would have to change if the language ever went back into the URL, instead of
 * the ~40 call sites.
 */
export function mediaLink(media: Pick<Media, 'id' | 'type'>) {
  return localePath(`/${media.type}/${media.id}`)
}

export function personLink(id: string | number) {
  return localePath(`/person/${id}`)
}

export function seasonLink(showId: string | number, season: number) {
  return localePath(`/tv/${showId}/season/${season}`)
}

export function episodeLink(showId: string | number, season: number, episode: number) {
  return `${seasonLink(showId, season)}/episode/${episode}`
}

/**
 * Route to the player. It takes the TMDB id rather than a magnet: the source
 * lookup (utils/torrents.ts) happens there, so every Play button in the app
 * only needs what it already has on screen.
 */
export function watchLink(type: MediaType, id: string | number, season?: number, episode?: number) {
  const query = new URLSearchParams({ type, id: String(id) })
  if (season && episode) {
    query.set('s', String(season))
    query.set('e', String(episode))
  }
  return `${localePath('/watch')}?${query}`
}

/**
 * TMDB's word for where a title stands. It answers this one in English whatever
 * language it is asked in, so the nine of them are translated here; one it adds
 * later shows as it came.
 */
const STATUS: Record<string, () => string> = {
  'Released': () => $t('Released'),
  'Ended': () => $t('Ended'),
  'Returning Series': () => $t('Returning'),
  'Canceled': () => $t('Cancelled'),
  'In Production': () => $t('In production'),
  'Post Production': () => $t('Post-production'),
  'Planned': () => $t('Planned'),
  'Rumored': () => $t('Rumoured'),
  'Pilot': () => $t('Pilot'),
}
export function statusText(status: string) {
  return STATUS[status]?.() ?? status
}

/** 148 -> "2h 28m". */
export function runtimeText(minutes?: number) {
  if (!minutes)
    return ''
  const h = Math.floor(minutes / 60)
  return h ? $t('{hours}h {minutes}m', { hours: h, minutes: minutes % 60 }) : $t('{minutes}m', { minutes })
}

export function moneyText(amount?: number) {
  if (!amount)
    return ''
  // Currency stays USD — it is TMDB's figure, not a converted one — but the
  // grouping and the compact suffix follow the reader's language.
  return amount.toLocaleString(uiLocale(), { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 })
}

/**
 * A TMDB date as the reader's locale writes it.
 *
 * The `T00:00` is the whole of it. TMDB gives a bare `YYYY-MM-DD`, which
 * `new Date` reads as midnight *UTC* and `toLocaleDateString` then renders in
 * the reader's own zone — so every air date and every birthday came out a day
 * early for everyone west of Greenwich. Adding the time with no zone on it
 * makes it midnight *here*, which is what a date carrying no time ever meant.
 */
export function dateText(date?: string) {
  if (!date)
    return ''
  const local = /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00` : date
  return new Date(local).toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * Whole years since a date — someone's age today, or 0 if there is no date.
 *
 * Split rather than parsed. TMDB gives a bare `YYYY-MM-DD`, which `new Date`
 * reads as midnight *UTC* — so everywhere west of Greenwich the birthday landed
 * a day early and everyone was a year older for a day. There is no time in the
 * string and no timezone for it to be moved between; the three numbers are the
 * whole of it.
 */
export function yearsSince(date: string) {
  const [year, month, day] = date.split('-').map(Number)
  if (!year || !month || !day)
    return 0
  const now = new Date()
  // A birthday still to come this year hasn't been had yet.
  const early = now.getMonth() + 1 < month
    || (now.getMonth() + 1 === month && now.getDate() < day)
  return Math.max(0, now.getFullYear() - year - (early ? 1 : 0))
}

/**
 * `type` is the fallback for endpoints that don't return media_type
 * (everything except /search/multi and /trending/all). Returns null for
 * people, which /search/multi mixes into results.
 */
export function toMedia(item: TmdbItem, type?: MediaType): Media | null {
  const mediaType = item.media_type ?? type
  if (mediaType !== 'movie' && mediaType !== 'tv')
    return null

  return {
    id: item.id,
    type: mediaType,
    title: item.title ?? item.name ?? $t('Untitled'),
    year: (item.release_date ?? item.first_air_date ?? '').slice(0, 4),
    poster: item.poster_path ?? null,
    backdrop: item.backdrop_path ?? null,
    overview: item.overview ?? '',
    rating: item.vote_average ?? 0,
    genreIds: item.genre_ids ?? [],
    lang: item.original_language ?? '',
  }
}

export function useGenres(type: MediaType) {
  return useAsyncData(
    `genres-${type}`,
    () => tmdb<{ genres: Genre[] }>(`/genre/${type}/list`),
    { lazy: true, default: (): Genre[] => [], transform: data => data.genres },
  )
}

/**
 * Title -> IMDb id, for the two cases a library page can't cover: TMDB has no
 * IMDb id on the summary the page was built from, or there is no TMDB entry at
 * all because the user pasted a magnet and its filename is the only clue.
 *
 * Two requests, because /search hands back TMDB ids and only the detail side
 * carries external ones. It runs at most once per playback, on a path that
 * would otherwise have nothing to search a source or subtitles with.
 */
export async function imdbIdByTitle(title: string, series = false, year = ''): Promise<string> {
  if (!title.trim())
    return ''

  const type: MediaType = series ? 'tv' : 'movie'
  try {
    const { results } = await tmdb<TmdbPage>(`/search/${type}`, { query: title })
    // Year is a preference, not a filter: passing it to TMDB turns a wrong
    // guess into no results at all, and "Dune" only needs it to break a tie.
    const hit = (year && results.find(m => (m.release_date ?? m.first_air_date ?? '').startsWith(year)))
      || results[0]
    if (!hit)
      return ''

    const { imdb_id } = await tmdb<{ imdb_id?: string | null }>(`/${type}/${hit.id}/external_ids`)
    return imdb_id ?? ''
  }
  catch {
    return '' // offline, or TMDB has never heard of it
  }
}

// --- Detail ------------------------------------------------------------------

export interface Person {
  id: number
  name: string
  role: string
  profile: string | null
}

export interface Season {
  number: number
  name: string
  episodes: number
  year: string
  poster: string | null
  overview: string
}

export interface Episode {
  number: number
  name: string
  overview: string
  air: string
  runtime: number
  still: string | null
  rating: number
}

/** A season fetched on its own — the show's season list carries no episodes. */
export interface SeasonDetail {
  number: number
  name: string
  overview: string
  air: string
  poster: string | null
  episodes: Episode[]
}

export interface EpisodeDetail extends Episode {
  season: number
  votes: number
  /** Cast credited for this episode only — the regulars are on the show. */
  guests: Person[]
  directors: string[]
  writers: string[]
}

export interface MediaDetail extends Media {
  /** What it was released as, in its own language and script — `lang`'s title. */
  originalTitle: string
  tagline: string
  status: string
  /** Movie length, or the average episode length for a show. */
  runtime: number
  genres: Genre[]
  homepage: string
  imdbId: string | null
  /** US age rating, when TMDB has one. */
  certification: string
  votes: number
  released: string
  /** Transparent title treatment, when TMDB has an English one. */
  logo: string | null
  /** YouTube key for the best available trailer. */
  trailer: string | null
  cast: Person[]
  directors: string[]
  writers: string[]
  companies: string[]
  seasons: Season[]
  episodeCount: number
  /** The newest episode that has aired; TMDB's season counts include announced ones. */
  lastAired: { season: number, episode: number } | null
  /** The series a film belongs to — every Harry Potter, every Toy Story. */
  collection: { id: number, name: string } | null
  budget: number
  revenue: number
}

// TMDB drops appends the endpoint doesn't know (content_ratings on a movie,
// release_dates on a show), so one string covers both types in one request.
// external_ids is how a show gets its IMDb id — only movies carry imdb_id
// inline, and the source protocol is keyed by that id.
const DETAIL_APPEND = 'credits,videos,images,release_dates,content_ratings,external_ids'

interface RawCredit { id: number, name: string, character?: string, job?: string, profile_path?: string | null }
interface RawImage { file_path: string, iso_639_1: string | null }
interface RawVideo { key: string, site: string, type: string, official: boolean }
/**
 * TMDB's "Season 4", which is what it calls one nobody has named, in the words
 * of the language on screen: it only has its own for some of them. A name of
 * its own, and "Series 4", stay what they are.
 */
export function seasonName(name: string, number: number) {
  return name === `Season ${number}` ? $t('Season {number}', { number }) : name
}

interface RawSeason { season_number: number, name: string, episode_count: number, air_date?: string | null, poster_path?: string | null, overview?: string }

interface RawDetail extends TmdbItem {
  tagline?: string
  status?: string
  runtime?: number
  episode_run_time?: number[]
  number_of_episodes?: number
  genres?: Genre[]
  homepage?: string
  imdb_id?: string | null
  budget?: number
  revenue?: number
  seasons?: RawSeason[]
  production_companies?: { name: string }[]
  networks?: { name: string }[]
  last_episode_to_air?: { runtime?: number, season_number?: number, episode_number?: number } | null
  credits?: { cast: RawCredit[], crew: RawCredit[] }
  videos?: { results: RawVideo[] }
  images?: { logos: RawImage[] }
  release_dates?: { results: { iso_3166_1: string, release_dates: { certification: string, type: number, release_date: string }[] }[] }
  content_ratings?: { results: { iso_3166_1: string, rating: string }[] }
  external_ids?: { imdb_id?: string | null }
  belongs_to_collection?: { id: number, name: string } | null
}

// "NR" is passed over: it says nobody rated it, which is what an empty answer
// already says — and a show often carries it beside the rating it does have.
function certificationOf(raw: Pick<RawDetail, 'release_dates' | 'content_ratings'>) {
  const dates = raw.release_dates?.results.find(r => r.iso_3166_1 === 'US')
  if (dates)
    return dates.release_dates.find(d => d.certification && d.certification !== 'NR')?.certification ?? ''
  return raw.content_ratings?.results.find(r => r.iso_3166_1 === 'US' && r.rating && r.rating !== 'NR')?.rating ?? ''
}

const releases = new Map<string, Promise<RawDetail['release_dates']>>()

/** A film's release dates in every country, kept for the session — a failure isn't. */
function releaseDates(id: number | string) {
  const key = String(id)
  let dates = releases.get(key)
  if (!dates) {
    dates = tmdb<RawDetail['release_dates']>(`/movie/${id}/release_dates`)
    dates.catch(() => releases.delete(key))
    releases.set(key, dates)
  }
  return dates
}

const ratings = new Map<string, Promise<string>>()

/**
 * One title's US rating on its own: what a child's profile checks a search
 * result, a filmography or a Play against, where no discover filter could have.
 * Kept for the session — a page of results asks for twenty at once, and again on
 * the way back. A failure isn't kept, and reads as unrated meanwhile.
 */
export function ratingOf(type: MediaType, id: number | string): Promise<string> {
  const key = `${type}:${id}`
  let rating = ratings.get(key)
  if (!rating) {
    rating = (type === 'movie'
      ? releaseDates(id).then(r => certificationOf({ release_dates: r }))
      : tmdb<RawDetail['content_ratings']>(`/tv/${id}/content_ratings`).then(r => certificationOf({ content_ratings: r })))
      .catch(() => {
        ratings.delete(key)
        return ''
      })
    ratings.set(key, rating)
  }
  return rating
}

/** TMDB's release types a copy can be made from: digital, physical, TV. */
const AT_HOME = new Set([4, 5, 6])

/**
 * The films of a list that can be watched at home yet — out digitally, on disc
 * or on TV somewhere, which is when a source can have a copy. One still only in
 * cinemas, or not out at all, is left out; a show passes untouched.
 *
 * A date still ahead needs no request. A recent one costs one, kept for the
 * session. Past six months a film passes on its date alone: TMDB's home-release
 * entries thin out with age (Logan's Run has none), and a film that old is out
 * whether TMDB wrote it down or not. A lookup that fails keeps the film — a
 * dropped request shouldn't hide anything.
 */
export async function outAtHome(items: TmdbItem[], type?: MediaType, now = Date.now(), lookup = releaseDates): Promise<TmdbItem[]> {
  const today = new Date(now).toISOString().slice(0, 10)
  const settled = new Date(now - 180 * 864e5).toISOString().slice(0, 10)
  const keep = await mapLimit(items, 8, async item => {
    if ((item.media_type ?? type) !== 'movie')
      return true
    const date = item.release_date
    if (!date || date > today)
      return false
    if (date < settled)
      return true
    const dates = await lookup(item.id).catch(() => null)
    return !dates || dates.results.some(country =>
      country.release_dates.some(d => AT_HOME.has(d.type) && d.release_date.slice(0, 10) <= today))
  })
  return items.filter((_, i) => keep[i])
}

function trailerOf(raw: RawDetail) {
  const videos = (raw.videos?.results ?? []).filter(v => v.site === 'YouTube')
  const pick = videos.find(v => v.type === 'Trailer' && v.official)
    ?? videos.find(v => v.type === 'Trailer')
    ?? videos.find(v => v.type === 'Teaser')
  return pick?.key ?? null
}

function toPerson(c: RawCredit): Person {
  return { id: c.id, name: c.name, role: c.character ?? c.job ?? '', profile: c.profile_path ?? null }
}

function jobs(crew: RawCredit[], names: string[]) {
  // Same person can hold the job twice (writer + screenplay); de-dupe by name.
  return [...new Set(crew.filter(c => names.includes(c.job ?? '')).map(c => c.name))]
}

/** The title treatment a screen puts in place of its heading: TMDB's English one. */
function logoOf(images?: { logos: RawImage[] }) {
  return images?.logos.find(l => l.iso_639_1 === 'en')?.file_path ?? null
}

function toDetail(raw: RawDetail, type: MediaType): MediaDetail {
  const base = toMedia(raw, type)!
  const crew = raw.credits?.crew ?? []

  return {
    ...base,
    originalTitle: raw.original_title ?? raw.original_name ?? '',
    tagline: raw.tagline ?? '',
    status: raw.status ?? '',
    runtime: raw.runtime ?? raw.episode_run_time?.[0] ?? raw.last_episode_to_air?.runtime ?? 0,
    genres: raw.genres ?? [],
    homepage: raw.homepage ?? '',
    imdbId: raw.imdb_id ?? raw.external_ids?.imdb_id ?? null,
    certification: certificationOf(raw),
    votes: raw.vote_count ?? 0,
    released: raw.release_date ?? raw.first_air_date ?? '',
    logo: logoOf(raw.images),
    trailer: trailerOf(raw),
    cast: (raw.credits?.cast ?? []).slice(0, 20).map(toPerson),
    directors: jobs(crew, ['Director']),
    writers: jobs(crew, ['Writer', 'Screenplay', 'Story']),
    // A show's network is the more useful credit than its production companies.
    companies: (raw.networks ?? raw.production_companies ?? []).map(c => c.name).slice(0, 3),
    // Season 0 is specials/extras — real seasons only.
    seasons: (raw.seasons ?? [])
      .filter(s => s.season_number > 0 && s.episode_count > 0)
      .map(s => ({
        number: s.season_number,
        name: seasonName(s.name, s.season_number),
        episodes: s.episode_count,
        year: (s.air_date ?? '').slice(0, 4),
        poster: s.poster_path ?? null,
        overview: s.overview ?? '',
      })),
    episodeCount: raw.number_of_episodes ?? 0,
    lastAired: raw.last_episode_to_air?.season_number && raw.last_episode_to_air.episode_number
      ? { season: raw.last_episode_to_air.season_number, episode: raw.last_episode_to_air.episode_number }
      : null,
    collection: raw.belongs_to_collection ? { id: raw.belongs_to_collection.id, name: raw.belongs_to_collection.name } : null,
    budget: raw.budget ?? 0,
    revenue: raw.revenue ?? 0,
  }
}

/**
 * A title's page — the one request `useMediaDetail` makes, and so the one an
 * offline download fetches ahead (utils/offline): the same path and the same
 * parameters, or `tmdb`'s offline copy is filed under another name.
 */
export function detailRequest(type: MediaType, id: string | number) {
  return withEnglish<RawDetail>(
    `/${type}/${id}`,
    { append_to_response: DETAIL_APPEND, include_image_language: 'en,null' },
    raw => !raw.overview,
    (raw, english) => ({ ...raw, overview: english.overview }),
  )
}

/** As the page shows it. */
export async function fetchDetail(type: MediaType, id: string | number) {
  return toDetail(await detailRequest(type, id), type)
}

/** Never blocks navigation — the page renders its skeleton while this resolves. */
export function useMediaDetail(type: MaybeRefOrGetter<MediaType>, id: MaybeRefOrGetter<string | number>) {
  return useAsyncData(
    () => `detail-${toValue(type)}-${toValue(id)}`,
    // No id is not a lookup that fails, it is a lookup there is nothing to make:
    // a live channel and a bare magnet both reach the player with no TMDB
    // identity at all, and `/movie/` is a 404 on the way to the same nothing.
    async () => toValue(id) ? await detailRequest(toValue(type), toValue(id)) : null,
    {
      lazy: true,
      watch: [() => toValue(type), () => toValue(id)],
      transform: raw => {
        if (!raw)
          return null
        const detail = toDetail(raw, toValue(type))
        // Play is usually pressed on this page, and a child's profile checks
        // the rating then — it is already here.
        ratings.set(`${detail.type}:${detail.id}`, Promise.resolve(detail.certification))
        return detail
      },
    },
  )
}

/**
 * The rest of a film's series, oldest first — the order anybody watches one in.
 * Through the profile's rating check like every list, because a collection
 * runs from the family film to the one that isn't.
 */
export function useCollection(id: MaybeRefOrGetter<number | null | undefined>) {
  return useAsyncData(
    () => `collection-${toValue(id) ?? ''}`,
    async () => {
      const at = toValue(id)
      if (!at)
        return null
      const raw = await withEnglish<{ name: string, overview?: string, poster_path?: string | null, backdrop_path?: string | null, parts?: TmdbItem[] }>(
        `/collection/${at}`,
        undefined,
        raw => !raw.overview,
        (raw, english) => ({ ...raw, overview: english.overview }),
      )
      const parts = (raw.parts ?? [])
        .flatMap(item => toMedia(item, 'movie') ?? [])
        // A part still unannounced has no date, and goes last.
        .sort((a, b) => (a.year || '9999').localeCompare(b.year || '9999'))
      // A card keeps only the year, and a film due next month is "this year"
      // too: the series page's Play must not land on one that isn't out.
      const today = new Date().toISOString().slice(0, 10)
      return {
        name: raw.name,
        overview: raw.overview ?? '',
        poster: raw.poster_path ?? null,
        backdrop: raw.backdrop_path ?? null,
        parts: await useProfilesStore().allowedOnly(parts),
        released: (raw.parts ?? []).filter(p => p.release_date && p.release_date <= today).map(p => p.id),
      }
    },
    { lazy: true, watch: [() => toValue(id)] },
  )
}

/**
 * Just the logo, for a screen that shows a title without opening it — the same
 * pick as the detail's `logo`, from the images endpoint rather than every append.
 */
export async function titleLogo(media: Pick<Media, 'type' | 'id'>) {
  return logoUrl(logoOf(await tmdb<{ logos: RawImage[] }>(`/${media.type}/${media.id}/images`, { include_image_language: 'en,null' })))
}

interface RawEpisode {
  episode_number: number
  season_number?: number
  name?: string
  overview?: string
  air_date?: string | null
  runtime?: number | null
  still_path?: string | null
  vote_average?: number
  vote_count?: number
  guest_stars?: RawCredit[]
  crew?: RawCredit[]
}

function toEpisode(e: RawEpisode): Episode {
  return {
    number: e.episode_number,
    name: e.name === `Episode ${e.episode_number}` ? $t('Episode {number}', { number: e.episode_number }) : e.name ?? '',
    overview: e.overview ?? '',
    air: e.air_date ?? '',
    runtime: e.runtime ?? 0,
    still: e.still_path ?? null,
    rating: e.vote_average ?? 0,
  }
}

// The season endpoint returns the episodes themselves instead of a count.
interface RawSeasonDetail extends Omit<RawSeason, 'episode_count'> {
  episodes?: RawEpisode[]
}

/**
 * Whether an episode's name is only TMDB's stand-in for one it has no
 * translation of: its number and at most a word for "episode" — "Episode 4",
 * "4. epizoda", "第4話".
 */
export function numbered(e: Pick<RawEpisode, 'name' | 'episode_number'>) {
  const name = e.name ?? ''
  if (!name)
    return true
  const words = name.replace(String(e.episode_number), ' ').match(/[\p{L}\p{M}]+|\d+/gu) ?? []
  return name.includes(String(e.episode_number)) && (words.length <= 1 || words.join('').length <= 2)
}

/** One episode with what its own language is missing, from the English one. */
export function fillEpisode<T extends RawEpisode>(e: T, english?: RawEpisode): T {
  if (!english)
    return e
  return { ...e, overview: e.overview || english.overview, name: numbered(e) && !numbered(english) ? english.name : e.name }
}

/** A season's page, and what an offline download fetches ahead — the same request, as `detailRequest` is. */
export function seasonRequest(id: string | number, season: string | number) {
  return withEnglish<RawSeasonDetail>(
    `/tv/${id}/season/${season}`,
    undefined,
    raw => !!raw.episodes?.some(e => !e.overview),
    (raw, english) => {
      const by = new Map(english.episodes?.map(e => [e.episode_number, e]))
      return { ...raw, overview: raw.overview || english.overview, episodes: raw.episodes?.map(e => fillEpisode(e, by.get(e.episode_number))) }
    },
  )
}

/** One episode's page, likewise. */
export function episodeRequest(id: string | number, season: string | number, episode: string | number) {
  return withEnglish<RawEpisode>(`/tv/${id}/season/${season}/episode/${episode}`, undefined, raw => !raw.overview, fillEpisode)
}

export function useSeason(id: MaybeRefOrGetter<string | number>, season: MaybeRefOrGetter<number>) {
  return useAsyncData(
    () => `season-${toValue(id)}-${toValue(season)}`,
    () => seasonRequest(toValue(id), toValue(season)),
    {
      lazy: true,
      watch: [() => toValue(id), () => toValue(season)],
      transform: (raw): SeasonDetail => ({
        number: raw.season_number,
        name: seasonName(raw.name, raw.season_number),
        overview: raw.overview ?? '',
        air: raw.air_date ?? '',
        poster: raw.poster_path ?? null,
        episodes: (raw.episodes ?? []).map(toEpisode),
      }),
    },
  )
}

/** One cell of a show's ratings grid. `votes` 0 means TMDB has no rating yet. */
export interface EpisodeRating {
  number: number
  name: string
  rating: number
  votes: number
  air: string
}

export interface SeasonRatings {
  number: number
  episodes: EpisodeRating[]
}

/**
 * Where a rating sits between the show's worst episode and its best, 0 to 1 —
 * what the grid shades by. Relative to the show, because TMDB's episode ratings
 * huddle between 7 and 9 and on an absolute scale every show is one colour; at
 * least two points wide, or a show that never dips below 8.5 would paint its
 * 8.6s as the disasters. Unrated episodes (no votes) take no part in either end.
 */
export function ratingScale(episodes: Pick<EpisodeRating, 'rating' | 'votes'>[]) {
  const ratings = episodes.filter(e => e.votes > 0).map(e => e.rating)
  if (!ratings.length)
    return { lo: 0, hi: 0, at: () => 0 }
  const hi = Math.max(...ratings)
  const lo = Math.min(Math.min(...ratings), hi - 2)
  return { lo, hi, at: (rating: number) => Math.max(0, (rating - lo) / (hi - lo)) }
}

// TMDB takes at most 20 appends per request, and each season is one.
const MAX_APPENDS = 20

/**
 * Every episode's rating, for the grid on a show's page. The season list on the
 * show carries counts only, so this is the seasons themselves — as appends on
 * the show, which is one request per twenty seasons instead of one per season.
 */
export function useEpisodeRatings(id: MaybeRefOrGetter<string | number>, seasons: MaybeRefOrGetter<number[]>) {
  return useAsyncData(
    () => `ratings-${toValue(id)}`,
    async (): Promise<SeasonRatings[]> => {
      const numbers = toValue(seasons)
      const chunks: number[][] = []
      for (let i = 0; i < numbers.length; i += MAX_APPENDS)
        chunks.push(numbers.slice(i, i + MAX_APPENDS))
      const pages = await Promise.all(chunks.map(chunk =>
        tmdb<Record<string, RawSeasonDetail | undefined>>(`/tv/${toValue(id)}`, {
          append_to_response: chunk.map(n => `season/${n}`).join(','),
        })))
      const raw = Object.assign({}, ...pages) as Record<string, RawSeasonDetail | undefined>
      return numbers.map(number => ({
        number,
        episodes: (raw[`season/${number}`]?.episodes ?? []).map(e => ({
          number: e.episode_number,
          name: e.name ?? '',
          rating: e.vote_average ?? 0,
          votes: e.vote_count ?? 0,
          air: e.air_date ?? '',
        })),
      }))
    },
    // Asked for by the grid when it scrolls into reach, not by the page.
    { lazy: true, immediate: false, watch: [() => toValue(id)] },
  )
}

export function useEpisode(
  id: MaybeRefOrGetter<string | number>,
  season: MaybeRefOrGetter<string | number>,
  episode: MaybeRefOrGetter<string | number>,
) {
  return useAsyncData(
    () => `episode-${toValue(id)}-${toValue(season)}-${toValue(episode)}`,
    // guest_stars and crew come back on this endpoint without an append.
    () => episodeRequest(toValue(id), toValue(season), toValue(episode)),
    {
      lazy: true,
      watch: [() => toValue(id), () => toValue(season), () => toValue(episode)],
      transform: (raw): EpisodeDetail => ({
        ...toEpisode(raw),
        season: raw.season_number ?? Number(toValue(season)),
        votes: raw.vote_count ?? 0,
        guests: (raw.guest_stars ?? []).slice(0, 20).map(toPerson),
        directors: jobs(raw.crew ?? [], ['Director']),
        writers: jobs(raw.crew ?? [], ['Writer', 'Teleplay', 'Screenplay', 'Story']),
      }),
    },
  )
}

// --- People ------------------------------------------------------------------

export interface PersonDetail {
  id: number
  name: string
  biography: string
  birthday: string
  deathday: string
  birthplace: string
  profile: string | null
  /** Every title they are credited on, cast and crew alike, best known first. */
  credits: Media[]
}

interface RawPerson {
  id: number
  name?: string
  biography?: string
  birthday?: string | null
  deathday?: string | null
  place_of_birth?: string | null
  profile_path?: string | null
  combined_credits?: { cast?: TmdbItem[], crew?: TmdbItem[] }
  translations?: { translations: { iso_639_1: string, data?: { biography?: string } }[] }
}

export function toPersonDetail(raw: RawPerson): PersonDetail {
  // How many people have rated the title, which is the closest thing TMDB gives
  // to "what is this person known for": a filmography in date order buries the
  // one film anyone came here for under twenty years of bit parts.
  //
  // Not `popularity`, which is trending traffic and belongs to the *title* — a
  // long-running chat show is permanently more popular than any film, so
  // sorting on it put four talk shows and Jeopardy! above every Avengers
  // picture on Scarlett Johansson's page. A four-episode "Self - Guest" credit
  // has a few hundred ratings; the films have tens of thousands.
  const all = [...raw.combined_credits?.cast ?? [], ...raw.combined_credits?.crew ?? []]
    .sort((a, b) => (b.vote_count ?? 0) - (a.vote_count ?? 0))

  const credits: Media[] = []
  const seen = new Set<string>()
  for (const item of all) {
    const media = toMedia(item)
    // Credited twice on one title (acted in it and produced it) is one card.
    if (!media || seen.has(`${media.type}-${media.id}`))
      continue
    seen.add(`${media.type}-${media.id}`)
    credits.push(media)
  }

  return {
    id: raw.id,
    name: raw.name ?? '',
    // Empty in a language TMDB has no translation in, like every description
    // (`withEnglish`): 33 of the app's languages showed a blank page. A person's
    // translations are few, so the English one rides along on the same request
    // — see `translations` in the append below.
    biography: raw.biography
      || raw.translations?.translations.find(t => t.iso_639_1 === 'en')?.data?.biography
      || '',
    birthday: raw.birthday ?? '',
    deathday: raw.deathday ?? '',
    birthplace: raw.place_of_birth ?? '',
    profile: raw.profile_path ?? null,
    credits,
  }
}

/** Never blocks navigation — the page renders its skeleton while this resolves. */
export function usePerson(id: MaybeRefOrGetter<string | number>) {
  return useAsyncData(
    () => `person-${toValue(id)}`,
    () => tmdb<RawPerson>(`/person/${toValue(id)}`, { append_to_response: 'combined_credits,translations' }),
    { lazy: true, watch: [() => toValue(id)], transform: toPersonDetail },
  )
}
