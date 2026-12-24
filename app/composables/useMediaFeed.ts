import type { Media, MediaType, TmdbPage } from '~/utils/tmdb'

export interface FeedRequest {
  path: string
  params?: Record<string, unknown>
  /** Fallback media type for endpoints that don't return media_type. */
  type?: MediaType
  /**
   * Genre id kept client-side. Only /trending needs it — that endpoint ignores
   * `with_genres`, so the genre can't be a query param; each page is fetched
   * whole and non-matching items dropped here. The list's own infinite scroll
   * notices the short grid and keeps pulling pages until it fills or runs out.
   * Not a query param, so it never reaches TMDB.
   */
  keepGenre?: number
  /**
   * Which of the app's own buckets to keep (see `kindOf`), client-side for the
   * same reason as `keepGenre`: TMDB's search takes a query and nothing else,
   * so "anime" there is every result that turns out to be one.
   */
  keepKind?: 'anime'
  /** Only films that can be watched at home yet — see `outAtHome`. */
  keepReleased?: boolean
}

/**
 * Paged TMDB list that grows as you scroll. Changing anything in `request`
 * (genre, category, query…) drops the old results and starts over; a null
 * request means "nothing to ask for yet", e.g. an empty search box.
 */
export function useMediaFeed(request: MaybeRefOrGetter<FeedRequest | null>) {
  const profiles = useProfilesStore()
  const items = ref<Media[]>([])
  const pending = ref(false)
  const error = ref<string>()
  const page = ref(0)
  const totalPages = ref(1)
  const done = computed(() => page.value >= totalPages.value)

  // Bumped on reset so a response from the previous filter can't append to the
  // new list, and the titles already rendered — TMDB repeats items across pages.
  // Keyed by type as well as id: movies and shows are two separate id spaces,
  // and a mixed feed (search) would otherwise drop whichever of a pair came second.
  let generation = 0
  const seen = new Set<string>()

  /**
   * Pages in a row that a client-side filter left nothing of. The grid asks for
   * another page only when its scroll position moves, and a page that added
   * nothing moves nothing — so a search for anime whose first page of TMDB's
   * results held none sat on "no results" with pages still unread. The feed asks
   * on its own instead, up to this many times before it waits to be scrolled.
   */
  let misses = 0
  const MAX_MISSES = 8

  async function loadMore() {
    if (pending.value || done.value)
      return

    const request_ = toValue(request)
    if (!request_)
      return

    const mine = generation
    pending.value = true
    error.value = undefined

    try {
      const data = await tmdb<TmdbPage>(request_.path, { ...request_.params, page: page.value + 1 })
      if (mine !== generation)
        return

      page.value = data.page
      // TMDB rejects page > 500 whatever total_pages claims.
      totalPages.value = Math.min(data.total_pages, 500)

      const results = request_.keepReleased ? await outAtHome(data.results, request_.type) : data.results
      if (mine !== generation)
        return

      let fresh: Media[] = []
      for (const result of results) {
        const media = toMedia(result, request_.type)
        if (!media || seen.has(titleKey(media.type, media.id)))
          continue
        seen.add(titleKey(media.type, media.id))
        if (request_.keepGenre != null && !media.genreIds.includes(request_.keepGenre))
          continue
        if (request_.keepKind && kindOf(media) !== request_.keepKind)
          continue
        fresh.push(media)
      }

      // A child's profile sees only what it may play. A discover request that
      // carries the rating ceiling already asked TMDB for exactly that (see
      // `discoverParams`); anything else is checked a title at a time.
      if (!request_.params?.['certification.lte'])
        fresh = await profiles.allowedOnly(fresh)
      if (mine !== generation)
        return
      items.value.push(...fresh)
      const filtered = request_.keepGenre != null || !!request_.keepKind || !!request_.keepReleased
      misses = fresh.length || !filtered ? 0 : misses + 1
    }
    catch (e) {
      misses = 0
      if (mine === generation) {
        // Not the error's own words, which are the request: its address, its
        // parameters and "<no response>".
        const status = (e as { response?: { status?: number } }).response?.status
        error.value = `${$t('Couldn\'t load this list from TMDB.')}${status ? ` (HTTP ${status})` : ''}`
        console.error(e)
      }
    }
    finally {
      if (mine === generation)
        pending.value = false
    }
    if (mine === generation && misses && misses < MAX_MISSES)
      await loadMore()
  }

  function reset() {
    generation++
    misses = 0
    seen.clear()
    items.value = []
    page.value = 0
    totalPages.value = 1
    pending.value = false
    error.value = undefined
  }

  watch(() => JSON.stringify(toValue(request)), () => {
    reset()
    loadMore()
  }, { immediate: true })

  // A list that failed for want of a network is asked for again when there is
  // one — or Movies came back from being offline as an error and a button.
  watch(online, up => up && error.value && loadMore())

  return { items, pending, error, done, loadMore, reset }
}
