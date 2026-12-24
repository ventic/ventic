import type { Progress } from '~/utils/library'
import type { Media } from '~/utils/tmdb'

/** The two lists this app keeps, both stored the same way. */
type ListName = 'favourites' | 'watchlist'

/**
 * Everything the app remembers about what you have watched: progress, watched
 * marks, history, favourites and the watchlist. Local, and with no account
 * behind it: `utils/backup.ts` is how a library moves between machines by hand,
 * and `utils/sync.ts` is how it does so on its own.
 *
 * Five flat records in localStorage rather than a database. A card
 * snapshot is ~300 bytes, so the 5MB budget holds roughly ten thousand of them;
 * add pruning the day someone actually fills it.
 *
 * All of it is the current profile's: every key goes through `scoped()` (see
 * utils/profiles), so each person's library is its own set of the same maps.
 */
export const useLibraryStore = defineStore('library', () => {
  /**
   * Written from the plain object behind the ref: walked through Vue's proxies,
   * a history of four thousand films takes four times as long to write down, and
   * it is written again and again while a film plays.
   */
  const plain = { serializer: { read: (text: string) => JSON.parse(text), write: (map: unknown) => JSON.stringify(toRaw(map)) } }

  /**
   * Poster and title for every id below, so History, Favourites and Watchlist
   * render without asking TMDB for a hundred titles one at a time. Keyed by
   * titleKey.
   */
  const media = useLocalStorage<Record<string, Media>>(scoped('ventic.media'), {}, plain)
  /** Keyed by progressKey — one entry per movie and per episode. */
  const progress = useLocalStorage<Record<string, Progress>>(scoped('ventic.progress'), {}, plain)

  /**
   * Two lists, both titleKey -> when it was added, newest first when sorted.
   * Kept apart on purpose: a favourite is something you loved, the watchlist is
   * something you mean to get to.
   */
  const favourites = useLocalStorage<Record<string, number>>(scoped('ventic.favourites'), {}, plain)
  const watchlist = useLocalStorage<Record<string, number>>(scoped('ventic.watchlist'), {}, plain)

  /**
   * Live TV channels you starred, by `channelKey` -> when. Its own map rather
   * than an entry in `favourites`: everything above is keyed by `titleKey` and
   * rendered from the `media` snapshot beside it, and a channel has neither —
   * no TMDB id, no poster, no page. All it needs is to sort to the top of the
   * Live TV grid.
   */
  const favouriteChannels = useLocalStorage<Record<string, number>>(scoped('ventic.liveFavourites'), {})

  /**
   * Titles taken off Continue watching, titleKey -> when (see `continuing`).
   * Never tombstoned: an entry older than the title's last play is inert.
   */
  const hidden = useLocalStorage<Record<string, number>>(scoped('ventic.hidden'), {})

  /**
   * What this device has deleted, `<map>:<entry>` -> when. Only sync reads it
   * (see utils/sync.ts): a merge is two libraries put together entry by entry,
   * and an entry that is simply *absent* from one of them is indistinguishable
   * from one the other device added — so without this, unfavouriting a film on
   * the laptop means the television hands it straight back, and keeps handing it
   * back for ever. Pruned on write; a deletion older than that has reached every
   * screen that was ever going to hear about it.
   */
  const deleted = useLocalStorage<Record<string, number>>(scoped('ventic.deleted'), {})

  /** `forget('favourites:movie:603')` — the map name is the localStorage key's suffix. */
  function forget(...keys: string[]) {
    const now = Date.now()
    deleted.value = { ...pruneDeleted(deleted.value), ...Object.fromEntries(keys.map(key => [key, now])) }
  }

  // Rewritten only when something visible changed: `record` calls this every few
  // seconds, and a fresh object every time would rewrite the whole
  // map to localStorage on each tick.
  function remember(m: Media | Pick<Media, 'id' | 'type'>) {
    // An episode row marked by hand may know the show's id and nothing else;
    // keep whatever snapshot is already stored rather than blanking it.
    //
    // A placeholder card is the same case wearing a title: favouriting one would
    // store the stand-in as though it were a real detail, and the next sync would
    // then skip the fetch that fills it in — for good.
    if (!('title' in m) || m.title === UNKNOWN_TITLE)
      return
    const key = titleKey(m.type, m.id)
    const known = media.value[key]
    // The language clause backfills snapshots stored before it was kept — it is
    // what tells an anime apart from any other cartoon (see `kindOf`). The
    // seasons one keeps the episode counts "Continue watching" rolls over on
    // and a card's bar measures, which only a detail response ever carries —
    // and keeps them *current*: a show still airing gains an episode a week,
    // and counts frozen at the first visit read every one of them watched as
    // the whole show done.
    if (known?.title !== m.title || known?.poster !== m.poster
      || (!known?.lang && m.lang) || (m.seasons?.length && !sameSeasons(known?.seasons, m.seasons))) {
      media.value[key] = slim(m)
    }
  }

  /**
   * Newer episode counts for a show already in the library, from a fetch that
   * wasn't a page visit — the calendar asks TMDB about every followed show
   * anyway, and its answer carries the season list. Without this a show was
   * only ever recounted by opening it, so the shows watched every week (from
   * Continue watching, never from their page) were exactly the ones whose
   * cards went blank.
   */
  function updateSeasons(showId: number | string, seasons: { number: number, episodes: number }[]) {
    const key = titleKey('tv', showId)
    const known = media.value[key]
    if (known && seasons.length && !sameSeasons(known.seasons, seasons))
      media.value[key] = { ...known, seasons }
  }

  // --- Reads -----------------------------------------------------------------

  /**
   * Every show's episodes, newest first, worked out once per change to
   * `progress` instead of once for every card that asks — see `showIndex`.
   */
  const shows = computed(() => showIndex(progress.value))

  function episodesOf(showId: number | string) {
    return shows.value.get(String(showId)) ?? []
  }

  function episodeProgress(showId: number | string, season: number, episode: number) {
    return progress.value[progressKey('tv', showId, season, episode)]
  }

  /** Watched episodes of one season — the bar and the tick on a season card. */
  function seasonWatched(showId: number | string, season: number) {
    return watchedInSeason(progress.value, showId, season)
  }

  /** The episode a show should pick up from, before the next-episode rollover. */
  function lastEpisode(showId: number | string) {
    const entry = episodesOf(showId)[0]
    if (!entry)
      return null
    const { season, episode } = parseKey(entry[0])
    return { season, episode, watched: entry[1].watched }
  }

  /**
   * What a card draws its bar from: a movie's own progress, or the episode of a
   * show that was played most recently.
   */
  function cardProgress(m: Pick<Media, 'id' | 'type'>): Progress | undefined {
    if (m.type === 'movie')
      return progress.value[titleKey('movie', m.id)]
    // A show marked watched by hand has no episode entry to point at.
    return episodesOf(m.id)[0]?.[1] ?? progress.value[titleKey('tv', m.id)]
  }

  /**
   * The strip across the bottom of a card — `watchBar` holds the rules. The
   * stored snapshot is preferred over whatever the caller is rendering, because
   * a card off a browse page carries no season list and the episode counts are
   * the whole point of it for a show.
   */
  function cardBar(m: Pick<Media, 'id' | 'type'>) {
    return watchBar(progress.value, media.value[titleKey(m.type, m.id)] ?? (m as Media), m.type === 'tv' ? episodesOf(m.id) : undefined)
  }

  /**
   * The tick on a card. A movie earns it by being played out; a show only ever
   * by hand — the app can't know every episode has been seen without fetching
   * every season, and finishing one episode certainly doesn't mean it. Both
   * read the same key, because a movie's progress *is* its title entry.
   */
  function isWatched(m: Pick<Media, 'id' | 'type'>) {
    return progress.value[titleKey(m.type, m.id)]?.watched ?? false
  }

  function isFavourite(m: Pick<Media, 'id' | 'type'>) {
    return titleKey(m.type, m.id) in favourites.value
  }

  function inWatchlist(m: Pick<Media, 'id' | 'type'>) {
    return titleKey(m.type, m.id) in watchlist.value
  }

  /** Where the player should seek to, or 0 to start from the top. */
  function resumeAt(m: Pick<Media, 'id' | 'type'>, season = 0, episode = 0) {
    const p = progress.value[progressKey(m.type, m.id, season, episode)]
    return p && resumable(p.position, p.duration) ? Math.floor(p.position) : 0
  }

  /** Straight back into playback, at the episode the show is up to. */
  function resumeLink(m: Pick<Media, 'id' | 'type'>) {
    if (m.type === 'movie')
      return watchLink('movie', m.id)
    const last = lastEpisode(m.id)
    return last
      ? watchLink('tv', m.id, last.season, last.episode)
      : mediaLink(m as Media)
  }

  // A title with no card snapshot gets a placeholder rather than being left out:
  // these three are the whole of what History, Continue watching, Favourites and
  // the Watchlist render, so dropping an entry here is watch state that exists and
  // is invisible — which is what a sync looks like when it appears to do nothing.
  const resumeRow = computed(() =>
    continuing(progress.value, media.value, hidden.value).map(e => ({ ...e, media: media.value[e.title] ?? placeholder(e.title) })))

  function isResuming(m: Pick<Media, 'id' | 'type'>) {
    const key = titleKey(m.type, m.id)
    return resumeRow.value.some(e => e.title === key)
  }

  /** Off Continue watching until it is played again. */
  function hideResume(m: Pick<Media, 'id' | 'type'>) {
    hidden.value[titleKey(m.type, m.id)] = Date.now()
  }

  const history = computed(() =>
    playedTitles(progress.value).map(key => media.value[key] ?? placeholder(key)))

  function listItems(list: Record<string, number>) {
    return Object.entries(list)
      .sort((a, b) => b[1] - a[1])
      .map(([key]) => media.value[key] ?? placeholder(key))
  }

  const favouriteList = computed(() => listItems(favourites.value))
  const watchlistItems = computed(() => listItems(watchlist.value))

  // --- Writes ----------------------------------------------------------------

  /**
   * Called by the player every couple of seconds, and again whenever playback
   * pauses or stops — and by another device playing a film cast from this one,
   * which knows the id and nothing else (see plugins/cast.client.ts). Crossing
   * the 90% mark latches `watched` on, so quitting during the credits still
   * counts — and a rewatch that starts from zero clears it again.
   */
  function record(m: Media | Pick<Media, 'id' | 'type'>, season: number, episode: number, position: number, duration: number) {
    remember(m)
    const key = progressKey(m.type, m.id, season, episode)
    const already = progress.value[key]?.watched === true
    progress.value[key] = {
      position,
      duration,
      at: Date.now(),
      // Sticky, so scrubbing back out of the credits doesn't un-watch it — but
      // starting the file again from the top does, because that's a rewatch.
      watched: finished(position, duration) || (already && (!duration || position > duration * 0.05)),
    }
  }

  /** mpv reached the end of the file — the clearest "watched" signal there is. */
  function finish(m: Media, season = 0, episode = 0) {
    remember(m)
    const key = progressKey(m.type, m.id, season, episode)
    const previous = progress.value[key]
    const duration = previous?.duration ?? 0
    progress.value[key] = {
      position: duration || previous?.position || 0,
      duration,
      at: Date.now(),
      watched: true,
    }
  }

  function setWatched(m: Media | Pick<Media, 'id' | 'type'>, watched: boolean, season = 0, episode = 0) {
    remember(m)
    const key = progressKey(m.type, m.id, season, episode)
    const previous = progress.value[key]
    if (watched) {
      // Marking it by hand means the bar is full.
      progress.value[key] = {
        position: previous?.duration ?? 0,
        duration: previous?.duration ?? 0,
        at: Date.now(),
        watched: true,
      }
    }
    else {
      // Unmarking means it never happened: History is every title with a row in
      // this map, so a zeroed row left behind keeps the title listed — and its
      // fresh `at` would sort it to the top on the way out.
      delete progress.value[key]
      forget(`progress:${key}`)
    }
  }

  /**
   * A whole season at once, from the season card. The episode count comes from
   * TMDB's season list, so nothing has to fetch the season to mark it — and the
   * one-per-episode keys are the same ones an episode row writes.
   */
  function markSeason(m: Media | Pick<Media, 'id' | 'type'>, season: number, episodes: number, watched: boolean) {
    for (let n = 1; n <= episodes; n++)
      setWatched(m, watched, season, n)
  }

  function toggleWatched(m: Media | Pick<Media, 'id' | 'type'>, season = 0, episode = 0) {
    const key = progressKey(m.type, m.id, season, episode)
    setWatched(m, !progress.value[key]?.watched, season, episode)
  }

  /**
   * Titles from a list kept somewhere else (utils/import.ts), at the dates they
   * have there. Only ever adds: what this library already says about a title was
   * done here, later, and is right. One write a map, not one a title — each is
   * the whole map stringified, and a list can be thousands long.
   *
   * Returns how many were new.
   */
  function bring(to: 'watched' | ListName, titles: { media: Media, at: number }[]) {
    const map = to === 'watched' ? progress : to === 'favourites' ? favourites : watchlist
    const name = to === 'watched' ? 'progress' : to
    const added: Record<string, number> = {}
    for (const { media: m, at } of titles) {
      const key = titleKey(m.type, m.id)
      if (key in map.value || key in added || (to === 'watched' && m.type === 'tv' && episodesOf(m.id).length))
        continue
      // A title taken off here once, by a list that had it before that: this is
      // the newer word, and the next sync has to read it as that.
      added[key] = (deleted.value[`${name}:${key}`] ?? 0) >= at ? Date.now() : at
      remember(m)
    }
    if (to === 'watched')
      progress.value = { ...progress.value, ...Object.fromEntries(Object.entries(added).map(([key, at]) => [key, { position: 0, duration: 0, at, watched: true }])) }
    else
      map.value = { ...map.value, ...added } as Record<string, number>
    return Object.keys(added).length
  }

  /** Both list buttons: nothing is capped, so this only ever flips membership. */
  function toggle(list: ListName, m: Media) {
    const store = list === 'favourites' ? favourites : watchlist
    const key = titleKey(m.type, m.id)
    if (key in store.value) {
      delete store.value[key]
      forget(`${list}:${key}`)
    }
    else {
      store.value[key] = Date.now()
    }
    remember(m)
  }

  function isChannelFavourite(name: string) {
    return channelKey(name) in favouriteChannels.value
  }

  function toggleChannelFavourite(name: string) {
    const key = channelKey(name)
    if (key in favouriteChannels.value) {
      delete favouriteChannels.value[key]
      forget(`liveFavourites:${key}`)
    }
    else {
      favouriteChannels.value[key] = Date.now()
    }
  }

  const toggleFavourite = (m: Media) => toggle('favourites', m)
  const toggleWatchlist = (m: Media) => toggle('watchlist', m)

  /** Settings → Storage: forget the lot. */
  function clear() {
    // Tombstoned rather than merely dropped: with sync on, an emptied library
    // that another screen still holds is a library that comes straight back.
    const gone = ([['progress', progress], ['favourites', favourites], ['watchlist', watchlist], ['liveFavourites', favouriteChannels]] as const)
      .flatMap(([name, map]) => Object.keys(map.value).map(key => `${name}:${key}`))

    media.value = {}
    progress.value = {}
    favourites.value = {}
    watchlist.value = {}
    favouriteChannels.value = {}
    hidden.value = {}
    forget(...gone)
  }

  return {
    media,
    progress,
    favourites,
    watchlist,
    favouriteChannels,
    deleted,
    remember,
    updateSeasons,
    resumeRow,
    isResuming,
    hideResume,
    history,
    favouriteList,
    watchlistItems,
    episodeProgress,
    seasonWatched,
    lastEpisode,
    cardProgress,
    cardBar,
    isWatched,
    isFavourite,
    inWatchlist,
    resumeAt,
    resumeLink,
    record,
    finish,
    setWatched,
    markSeason,
    toggleWatched,
    toggleFavourite,
    toggleWatchlist,
    bring,
    isChannelFavourite,
    toggleChannelFavourite,
    clear,
  }
})
