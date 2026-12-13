/**
 * The displacement map that makes a piece of glass bend what is behind it, as
 * RGBA for a canvas: red is the horizontal shift and green the vertical, 128
 * meaning none, which is what SVG's feDisplacementMap reads.
 *
 * The shape is a rounded rectangle (`r` its corner, clamped to a capsule) with
 * a bevel `bezel` pixels wide round the rim. Inside the bevel each pixel looks
 * inward along the edge's normal, hardest at the rim and easing to nothing —
 * the picture is pulled outward over the edge, which is the convex lens of
 * Apple's glass. Inside that the glass is flat and shows the picture as it is.
 * After kube.io's "Liquid Glass in the browser" and liquid-glass-react (MIT).
 */
export function lensMap(w: number, h: number, r: number, bezel: number) {
  const out = new Uint8ClampedArray(w * h * 4)
  const corner = Math.max(0, Math.min(r, w / 2, h / 2))
  const bx = w / 2 - corner
  const by = h / 2 - corner
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - w / 2
      const py = y + 0.5 - h / 2
      const qx = Math.abs(px) - bx
      const qy = Math.abs(py) - by
      let nx = 0
      let ny = 0
      let depth: number
      if (qx > 0 && qy > 0) {
        const l = Math.hypot(qx, qy)
        nx = qx / l * Math.sign(px)
        ny = qy / l * Math.sign(py)
        depth = corner - l
      }
      else if (qx > qy) {
        nx = Math.sign(px)
        depth = corner - qx
      }
      else {
        ny = Math.sign(py)
        depth = corner - qy
      }
      const pull = depth >= 0 && depth < bezel ? (1 - depth / bezel) ** 3 : 0
      const i = (y * w + x) * 4
      out[i] = Math.round(128 - 127 * pull * nx)
      out[i + 1] = Math.round(128 - 127 * pull * ny)
      out[i + 2] = 128
      out[i + 3] = 255
    }
  }
  return out
}
