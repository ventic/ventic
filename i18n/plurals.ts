/**
 * Which of a message's forms a number takes, by language.
 *
 * A counted phrase is one key with a pipe in it - `{count} episode | {count}
 * episodes` - and a catalog writes as many forms as its language has, in the
 * order the function here numbers them. A language that isn't in the table has
 * English's two: one of something, and any other number. Many need only one
 * (Japanese, Turkish and Hungarian leave the noun alone after a number), and
 * those write the phrase with no pipe at all, which no rule is ever asked about.
 *
 * Written out rather than asked of `Intl.PluralRules`, for the reason
 * `SPARE_NAMES` exists in app/utils/subtitles.ts: a television's WebView ships
 * a trimmed ICU, and a language it lacks answers as English without a word.
 * `bun run check:i18n` holds this table against a full one.
 */
type Rule = (n: number) => number

const between = (n: number, a: number, b: number) => n >= a && n <= b

/** 1, 21, 31… / 2-4, 22-24… / the rest. */
const slavic: Rule = n => n % 10 === 1 && n % 100 !== 11 ? 0 : between(n % 10, 2, 4) && !between(n % 100, 12, 14) ? 1 : 2
/** 1 / 2-4 / the rest. */
const czech: Rule = n => n === 1 ? 0 : between(n, 2, 4) ? 1 : 2
/** Nought is singular too: "0 épisode". */
const nought: Rule = n => n < 2 ? 0 : 1

/** [how many forms, which one]. */
export const PLURALS: Record<string, [number, Rule]> = {
  // 1 / 2 / 3-10 / 11-99, and nought with them / the hundreds.
  ar: [5, n => n === 1 ? 0 : n === 2 ? 1 : between(n % 100, 3, 10) ? 2 : n === 0 || between(n % 100, 11, 99) ? 3 : 4],
  be: [3, slavic],
  cs: [3, czech],
  fr: [2, nought],
  hi: [2, nought],
  hr: [3, slavic],
  kn: [2, nought],
  lt: [3, n => between(n % 100, 11, 19) || n % 10 === 0 ? 2 : n % 10 === 1 ? 0 : 1],
  // 1, 21… / 2-9, 22-29… / the round tens and the teens.
  lv: [3, n => between(n % 100, 11, 19) || n % 10 === 0 ? 2 : n % 10 === 1 ? 0 : 1],
  pa: [2, nought],
  pl: [3, n => n === 1 ? 0 : between(n % 10, 2, 4) && !between(n % 100, 12, 14) ? 1 : 2],
  pt: [2, nought],
  // From twenty on the noun takes a "de": 19 episoade, 20 de episoade.
  ro: [3, n => n === 1 ? 0 : n === 0 || between(n % 100, 1, 19) ? 1 : 2],
  ru: [3, slavic],
  sk: [3, czech],
  // 1, 101 / 2, 102 / 3 and 4, 103 and 104 / the rest.
  sl: [4, n => n % 100 === 1 ? 0 : n % 100 === 2 ? 1 : between(n % 100, 3, 4) ? 2 : 3],
  sr: [3, slavic],
  uk: [3, slavic],
  zu: [2, nought],
}

/**
 * The table as vue-i18n takes it. A message with another number of forms than
 * its language has is English still waiting for a translation: it is read as
 * English rather than past its end, which would put nothing on screen at all.
 */
export const pluralRules = Object.fromEntries(Object.entries(PLURALS).map(([code, [forms, rule]]) =>
  [code, (n: number, length: number) => length === forms ? rule(Math.abs(n)) : Math.abs(n) === 1 ? 0 : length - 1]))
