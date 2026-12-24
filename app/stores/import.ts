import type { ImportFile, ImportRow, ImportTo } from '~/utils/import'
import type { Media } from '~/utils/tmdb'

/** The lists a title can be put on, in the order the file's own are shown. */
export const IMPORT_LISTS: { value: ImportTo, title: () => string }[] = [
  { value: 'watched', title: () => $t('Watched') },
  { value: 'watchlist', title: () => $t('Watchlist') },
  { value: 'favourites', title: () => $t('Favourites') },
]

/**
 * Bringing in lists from another place (utils/import.ts). A store and not the
 * settings page's own state, because a thousand films are a minute of asking
 * TMDB and nobody sits on a settings page for a minute.
 */
export const useImportStore = defineStore('import', () => {
  const library = useLibraryStore()

  /** The file read and waiting for a yes, with the list it goes on where that was a guess. */
  const file = shallowRef<ImportFile | null>(null)
  const to = ref<ImportTo>('watched')
  const error = ref('')
  const done = ref(0)
  const total = ref(0)
  /** What the last run came to. `missing` are the user's to add by hand. */
  const result = shallowRef<{ added: number, already: number, missing: ImportRow[] } | null>(null)

  let running: AbortController | null = null
  const busy = ref(false)

  async function read(name: string, bytes: Uint8Array) {
    error.value = ''
    result.value = null
    const read = await readImport(name, bytes).catch(() => null)
    file.value = read && Object.keys(read.lists).length ? read : null
    if (!file.value)
      error.value = $t('Ventic can\'t find any films or shows in that file. It reads the CSV files IMDb gives you, and the zip Letterboxd does.')
    else if (file.value.guess)
      to.value = file.value.guess
  }

  async function start() {
    if (!file.value || busy.value)
      return
    const lists = file.value.guess ? { [to.value]: file.value.lists[file.value.guess]! } : file.value.lists
    const rows = Object.entries(lists).flatMap(([list, rows]) => rows.map(row => ({ ...row, to: list as ImportTo })))
    const found: Record<ImportTo, { media: Media, at: number }[]> = { watched: [], watchlist: [], favourites: [] }
    const missing = new Map<string, ImportRow>()

    busy.value = true
    error.value = ''
    done.value = 0
    total.value = rows.length
    running = new AbortController()
    try {
      await findTitles(rows, (row, media) => {
        done.value++
        if (media)
          found[row.to].push({ media, at: (row.to === 'watched' ? row.seen || row.added : row.added || row.seen) || Date.now() })
        else
          missing.set(`${row.title || row.imdb}|${row.year}`, row)
      }, running.signal)
    }
    catch {
      error.value = $t('TMDB stopped answering, so only part of this was added. Choose the file again later and the rest will be.')
    }

    // Also after a stop or a failure: what was found is right, and the next go
    // over the same file passes over it.
    const all = Object.values(found).flat()
    if (!roomFor(all, localStorage)) {
      error.value = $t('There isn\'t room on this device to keep a list this long, so nothing was added.')
    }
    else {
      const added = IMPORT_LISTS.reduce((n, list) => n + library.bring(list.value, found[list.value]), 0)
      result.value = { added, already: all.length - added, missing: [...missing.values()] }
    }
    file.value = null
    busy.value = false
  }

  function stop() {
    running?.abort()
  }

  function cancel() {
    file.value = null
  }

  return { file, to, error, done, total, result, busy, read, start, stop, cancel }
})
