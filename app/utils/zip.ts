/**
 * Just enough of a ZIP to take a file out of one: subtitles arrive in them, and
 * so does what Letterboxd hands out (utils/import.ts). The inflating is the
 * webview's own.
 */
export interface ZipEntry { name: string, method: number, size: number, at: number }

/**
 * Every file in it, or null for bytes that aren't a ZIP. Read through the
 * central directory, because a zip written as a stream leaves the sizes out of
 * the header in front of each file.
 */
export function zipEntries(zip: Uint8Array): ZipEntry[] | null {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // The directory's own record closes the file, behind a comment of up to 64 KiB.
  let end = zip.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054B50)
    end--
  if (end < 0)
    return null

  const entries: ZipEntry[] = []
  for (let i = 0, p = view.getUint32(end + 16, true); i < view.getUint16(end + 10, true); i++) {
    const length = view.getUint16(p + 28, true)
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + length))
    // macOS packs a `._name.srt` of binary metadata beside every file it zips.
    if (!/(?:^|\/)(?:__MACOSX\/|\._)/.test(name))
      entries.push({ name, method: view.getUint16(p + 10, true), size: view.getUint32(p + 20, true), at: view.getUint32(p + 42, true) })
    p += 46 + length + view.getUint16(p + 30, true) + view.getUint16(p + 32, true)
  }
  return entries
}

/** What is in one of them, or null where it is packed in a way nothing here reads. */
export async function unzipEntry(zip: Uint8Array, e: ZipEntry): Promise<Uint8Array | null> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // The header in front of the data repeats the name and has an extra field of
  // its own, which need not be the directory's length.
  const start = e.at + 30 + view.getUint16(e.at + 26, true) + view.getUint16(e.at + 28, true)
  const data = zip.slice(start, start + e.size)
  if (e.method === 0)
    return data
  if (e.method !== 8)
    return null
  const inflated = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(inflated).arrayBuffer())
}
