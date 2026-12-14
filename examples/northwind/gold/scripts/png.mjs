/**
 * Minimal PNG codec and pixel comparison (pure Node, zlib only).
 *
 * decodePng / encodePng: 8-bit non-interlaced PNG <-> RGBA rows. Enough for the
 * screenshots agent-browser writes and for the crops diff.mjs cuts out of them.
 * diffImages: thresholded per-pixel comparison plus region clustering of the
 * changed-pixel mask.
 */
import zlib from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

function crc32(...buffers) {
  let c = -1;
  for (const buffer of buffers) {
    for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

/** channels per PNG colour type (0 gray, 2 rgb, 3 palette, 4 gray+alpha, 6 rgba) */
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decodes a PNG into `{ width, height, data }` with four RGBA bytes per pixel.
 * Throws on anything but 8-bit non-interlaced input.
 */
export function decodePng(buffer) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let transparency = null;
  const idat = [];
  let pos = 8;
  while (pos + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString("latin1", pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "tRNS") {
      transparency = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  const channels = CHANNELS[colorType];
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth} (only 8-bit is supported)`);
  if (!channels) throw new Error(`unsupported PNG colour type ${colorType}`);
  if (interlace !== 0) throw new Error("interlaced PNG is not supported");
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) throw new Error("corrupt PNG: unexpected decompressed size");

  const rows = Buffer.allocUnsafe(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = rows.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const x = src[i];
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      row[i] =
        filter === 0 ? x :
        filter === 1 ? x + a :
        filter === 2 ? x + b :
        filter === 3 ? x + ((a + b) >> 1) :
        filter === 4 ? x + paeth(a, b, c) :
        (() => { throw new Error(`corrupt PNG: unknown row filter ${filter}`); })();
    }
    prev = row;
  }

  const data = Buffer.allocUnsafe(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    const s = p * channels;
    const d = p * 4;
    if (colorType === 6) {
      data[d] = rows[s];
      data[d + 1] = rows[s + 1];
      data[d + 2] = rows[s + 2];
      data[d + 3] = rows[s + 3];
    } else if (colorType === 2) {
      data[d] = rows[s];
      data[d + 1] = rows[s + 1];
      data[d + 2] = rows[s + 2];
      data[d + 3] = 255;
    } else if (colorType === 3) {
      const index = rows[s];
      data[d] = palette[index * 3];
      data[d + 1] = palette[index * 3 + 1];
      data[d + 2] = palette[index * 3 + 2];
      data[d + 3] = transparency && index < transparency.length ? transparency[index] : 255;
    } else if (colorType === 0) {
      data[d] = data[d + 1] = data[d + 2] = rows[s];
      data[d + 3] = 255;
    } else {
      data[d] = data[d + 1] = data[d + 2] = rows[s];
      data[d + 3] = rows[s + 1];
    }
  }
  return { width, height, data };
}

/** Encodes RGBA `{ width, height, data }` as an 8-bit RGBA PNG (per-row Sub/Up/Paeth filter choice). */
export function encodePng({ width, height, data }) {
  const stride = width * 4;
  const filtered = Buffer.allocUnsafe(height * (stride + 1));
  const candidates = [Buffer.allocUnsafe(stride), Buffer.allocUnsafe(stride), Buffer.allocUnsafe(stride)];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const src = data.subarray(y * stride, (y + 1) * stride);
    const [sub, up, paethRow] = candidates;
    let best = src;
    let bestFilter = 0;
    let bestScore = Infinity;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? src[i - 4] : 0;
      const b = prev[i];
      const c = i >= 4 ? prev[i - 4] : 0;
      sub[i] = src[i] - a;
      up[i] = src[i] - b;
      paethRow[i] = src[i] - paeth(a, b, c);
    }
    for (const [filter, row] of [[0, src], [1, sub], [2, up], [4, paethRow]]) {
      // minimum sum of absolute differences, signed-byte view: the classic filter heuristic
      let score = 0;
      for (let i = 0; i < stride; i++) score += row[i] < 128 ? row[i] : 256 - row[i];
      if (score < bestScore) {
        bestScore = score;
        best = row;
        bestFilter = filter;
      }
    }
    const out = filtered.subarray(y * (stride + 1), (y + 1) * (stride + 1));
    out[0] = bestFilter;
    best.copy(out, 1);
    prev = src;
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(filtered, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Cuts `region` (page coordinates) out of a decoded RGBA image and returns a PNG buffer. */
export function cropImage(image, region) {
  const x0 = Math.max(0, Math.min(region.x, image.width));
  const y0 = Math.max(0, Math.min(region.y, image.height));
  const x1 = Math.max(x0, Math.min(region.x + region.width, image.width));
  const y1 = Math.max(y0, Math.min(region.y + region.height, image.height));
  const width = x1 - x0;
  const height = y1 - y0;
  const data = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = ((y0 + y) * image.width + x0) * 4;
    image.data.copy(data, y * width * 4, start, start + width * 4);
  }
  return encodePng({ width, height, data });
}

/** Grid bucket size for clustering changed pixels. */
const BUCKET = 8;
/** Padding added around every region (clamped to the image). */
const PAD = 8;
/** pixelmatch's scale factor: a pixel changes when its colour distance exceeds 35215 * threshold^2. */
const DELTA_SCALE = 35215;

function pixelChanged(a, aOffset, b, bOffset, maxDelta) {
  const dr = a[aOffset] - b[bOffset];
  const dg = a[aOffset + 1] - b[bOffset + 1];
  const db = a[aOffset + 2] - b[bOffset + 2];
  const da = a[aOffset + 3] - b[bOffset + 3];
  if (dr === 0 && dg === 0 && db === 0 && da === 0) return false;
  // YIQ-weighted colour distance (perceptual, like pixelmatch)
  const y = 0.5053 * dr + 0.9957 * dg + 0.1491 * db;
  const i = 0.5961 * dr - 0.2744 * dg - 0.3219 * db;
  const q = 0.2114 * dr - 0.5226 * dg + 0.3112 * db;
  return 0.5053 * y * y + 0.4974 * i * i + 1.2423 * q * q + da * da > maxDelta;
}

function buildRegions(mask, width, height, minRegionArea) {
  const bw = Math.ceil(width / BUCKET);
  const bh = Math.ceil(height / BUCKET);
  const occupied = new Set();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x]) occupied.add(Math.floor(y / BUCKET) * bw + Math.floor(x / BUCKET));
    }
  }
  const seen = new Set();
  const boxes = [];
  for (const start of occupied) {
    if (seen.has(start)) continue;
    const queue = [start];
    seen.add(start);
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    while (queue.length > 0) {
      const bucket = queue.pop();
      const bx = bucket % bw;
      const by = (bucket - bx) / bw;
      const x0 = bx * BUCKET;
      const y0 = by * BUCKET;
      const x1 = Math.min(x0 + BUCKET, width);
      const y1 = Math.min(y0 + BUCKET, height);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (!mask[y * width + x]) continue;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      // touching = sharing an edge or a corner, so merge all 8 neighbours
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = bx + dx;
          const ny = by + dy;
          if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
          const n = ny * bw + nx;
          if (occupied.has(n) && !seen.has(n)) {
            seen.add(n);
            queue.push(n);
          }
        }
      }
    }
    boxes.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
  }
  return boxes
    .filter((box) => box.width * box.height >= minRegionArea)
    .map((box) => {
      const x = Math.max(0, box.x - PAD);
      const y = Math.max(0, box.y - PAD);
      return {
        x,
        y,
        width: Math.min(width, box.x + box.width + PAD) - x,
        height: Math.min(height, box.y + box.height + PAD) - y,
      };
    })
    .map((box) => ({ ...box, area: box.width * box.height }))
    .sort((a, b) => b.area - a.area)
    .map((box, i) => ({ id: `r${i + 1}`, ...box }));
}

/**
 * Compares two decoded RGBA images.
 * Different dimensions: no pixel diff (`sameDimensions: false`, no regions).
 * `exclude`: regions (page coordinates) whose pixels are ignored, e.g. a noise mask.
 */
export function diffImages(a, b, { threshold, minRegionArea, exclude = [] }) {
  if (a.width !== b.width || a.height !== b.height) {
    return { width: b.width, height: b.height, sameDimensions: false, changedPixels: 0, diffRatio: 0, regions: [] };
  }
  const { width, height } = a;
  const maxDelta = DELTA_SCALE * threshold * threshold;
  const mask = new Uint8Array(width * height);
  let changedPixels = 0;
  for (let p = 0; p < width * height; p++) {
    if (!pixelChanged(a.data, p * 4, b.data, p * 4, maxDelta)) continue;
    if (exclude.length > 0 && exclude.some((r) => p % width >= r.x && p % width < r.x + r.width && Math.floor(p / width) >= r.y && Math.floor(p / width) < r.y + r.height)) continue;
    mask[p] = 1;
    changedPixels++;
  }
  return {
    width,
    height,
    sameDimensions: true,
    changedPixels,
    diffRatio: changedPixels / (width * height),
    regions: changedPixels === 0 ? [] : buildRegions(mask, width, height, minRegionArea),
  };
}

/** True when the two rectangles (page coordinates) share at least one pixel. */
export function intersects(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}
