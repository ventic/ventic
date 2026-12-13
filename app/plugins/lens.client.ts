import { CSS_PRESETS, hasPreset } from '~/utils/css-presets'
import { lensMap } from '~/utils/lens'

/**
 * Refraction for a CSS preset that asks for it: the picture behind a piece of
 * glass bending at its rim, which no blur can do. It is a displacement map in
 * an SVG filter, used as a `backdrop-filter` — and only Chromium draws that
 * (WebView2, Android's WebView, a Chrome tab). WebKitGTK and WKWebView accept
 * the syntax, report it supported, and draw nothing at all — and drop the
 * whole backdrop-filter it sits in, blur included (measured on 2.54, in the
 * composited frame) — so the engine is asked by name and Linux and macOS keep
 * the plain blur.
 *
 * A map fits one size and one corner, so each gets its own filter, minted once
 * from a canvas. The preset decides what is glass: this only sets `--lens` on
 * whatever its `lens` selector names, and the preset's backdrop-filter reads
 * the variable — unset, it reads as nothing and the blur is all there is.
 */

const SVG = 'http://www.w3.org/2000/svg'
// How far in the bevel reaches, and how far it pulls at the rim, in px.
const BEZEL = 22
const PULL = 0.55
// Glass bends red a little less than blue, so a rim splits the colours apart
// faintly; red and blue are pulled this much less and more than green.
const SPREAD = 0.08
// Past this a map is a lot of canvas for glass that is mostly flat anyway.
const MAX_AREA = 1200 * 900
// Sizes come and go (menus, a window resized); start over past this many.
const MAX_FILTERS = 64

export default defineNuxtPlugin(() => {
  if (!navigator.userAgent.includes('Chrome/'))
    return

  const settings = useSettingsStore()
  const selector = computed(() => settings.reduceEffects || isTv() === true
    ? ''
    : CSS_PRESETS.filter(p => p.lens && hasPreset(settings.customCss, p.id)).map(p => p.lens).join(','))

  const defs = document.createElementNS(SVG, 'svg')
  defs.setAttribute('aria-hidden', 'true')
  defs.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none'
  const made = new Set<string>()
  const watched = new Set<HTMLElement>()
  const settling = new Map<HTMLElement, number>()
  let frame = 0

  function make(id: string, w: number, h: number, r: number) {
    const bezel = Math.min(BEZEL, Math.min(w, h) * 0.4)
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    canvas.getContext('2d')!.putImageData(new ImageData(lensMap(w, h, r, bezel), w, h), 0, 0)
    const filter = document.createElementNS(SVG, 'filter')
    for (const [k, v] of Object.entries({ id, 'x': 0, 'y': 0, 'width': w, 'height': h, 'filterUnits': 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }))
      filter.setAttribute(k, String(v))
    const map = document.createElementNS(SVG, 'feImage')
    for (const [k, v] of Object.entries({ href: canvas.toDataURL(), x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none', result: 'map' }))
      map.setAttribute(k, String(v))
    filter.append(map)
    // One pull per colour, each keeping only its own channel, laid back
    // together: the flat middle moves none of them, so only the rim fringes.
    const scale = bezel * PULL * 2
    const keep = ['1 0 0 0 0', '0 1 0 0 0', '0 0 1 0 0']
    keep.forEach((row, i) => {
      const shift = document.createElementNS(SVG, 'feDisplacementMap')
      for (const [k, v] of Object.entries({ in: 'SourceGraphic', in2: 'map', scale: (scale * (1 + (i - 1) * SPREAD)).toFixed(1), xChannelSelector: 'R', yChannelSelector: 'G', result: `s${i}` }))
        shift.setAttribute(k, v)
      const only = document.createElementNS(SVG, 'feColorMatrix')
      const rows = keep.map((r, j) => (j === i ? r : '0 0 0 0 0'))
      for (const [k, v] of Object.entries({ in: `s${i}`, type: 'matrix', values: `${rows.join(' ')} 0 0 0 1 0`, result: `c${i}` }))
        only.setAttribute(k, v)
      filter.append(shift, only)
    })
    for (const [a, b, out] of [['c0', 'c1', 'rg'], ['rg', 'c2', 'rgb']] as const) {
      const add = document.createElementNS(SVG, 'feBlend')
      for (const [k, v] of Object.entries({ in: a, in2: b, mode: 'screen', result: out }))
        add.setAttribute(k, v)
      filter.append(add)
    }
    defs.append(filter)
    made.add(id)
  }

  function fit(el: HTMLElement) {
    // Layout size, not the box on screen: a press or a pop scales the glass,
    // and the filter's space is the untransformed one.
    const w = el.offsetWidth
    const h = el.offsetHeight
    if (!el.isConnected || w < 8 || h < 8 || w * h > MAX_AREA)
      return el.style.removeProperty('--lens')
    const corner = getComputedStyle(el).borderTopLeftRadius
    const r = Math.round(Math.min(corner.endsWith('%') ? Number.parseFloat(corner) / 100 * Math.min(w, h) : Number.parseFloat(corner) || 0, w / 2, h / 2))
    const id = `lens-${w}x${h}r${r}`
    if (!made.has(id)) {
      if (made.size >= MAX_FILTERS) {
        defs.replaceChildren()
        made.clear()
        watched.forEach(other => other !== el && schedule(other))
      }
      make(id, w, h, r)
    }
    el.style.setProperty('--lens', `url(#${id})`)
  }

  // A size in motion (the sidebar folding to a rail) would mint a map every
  // frame; it waits until the size has held for a moment.
  function schedule(el: HTMLElement) {
    clearTimeout(settling.get(el))
    settling.set(el, window.setTimeout(fit, 150, el))
  }

  const sizes = new ResizeObserver(entries => entries.forEach(e => schedule(e.target as HTMLElement)))

  function scan() {
    const found = new Set(selector.value ? document.querySelectorAll<HTMLElement>(selector.value) : [])
    for (const el of watched) {
      if (found.has(el))
        continue
      sizes.unobserve(el)
      clearTimeout(settling.get(el))
      el.style.removeProperty('--lens')
      watched.delete(el)
    }
    for (const el of found) {
      if (watched.has(el))
        continue
      watched.add(el)
      sizes.observe(el)
    }
  }

  // Menus, dialogs and pages come and go; one look a frame at most.
  const changes = new MutationObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(scan)
  })

  watch(selector, on => {
    if (on && !defs.isConnected) {
      document.body.append(defs)
      changes.observe(document.body, { childList: true, subtree: true })
    }
    // For the preset: glass that can bend the picture should be clear rather
    // than frosted, or there is nothing left to bend.
    document.documentElement.classList.toggle('lens', !!on)
    if (!on) {
      changes.disconnect()
      defs.remove()
      defs.replaceChildren()
      made.clear()
    }
    scan()
  }, { immediate: true })
})
