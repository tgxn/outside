// Marker images without a canvas, for the phone (React Native has none). This rasterises the same paths the
// web paints (markers.ts) and composes them the way the web's canvas does: a soft shadow, the body, a darker
// rim (miter joins, as a canvas strokes), then the white symbol, all filled with the non-zero rule like
// Path2D. The result is a PNG, which MapLibre on the phone loads from a data: URI.
// Pure TS (no DOM or Node), so it runs on Hermes and in tests alike.
import {
  GLYPH_OFFSET,
  GLYPH_SCALE,
  MARKER_GLYPHS,
  MARKER_RIM_WIDTH,
  MARKER_SHADOW,
  MARKER_SIZE,
  type MarkerShape,
  markerOutline,
  markerRim,
  PIN_HOLE,
} from "./markers";

type Pt = [number, number];
type Poly = Pt[];

// ---------- paths → polygons ----------

const NUM = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;

/** How far (in pixels) a flattened curve may stray from the true one. */
const TOLERANCE = 0.05;
const MAX_SEGMENTS = 128;
const clampSegments = (n: number) => Math.min(MAX_SEGMENTS, Math.max(1, Math.ceil(n)));

/**
 * An SVG path's subpaths as polygons (curves and arcs flattened), each point mapped to
 * (x·scale + dx, y·scale + dy). Open subpaths are returned as they are; filling closes them.
 */
export function flattenPath(d: string, scale = 1, dx = 0, dy = 0): Poly[] {
  const polys: Poly[] = [];
  let poly: Poly = [];
  let i = 0;
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i]!)) i++;
  };
  const num = (): number => {
    skip();
    NUM.lastIndex = i;
    const m = NUM.exec(d);
    if (!m) throw new Error(`Bad path at ${i}: ${d}`);
    i = NUM.lastIndex;
    return Number(m[0]);
  };
  // Arc flags may be written without separators ("a1 1 0 011 1").
  const flag = (): boolean => {
    skip();
    const c = d[i];
    if (c !== "0" && c !== "1") throw new Error(`Bad arc flag at ${i}: ${d}`);
    i++;
    return c === "1";
  };

  let x = 0, // current point
    y = 0,
    sx = 0, // subpath start
    sy = 0,
    cx = 0, // last control point, for S and T
    cy = 0;
  const lineTo = (nx: number, ny: number) => {
    poly.push([nx, ny]);
    x = nx;
    y = ny;
  };
  const endPoly = () => {
    if (poly.length > 1) polys.push(poly);
  };
  const cubic = (x1: number, y1: number, x2: number, y2: number, ex: number, ey: number) => {
    // n chords stray at most |B''|max / (8n²), and |B''| ≤ 6 × the larger second difference.
    const dd = Math.max(Math.hypot(x - 2 * x1 + x2, y - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + ex, y1 - 2 * y2 + ey));
    const n = clampSegments(Math.sqrt((0.75 * dd * scale) / TOLERANCE));
    const x0 = x,
      y0 = y;
    for (let k = 1; k <= n; k++) {
      const t = k / n,
        mt = 1 - t;
      const a = mt * mt * mt,
        b = 3 * mt * mt * t,
        c = 3 * mt * t * t,
        e = t * t * t;
      poly.push([a * x0 + b * x1 + c * x2 + e * ex, a * y0 + b * y1 + c * y2 + e * ey]);
    }
    x = ex;
    y = ey;
    cx = x2;
    cy = y2;
  };
  const quad = (x1: number, y1: number, ex: number, ey: number) => {
    // |B''| = 2 × the second difference.
    const dd = Math.hypot(x - 2 * x1 + ex, y - 2 * y1 + ey);
    const n = clampSegments(Math.sqrt((dd * scale) / (4 * TOLERANCE)));
    const x0 = x,
      y0 = y;
    for (let k = 1; k <= n; k++) {
      const t = k / n,
        mt = 1 - t;
      poly.push([mt * mt * x0 + 2 * mt * t * x1 + t * t * ex, mt * mt * y0 + 2 * mt * t * y1 + t * t * ey]);
    }
    x = ex;
    y = ey;
    cx = x1;
    cy = y1;
  };
  /** SVG's endpoint arc (https://www.w3.org/TR/SVG11/implnote.html#ArcImplementationNotes). */
  const arc = (rx: number, ry: number, rotDeg: number, large: boolean, sweep: boolean, ex: number, ey: number) => {
    if (ex === x && ey === y) return;
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    if (rx === 0 || ry === 0) return lineTo(ex, ey);
    const phi = (rotDeg * Math.PI) / 180,
      cos = Math.cos(phi),
      sin = Math.sin(phi);
    const hx = (x - ex) / 2,
      hy = (y - ey) / 2;
    const x1p = cos * hx + sin * hy,
      y1p = -sin * hx + cos * hy;
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lambda > 1) {
      rx *= Math.sqrt(lambda);
      ry *= Math.sqrt(lambda);
    }
    const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num2 / den));
    const cxp = (coef * rx * y1p) / ry,
      cyp = (-coef * ry * x1p) / rx;
    const ccx = cos * cxp - sin * cyp + (x + ex) / 2,
      ccy = sin * cxp + cos * cyp + (y + ey) / 2;
    const angle = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const ux = (x1p - cxp) / rx,
      uy = (y1p - cyp) / ry;
    const theta = angle(1, 0, ux, uy);
    let delta = angle(ux, uy, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && delta > 0) delta -= 2 * Math.PI;
    else if (sweep && delta < 0) delta += 2 * Math.PI;
    // A chord spanning angle θ of radius r strays r(1 − cos(θ/2)).
    const r = Math.max(rx, ry) * scale;
    const step = r > TOLERANCE ? 2 * Math.acos(1 - TOLERANCE / r) : Math.PI;
    const n = clampSegments(Math.abs(delta) / step);
    for (let k = 1; k <= n; k++) {
      const t = theta + (delta * k) / n;
      const px = rx * Math.cos(t),
        py = ry * Math.sin(t);
      poly.push([ccx + cos * px - sin * py, ccy + sin * px + cos * py]);
    }
    poly[poly.length - 1] = [ex, ey];
    x = ex;
    y = ey;
  };

  let cmd = "";
  let prev = "";
  for (;;) {
    skip();
    if (i >= d.length) break;
    const c = d[i]!;
    if (/[a-zA-Z]/.test(c)) {
      cmd = c;
      i++;
    } else if (cmd === "" || cmd === "z" || cmd === "Z") throw new Error(`Bad path at ${i}: ${d}`);
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0,
      oy = rel ? y : 0;
    switch (cmd.toUpperCase()) {
      case "M": {
        const nx = ox + num(),
          ny = oy + num();
        endPoly();
        poly = [[nx, ny]];
        x = sx = nx;
        y = sy = ny;
        // Further pairs are lines.
        cmd = rel ? "l" : "L";
        break;
      }
      case "L": {
        const nx = ox + num();
        lineTo(nx, oy + num());
        break;
      }
      case "H":
        lineTo(ox + num(), y);
        break;
      case "V":
        lineTo(x, oy + num());
        break;
      case "C": {
        const x1 = ox + num(),
          y1 = oy + num(),
          x2 = ox + num(),
          y2 = oy + num(),
          ex = ox + num(),
          ey = oy + num();
        cubic(x1, y1, x2, y2, ex, ey);
        break;
      }
      case "S": {
        const smooth = /[CcSs]/.test(prev);
        const x1 = smooth ? 2 * x - cx : x,
          y1 = smooth ? 2 * y - cy : y;
        const x2 = ox + num(),
          y2 = oy + num(),
          ex = ox + num(),
          ey = oy + num();
        cubic(x1, y1, x2, y2, ex, ey);
        break;
      }
      case "Q": {
        const x1 = ox + num(),
          y1 = oy + num(),
          ex = ox + num(),
          ey = oy + num();
        quad(x1, y1, ex, ey);
        break;
      }
      case "T": {
        const smooth = /[QqTt]/.test(prev);
        const x1 = smooth ? 2 * x - cx : x,
          y1 = smooth ? 2 * y - cy : y;
        const ex = ox + num(),
          ey = oy + num();
        quad(x1, y1, ex, ey);
        break;
      }
      case "A": {
        const rx = num(),
          ry = num(),
          rot = num(),
          large = flag(),
          sweep = flag(),
          ex = ox + num(),
          ey = oy + num();
        arc(rx, ry, rot, large, sweep, ex, ey);
        break;
      }
      case "Z":
        endPoly();
        // A drawing command straight after Z starts a new subpath at the old one's start.
        poly = [[sx, sy]];
        x = sx;
        y = sy;
        break;
      default:
        throw new Error(`Unknown path command ${cmd}: ${d}`);
    }
    prev = cmd;
  }
  endPoly();
  return polys.map((p) => p.map(([px, py]): Pt => [px * scale + dx, py * scale + dy]));
}

// ---------- polygons → coverage ----------

/** Sub-scanlines per pixel row; across a row coverage is exact. */
const SUBSAMPLES = 8;

/** Anti-aliased coverage (0–1 per pixel) of polygons filled with the non-zero rule, on a size × size grid. */
export function fillCoverage(polys: Poly[], size: number): Float32Array {
  const cov = new Float32Array(size * size);
  // Edges as flat arrays (top y, bottom y, x at the top, dx/dy, winding), sorted by top.
  const total = polys.reduce((n, p) => n + p.length, 0);
  const top = new Float64Array(total),
    bottom = new Float64Array(total),
    x0 = new Float64Array(total),
    slope = new Float64Array(total),
    dir = new Int8Array(total);
  let m = 0;
  for (const p of polys) {
    for (let k = 0; k < p.length; k++) {
      const [ax, ay] = p[k]!;
      const [bx, by] = p[(k + 1) % p.length]!;
      if (ay === by) continue;
      const down = by > ay;
      top[m] = down ? ay : by;
      bottom[m] = down ? by : ay;
      x0[m] = down ? ax : bx;
      slope[m] = (bx - ax) / (by - ay);
      dir[m] = down ? 1 : -1;
      m++;
    }
  }
  const order = Array.from({ length: m }, (_, k) => k).sort((a, b) => top[a]! - top[b]!);

  const w = 1 / SUBSAMPLES;
  const active: number[] = [];
  const hitX = new Float64Array(m),
    hitDir = new Int8Array(m);
  let next = 0;
  for (let row = 0; row < size; row++) {
    for (let s = 0; s < SUBSAMPLES; s++) {
      const sy = row + (s + 0.5) * w;
      while (next < m && top[order[next]!]! <= sy) active.push(order[next++]!);
      // Keep the edges that span this line, and where they cross it, in order of x.
      let keep = 0,
        hits = 0;
      for (let a = 0; a < active.length; a++) {
        const e = active[a]!;
        if (bottom[e]! <= sy) continue;
        active[keep++] = e;
        const x = x0[e]! + (sy - top[e]!) * slope[e]!;
        let h = hits++;
        while (h > 0 && hitX[h - 1]! > x) {
          hitX[h] = hitX[h - 1]!;
          hitDir[h] = hitDir[h - 1]!;
          h--;
        }
        hitX[h] = x;
        hitDir[h] = dir[e]!;
      }
      active.length = keep;
      let wind = 0,
        start = 0;
      for (let h = 0; h < hits; h++) {
        const was = wind;
        wind += hitDir[h]!;
        if (was === 0 && wind !== 0) start = hitX[h]!;
        else if (was !== 0 && wind === 0) addSpan(cov, size, row, start, hitX[h]!, w);
      }
    }
  }
  for (let k = 0; k < cov.length; k++) if (cov[k]! > 1) cov[k] = 1;
  return cov;
}

function addSpan(cov: Float32Array, size: number, row: number, xa: number, xb: number, w: number) {
  xa = Math.max(0, xa);
  xb = Math.min(size, xb);
  if (xb <= xa) return;
  const base = row * size;
  const ia = Math.floor(xa),
    ib = Math.floor(xb);
  if (ia === ib) {
    cov[base + ia]! += (xb - xa) * w;
    return;
  }
  cov[base + ia]! += (ia + 1 - xa) * w;
  for (let c = ia + 1; c < ib; c++) cov[base + c]! += w;
  if (ib < size) cov[base + ib]! += (xb - ib) * w;
}

/** A canvas's default miter limit (miter length over half the line width). */
const MITER_LIMIT = 10;

/**
 * The area a stroke `width` wide covers along closed polygons, as a ring to fill with the non-zero rule: the
 * outline moved out and in by half the width, each vertex along its miter, so corners get a canvas's default
 * miter joins. Exact for outlines that curve no tighter than half the width, as every marker's does (a
 * sharper corner's miter is cut short at the miter limit, where a canvas would bevel it).
 */
export function strokePolys(polys: Poly[], width: number): Poly[] {
  const h = width / 2;
  const out: Poly[] = [];
  for (const raw of polys) {
    const p: Poly = [];
    for (const pt of raw) {
      const last = p[p.length - 1];
      if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 1e-9) p.push(pt);
    }
    while (p.length > 1 && Math.hypot(p[0]![0] - p[p.length - 1]![0], p[0]![1] - p[p.length - 1]![1]) <= 1e-9) p.pop();
    const n = p.length;
    if (n < 3) continue;
    // Each segment's unit normal.
    const normals = p.map((a, k): Pt => {
      const b = p[(k + 1) % n]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
    });
    const outer: Poly = [],
      inner: Poly = [];
    for (let k = 0; k < n; k++) {
      const [ax, ay] = normals[(k + n - 1) % n]!,
        [bx, by] = normals[k]!;
      const sx = ax + bx,
        sy = ay + by,
        sq = sx * sx + sy * sy;
      // The miter is (n1 + n2) · 2h / |n1 + n2|², h / cos(half the turn) long.
      const f = sq > 1e-12 ? Math.min((2 * h) / sq, (h * MITER_LIMIT) / Math.sqrt(sq)) : 0;
      const [vx, vy] = p[k]!;
      outer.push([vx + sx * f, vy + sy * f]);
      inner.push([vx - sx * f, vy - sy * f]);
    }
    // Opposite windings: inside the inner edge the two cancel out.
    out.push(outer, inner.reverse());
  }
  return out;
}

/** Box widths whose three passes in a row approximate a Gaussian of this σ (odd, so each stays centred). */
function boxWidths(sigma: number): number[] {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let lo = Math.floor(ideal);
  if (lo % 2 === 0) lo--;
  const m = Math.round((12 * sigma * sigma - 3 * lo * lo - 12 * lo - 9) / (-4 * lo - 4));
  return [0, 1, 2].map((k) => (k < m ? lo : lo + 2));
}

/** One box blur pass, `width` wide, along rows (step 1) or columns (step size), with running sums. */
function boxPass(src: Float32Array, dst: Float32Array, size: number, width: number, alongRows: boolean) {
  const r = (width - 1) / 2;
  const inv = 1 / width;
  const step = alongRows ? 1 : size;
  for (let line = 0; line < size; line++) {
    const base = alongRows ? line * size : line;
    let acc = 0;
    for (let k = 0; k < Math.min(r, size); k++) acc += src[base + k * step]!;
    for (let k = 0; k < size; k++) {
      if (k + r < size) acc += src[base + (k + r) * step]!;
      if (k - r - 1 >= 0) acc -= src[base + (k - r - 1) * step]!;
      dst[base + k * step] = acc * inv;
    }
  }
}

/**
 * A canvas shadow's alpha: the mask blurred (σ in pixels) and moved down by `dy` pixels. Three box blurs
 * stand in for the Gaussian, as Skia (Chrome's canvas) does for shadows: each costs the same at any σ.
 */
function shadowOf(mask: Float32Array, size: number, sigma: number, dy: number): Float32Array {
  let a = Float32Array.from(mask);
  let b = new Float32Array(size * size);
  for (const width of boxWidths(sigma)) {
    if (width <= 1) continue;
    boxPass(a, b, size, width, true);
    [a, b] = [b, a];
    boxPass(a, b, size, width, false);
    [a, b] = [b, a];
  }
  // Down by dy, between rows when it's fractional.
  const whole = Math.floor(dy),
    frac = dy - whole;
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const y0 = y - whole,
      y1 = y0 - 1;
    for (let x = 0; x < size; x++) {
      const v0 = y0 >= 0 && y0 < size ? a[y0 * size + x]! : 0;
      const v1 = y1 >= 0 && y1 < size ? a[y1 * size + x]! : 0;
      out[y * size + x] = v0 * (1 - frac) + v1 * frac;
    }
  }
  return out;
}

const rgbOf = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/**
 * A marker as straight-alpha RGBA pixels, `px` square: the same picture the web's paintMarker draws onto
 * a canvas of that size. `color` is `#rrggbb`.
 */
export function rasterizeMarker(shape: MarkerShape, color: string, px: number): Uint8Array {
  const u = px / 24;
  const outline = flattenPath(markerOutline(shape), u);
  const body = fillCoverage(outline, px);
  const rim = fillCoverage(strokePolys(outline, MARKER_RIM_WIDTH * u), px);
  const glyph = MARKER_GLYPHS[shape];
  const white =
    shape === "pin"
      ? fillCoverage(flattenPath(PIN_HOLE, u), px)
      : glyph
        ? fillCoverage(flattenPath(glyph, u * GLYPH_SCALE, u * GLYPH_OFFSET, u * GLYPH_OFFSET), px)
        : null;
  // A canvas's shadowBlur is twice the Gaussian's σ.
  const shadow = shadowOf(body, px, (MARKER_SHADOW.blur * u) / 2, MARKER_SHADOW.offsetY * u);
  const [br, bg, bb] = rgbOf(color);
  const [rr, rg, rb] = rgbOf(markerRim(color));

  const out = new Uint8Array(px * px * 4);
  const shadowAlpha = MARKER_SHADOW.alpha;
  for (let k = 0; k < px * px; k++) {
    // Premultiplied, composed bottom up: the shadow (black), the body, the rim, then white.
    let a = shadow[k]! * shadowAlpha,
      r = 0,
      g = 0,
      b = 0;
    let c = body[k]!;
    if (c > 0) {
      r = br * c + r * (1 - c);
      g = bg * c + g * (1 - c);
      b = bb * c + b * (1 - c);
      a = c + a * (1 - c);
    }
    c = rim[k]!;
    if (c > 0) {
      r = rr * c + r * (1 - c);
      g = rg * c + g * (1 - c);
      b = rb * c + b * (1 - c);
      a = c + a * (1 - c);
    }
    c = white ? white[k]! : 0;
    if (c > 0) {
      r = 255 * c + r * (1 - c);
      g = 255 * c + g * (1 - c);
      b = 255 * c + b * (1 - c);
      a = c + a * (1 - c);
    }
    if (a <= 0) continue;
    const o = k * 4;
    out[o] = Math.round(r / a);
    out[o + 1] = Math.round(g / a);
    out[o + 2] = Math.round(b / a);
    out[o + 3] = Math.round(a * 255);
  }
  return out;
}

// ---------- PNG ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let k = 0; k < bytes.length; k++) c = CRC_TABLE[(c ^ bytes[k]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function adler32(bytes: Uint8Array): number {
  let a = 1,
    b = 0;
  for (let k = 0; k < bytes.length;) {
    // 5552 bytes is the most that can be summed before the modulo without overflowing.
    const end = Math.min(k + 5552, bytes.length);
    for (; k < end; k++) {
      a += bytes[k]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

class BitWriter {
  private buf = new Uint8Array(1024);
  private len = 0;
  private cur = 0;
  private nbits = 0;
  /** A value's low `n` bits (n ≤ 16), least significant first, as deflate packs everything. */
  bits(value: number, n: number) {
    this.cur |= value << this.nbits;
    this.nbits += n;
    while (this.nbits >= 8) {
      if (this.len === this.buf.length) {
        const next = new Uint8Array(this.buf.length * 2);
        next.set(this.buf);
        this.buf = next;
      }
      this.buf[this.len++] = this.cur & 255;
      this.cur >>>= 8;
      this.nbits -= 8;
    }
  }
  done(): Uint8Array {
    if (this.nbits > 0) this.bits(0, 8 - this.nbits);
    return this.buf.slice(0, this.len);
  }
}

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];

/**
 * Deflate's fixed Huffman code for each literal/length symbol, bit-reversed: Huffman codes go most
 * significant bit first, everything else least significant first.
 */
const FIXED = (() => {
  const code = new Uint16Array(288),
    bits = new Uint8Array(288);
  for (let v = 0; v < 288; v++) {
    const [c, n] =
      v < 144 ? [0x30 + v, 8] : v < 256 ? [0x190 + v - 144, 9] : v < 280 ? [v - 256, 7] : [0xc0 + v - 280, 8];
    let rev = 0;
    for (let k = 0; k < n; k++) rev |= ((c >> k) & 1) << (n - 1 - k);
    code[v] = rev;
    bits[v] = n;
  }
  return { code, bits };
})();

const symbol = (w: BitWriter, v: number) => w.bits(FIXED.code[v]!, FIXED.bits[v]!);

/**
 * Deflate with the fixed Huffman code, finding only runs of a repeated byte (distance 1). That's all a
 * marker needs once its rows are Sub-filtered: transparent corners and flat colour become runs of zeros.
 */
export function deflate(data: Uint8Array): Uint8Array {
  const w = new BitWriter();
  w.bits(1, 1); // the final block
  w.bits(1, 2); // fixed Huffman
  let k = 0;
  while (k < data.length) {
    if (k > 0) {
      const v = data[k - 1];
      let run = 0;
      while (run < 258 && k + run < data.length && data[k + run] === v) run++;
      if (run >= 3) {
        let c = LEN_BASE.length - 1;
        while (LEN_BASE[c]! > run) c--;
        symbol(w, 257 + c);
        w.bits(run - LEN_BASE[c]!, LEN_EXTRA[c]!);
        w.bits(0, 5); // distance code 0 (distance 1): five zero bits either way round
        k += run;
        continue;
      }
    }
    symbol(w, data[k]!);
    k++;
  }
  symbol(w, 256); // end of block
  return w.done();
}

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + data.length);
  for (let k = 0; k < 4; k++) body[k] = type.charCodeAt(k);
  body.set(data, 4);
  const out = new Uint8Array(8 + data.length + 4);
  out.set(u32(data.length), 0);
  out.set(body, 4);
  out.set(u32(crc32(body)), 8 + data.length);
  return out;
}

/** Straight-alpha RGBA pixels as a PNG (8-bit RGBA, every row Sub-filtered). */
export function encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    raw[o] = 1; // Sub
    for (let x = 0; x < stride; x++) {
      const v = rgba[y * stride + x]!;
      raw[o + 1 + x] = x < 4 ? v : (v - rgba[y * stride + x - 4]!) & 255;
    }
  }
  const z = deflate(raw);
  const zlib = new Uint8Array(2 + z.length + 4);
  zlib[0] = 0x78; // deflate, 32 KiB window
  zlib[1] = 0x01; // no dictionary, fastest; (0x7801 % 31 === 0)
  zlib.set(z, 2);
  zlib.set(u32(adler32(raw)), 2 + z.length);
  const ihdr = new Uint8Array([...u32(width), ...u32(height), 8, 6, 0, 0, 0]);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let k = 0; k < bytes.length; k += 3) {
    const a = bytes[k]!,
      b = bytes[k + 1],
      c = bytes[k + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out.push(
      B64[(n >> 18) & 63]! +
        B64[(n >> 12) & 63]! +
        (b === undefined ? "=" : B64[(n >> 6) & 63]!) +
        (c === undefined ? "=" : B64[n & 63]!),
    );
  }
  return out.join("");
}

/** A marker's size in pixels at this marker size (1 = normal) and pixel ratio. */
export const markerPixels = (size: number, pixelRatio: number): number =>
  Math.max(1, Math.round(MARKER_SIZE * size * pixelRatio));

/** A marker as a PNG data: URI, drawn at `pixelRatio` pixels per logical pixel (pass the same ratio to the map). */
export function markerDataUri(shape: MarkerShape, color: string, size: number, pixelRatio: number): string {
  const px = markerPixels(size, pixelRatio);
  return `data:image/png;base64,${base64(encodePng(rasterizeMarker(shape, color, px), px, px))}`;
}

// ---------- the phone's location dot ----------

/** The heading wedge's image size in logical pixels, centred on the location dot. */
export const HEADING_ARROW_SIZE = 36;
/** A wedge pointing up (north) from the centre; the dot's ring covers its base, so a cone shows past the dot. */
const HEADING_ARROW = "M18 1L28 18H8Z";

/** The heading wedge as straight-alpha RGBA pixels, `px` square, in `color` (`#rrggbb`). */
export function rasterizeHeadingArrow(color: string, px: number): Uint8Array {
  const cov = fillCoverage(flattenPath(HEADING_ARROW, px / HEADING_ARROW_SIZE), px);
  const [r, g, b] = rgbOf(color);
  const out = new Uint8Array(px * px * 4);
  for (let k = 0; k < px * px; k++) {
    const a = cov[k]!;
    if (a <= 0) continue;
    out.set([r, g, b, Math.round(a * 255)], k * 4);
  }
  return out;
}

/**
 * The heading wedge as a PNG data: URI, drawn at `pixelRatio` pixels per logical pixel (pass the same ratio to
 * the map). The map rotates it by the bearing.
 */
export function headingArrowDataUri(color: string, pixelRatio: number): string {
  const px = Math.max(1, Math.round(HEADING_ARROW_SIZE * pixelRatio));
  return `data:image/png;base64,${base64(encodePng(rasterizeHeadingArrow(color, px), px, px))}`;
}
