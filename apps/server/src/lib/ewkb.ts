// Minimal (E)WKB decoder. The pg driver returns geometry columns as hex EWKB, which keeps Z/M
// (GeoJSON output would drop M). Points are needed now; line types follow with day summaries
// (docs/adr/0009-day-summaries-lod.md).

const EWKB_Z = 0x80000000;
const EWKB_M = 0x40000000;
const EWKB_SRID = 0x20000000;

export interface Geom {
  type: number; // 1 Point, 2 LineString, 3 Polygon, 4 MultiPoint, 5 MultiLineString, 6 MultiPolygon
  hasZ: boolean;
  hasM: boolean;
  srid: number | null;
  /** Point: one coord; LineString: coord list; Polygon and Multi types: nested lists. Coord = [x, y, z?, m?]. */
  coords: unknown;
}

class Reader {
  private off = 0;
  private le = true;
  constructor(private readonly view: DataView) {}

  byteOrder() {
    this.le = this.view.getUint8(this.off) === 1;
    this.off += 1;
  }
  u32() {
    const v = this.view.getUint32(this.off, this.le);
    this.off += 4;
    return v;
  }
  f64() {
    const v = this.view.getFloat64(this.off, this.le);
    this.off += 8;
    return v;
  }
}

function readGeom(r: Reader): Geom {
  r.byteOrder();
  const raw = r.u32();
  let hasZ = (raw & EWKB_Z) !== 0;
  let hasM = (raw & EWKB_M) !== 0;
  const srid = (raw & EWKB_SRID) !== 0 ? r.u32() : null;
  let type = raw & 0x0fffffff;
  // ISO WKB encodes Z/M as +1000/+2000/+3000.
  if (type > 1000) {
    const iso = Math.floor(type / 1000);
    hasZ = hasZ || iso === 1 || iso === 3;
    hasM = hasM || iso === 2 || iso === 3;
    type = type % 1000;
  }
  const dims = 2 + (hasZ ? 1 : 0) + (hasM ? 1 : 0);
  const coord = () => {
    const c: number[] = [];
    for (let i = 0; i < dims; i++) c.push(r.f64());
    return c;
  };
  const coordList = () => {
    const n = r.u32();
    const out: number[][] = [];
    for (let i = 0; i < n; i++) out.push(coord());
    return out;
  };

  let coords: unknown;
  switch (type) {
    case 1:
      coords = coord();
      break;
    case 2:
      coords = coordList();
      break;
    case 3: {
      const rings = r.u32();
      const out: number[][][] = [];
      for (let i = 0; i < rings; i++) out.push(coordList());
      coords = out;
      break;
    }
    case 4:
    case 5:
    case 6: {
      const n = r.u32();
      const out: unknown[] = [];
      for (let i = 0; i < n; i++) out.push(readGeom(r).coords);
      coords = out;
      break;
    }
    default:
      throw new Error(`Unsupported WKB geometry type ${type}`);
  }
  return { type, hasZ, hasM, srid, coords };
}

export function parseEwkb(hex: string): Geom {
  const buf = Buffer.from(hex, "hex");
  return readGeom(new Reader(new DataView(buf.buffer, buf.byteOffset, buf.byteLength)));
}

export function parseEwkbPoint(hex: string): { lon: number; lat: number } {
  const g = parseEwkb(hex);
  if (g.type !== 1) throw new Error(`Expected Point, got WKB type ${g.type}`);
  const [lon, lat] = g.coords as number[];
  return { lon: lon!, lat: lat! };
}
