/**
 * What went wrong with a server the user added, in a sentence.
 *
 * A request that gets no answer comes back in the runtime's own words — "Failed
 * to fetch", "Load failed", a JSON parser's complaint about a `<` — and from
 * tauri-plugin-http as a bare string with the whole address in it. That address
 * is where an Xtream login keeps its password and a debrid addon its key, and
 * these messages are read off a television, so a server is only ever named by
 * its host.
 */
export function plainly(e: unknown, server: string): Error {
  const { name, message } = e instanceof Error ? e : { name: '', message: String(e) }
  // plugin-http's own word for a signal that fired — an Error before the answer
  // came, a bare string halfway through it — and the only signal any of these
  // requests carries is a time limit.
  if (name === 'TimeoutError' || name === 'AbortError' || /^request cancell?ed$/i.test(message))
    return new Error($t('{server} took too long to answer.', { server }))
  if (name === 'SyntaxError')
    return new Error($t('{server} sent something Ventic can\'t read. Check its address.', { server }))
  if (e instanceof TypeError || !(e instanceof Error))
    return new Error($t('{server} can\'t be reached.', { server }))
  return e
}

/** A player's own words, with every address in them cut down to its host: mpv logs "Failed to open" and the whole of a channel's. */
export function hostsOnly(text: string) {
  return text.replace(/\b[a-z][\w+.-]*:\/\/[^\s'"<>]+/gi, hostOf)
}

/** What tells servers apart at a glance; the rest of an address is a blob, or a secret. */
export function hostOf(url: string) {
  try {
    return new URL(url).host
  }
  catch {
    return url
  }
}
