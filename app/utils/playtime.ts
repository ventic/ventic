/** Seconds as a player writes them: "3:05", and "1:02:03" once there is an hour to say. */
export function playtime(s: number) {
  if (!Number.isFinite(s) || s < 0)
    s = 0
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`
}
