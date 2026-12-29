import { describe, expect, it } from "vitest";
import {
  collectionColor,
  collectionOnByDefault,
  COLLECTION_COLORS,
  HEADING_ARROW_SIZE,
  headingArrowDataUri,
  MARKER_GLYPHS,
  MARKER_SHAPES,
  markerAnchor,
  markerDataUri,
  markerImageId,
  markerOutline,
  markerPixels,
  parseMarkerImageId,
  rasterizeHeadingArrow,
  rasterizeMarker,
} from "../src";
import { adler32, base64, crc32, encodePng, flattenPath } from "../src/markerRaster";

const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

// This package has neither DOM nor Node types, but Node (like browsers) has DecompressionStream.
interface Web {
  DecompressionStream: new (format: "deflate") => unknown;
  Blob: new (parts: Uint8Array[]) => { stream(): { pipeThrough(t: unknown): unknown } };
  Response: new (body: unknown) => { arrayBuffer(): Promise<ArrayBuffer> };
}
const web = globalThis as unknown as Web;
async function inflate(zlib: Uint8Array): Promise<Uint8Array> {
  const stream = new web.Blob([zlib]).stream().pipeThrough(new web.DecompressionStream("deflate"));
  return new Uint8Array(await new web.Response(stream).arrayBuffer());
}

/** A PNG's chunks, checking each one's CRC. */
function chunks(png: Uint8Array): { type: string; data: Uint8Array }[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: { type: string; data: Uint8Array }[] = [];
  for (let o = 8; o < png.length;) {
    const len = view.getUint32(o);
    const type = String.fromCharCode(...png.slice(o + 4, o + 8));
    const data = png.slice(o + 8, o + 8 + len);
    expect(view.getUint32(o + 8 + len)).toBe(crc32(png.slice(o + 4, o + 8 + len)));
    out.push({ type, data });
    o += 12 + len;
  }
  return out;
}

/** Decode one of our PNGs (Sub-filtered RGBA) back to its pixels. */
async function decode(png: Uint8Array): Promise<{ width: number; height: number; pixels: Uint8Array }> {
  expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const all = chunks(png);
  expect(all.map((c) => c.type)).toEqual(["IHDR", "IDAT", "IEND"]);
  const ihdr = new DataView(all[0]!.data.buffer);
  const width = ihdr.getUint32(0),
    height = ihdr.getUint32(4);
  expect([...all[0]!.data.slice(8)]).toEqual([8, 6, 0, 0, 0]);
  const raw = await inflate(all[1]!.data);
  const stride = width * 4;
  expect(raw.length).toBe(height * (stride + 1));
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (stride + 1)]).toBe(1);
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x]!;
      pixels[y * stride + x] = x < 4 ? v : (v + pixels[y * stride + x - 4]!) & 255;
    }
  }
  return { width, height, pixels };
}

describe("marker ids", () => {
  it("names a marker by shape, colour and size, and reads it back", () => {
    const id = markerImageId("star", "#DB4436", 1.24);
    expect(id).toBe("outside-marker-star-db4436-12");
    expect(parseMarkerImageId(id!)).toEqual({ shape: "star", color: "#db4436", size: 1.2 });
  });

  it("has no id for a colour that isn't #rrggbb, and reads no other ids", () => {
    expect(markerImageId("dot", "red", 1)).toBeNull();
    expect(markerImageId("dot", "#abc", 1)).toBeNull();
    expect(parseMarkerImageId("outside-marker-blob-db4436-10")).toBeNull();
    expect(parseMarkerImageId("something-else")).toBeNull();
  });

  it("stands pins on their point and centres everything else", () => {
    expect(markerAnchor("pin")).toBe("bottom");
    expect(markerAnchor("star")).toBe("center");
  });
});

describe("collections", () => {
  it("colours collections by their own colour, else by position", () => {
    expect(collectionColor({ color: "#123456" }, 3)).toBe("#123456");
    expect(collectionColor({ color: null }, 0)).toBe(COLLECTION_COLORS[0]);
    expect(collectionColor({}, COLLECTION_COLORS.length + 1)).toBe(COLLECTION_COLORS[1]);
  });

  it("shows My places and lists of favourites by default, nothing else", () => {
    expect(collectionOnByDefault({ name: "Anything", system: "my-places" })).toBe(true);
    for (const name of ["Saved places", "Starred places", "Favourites", "Favorite places", "starred"])
      expect(collectionOnByDefault({ name })).toBe(true);
    for (const name of ["Reviews", "Want to go", "Labeled places", "My favourites"])
      expect(collectionOnByDefault({ name, system: null })).toBe(false);
  });
});

describe("paths", () => {
  it("reads absolute and relative commands, with implicit lines after a move", () => {
    expect(flattenPath("M1 1h2v2H1z")).toEqual([
      [
        [1, 1],
        [3, 1],
        [3, 3],
        [1, 3],
      ],
    ]);
    expect(flattenPath("m1 1 2 0 0 2-2 0z")).toEqual(flattenPath("M1 1L3 1 3 3 1 3z"));
    // Numbers that run together: "1.5.5" is 1.5 then .5.
    expect(flattenPath("M0 0L1.5.5")).toEqual([
      [
        [0, 0],
        [1.5, 0.5],
      ],
    ]);
  });

  it("starts a new subpath at the old start after Z", () => {
    const polys = flattenPath("M0 0h4v4z l2 0 0 2z");
    expect(polys).toHaveLength(2);
    expect(polys[1]![0]).toEqual([0, 0]);
  });

  it("reads arc flags written without separators", () => {
    expect(flattenPath("M0 5a5 5 0 1010 0a5 5 0 1 0-10 0z")).toEqual(
      flattenPath("M0 5a5 5 0 1 0 10 0a5 5 0 1 0-10 0z"),
    );
  });

  it("flattens every marker's paths, within the 24-unit grid", () => {
    for (const shape of MARKER_SHAPES) {
      for (const d of [markerOutline(shape), MARKER_GLYPHS[shape]].filter((v): v is string => !!v)) {
        const polys = flattenPath(d, 4);
        expect(polys.length).toBeGreaterThan(0);
        for (const p of polys)
          for (const [x, y] of p) {
            expect(x).toBeGreaterThanOrEqual(0);
            expect(x).toBeLessThanOrEqual(96);
            expect(y).toBeGreaterThanOrEqual(0);
            expect(y).toBeLessThanOrEqual(96);
          }
      }
    }
  });
});

describe("marker images", () => {
  it("sizes images by marker size and pixel ratio", () => {
    expect(markerPixels(1, 3)).toBe(63);
    expect(markerPixels(1.5, 2.625)).toBe(83);
  });
});

describe("heading arrow", () => {
  const px = HEADING_ARROW_SIZE * 2;
  const img = rasterizeHeadingArrow("#33b5e5", px);
  const alpha = (x: number, y: number) => img[(y * px + x) * 4 + 3]!;

  it("points up from the centre, in the colour given", () => {
    const tipward = (Math.round(px * 0.2) * px + px / 2) * 4;
    expect([...img.slice(tipward, tipward + 4)]).toEqual([0x33, 0xb5, 0xe5, 255]);
    expect(alpha(px / 2, Math.round(px * 0.75))).toBe(0); // nothing below the centre
    expect(alpha(2, 2)).toBe(0);
    expect(alpha(px - 3, 2)).toBe(0);
  });

  it("makes a data: URI at the pixel ratio", () => {
    expect(headingArrowDataUri("#33b5e5", 2)).toBe(`data:image/png;base64,${base64(encodePng(img, px, px))}`);
  });
});

describe("PNG", () => {
  it("checksums like zlib and PNG", () => {
    expect(crc32(bytes("123456789"))).toBe(0xcbf43926);
    expect(adler32(bytes("Wikipedia"))).toBe(0x11e60398);
  });

  it("encodes base64 with padding", () => {
    expect(base64(bytes("Man"))).toBe("TWFu");
    expect(base64(bytes("Ma"))).toBe("TWE=");
    expect(base64(bytes("M"))).toBe("TQ==");
  });

  it("encodes pixels that decode back unchanged", async () => {
    const img = rasterizeMarker("camera", "#7048e8", 50);
    const out = await decode(encodePng(img, 50, 50));
    expect(out.width).toBe(50);
    expect(out.height).toBe(50);
    expect([...out.pixels]).toEqual([...img]);
  });

  it("encodes long runs and noise alike", async () => {
    const img = new Uint8Array(40 * 30 * 4);
    for (let k = 0; k < img.length; k++) img[k] = k < 2000 ? 0 : (k * 7919) % 251;
    const out = await decode(encodePng(img, 40, 30));
    expect([...out.pixels]).toEqual([...img]);
  });

  it("makes a data: URI", () => {
    expect(markerDataUri("note", "#2f9e44", 1, 2)).toMatch(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/);
  });
});
