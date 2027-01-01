import * as NodeZlib from "node:zlib";

/** A row draws it at about 20 points, so this is sharp on every screen. */
const MIN_SIDE = 64;
const MAX_SIDE = 512;
export const TOPIC_PROJECT_ICON_MAX_BYTES = 256 * 1024;

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Everything a still image needs. Text, metadata and animation frames are left out. */
const KEPT = new Set(["IHDR", "PLTE", "tRNS", "sRGB", "gAMA", "IDAT", "IEND"]);
const PALETTE = 3;
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, [PALETTE]: 1, 4: 2, 6: 4 };

export interface TopicProjectIconImage {
  readonly png: Uint8Array;
  /** A `mask` is a plain shape, drawn in the color of the text around it. */
  readonly type: "png" | "mask";
}

const refuse = (problem: string) => ({ problem });

/**
 * The still image in `bytes`, or what is wrong with it. An agent can name any file, so nothing is
 * taken on trust: every chunk is checked, and the pixels have to unpack to the size it claims.
 */
export function topicProjectIconPng(
  bytes: Uint8Array,
): TopicProjectIconImage | { readonly problem: string } {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (file.length > TOPIC_PROJECT_ICON_MAX_BYTES) return refuse("it is over 256 KB");
  if (!file.subarray(0, SIGNATURE.length).equals(SIGNATURE)) return refuse("it is not a PNG");
  const damaged = refuse("the PNG is damaged");
  const kept: Buffer[] = [SIGNATURE];
  const pixels: Buffer[] = [];
  const chunks: Record<string, Buffer> = {};
  let header: Buffer | undefined;
  let ended = false;
  for (let at = SIGNATURE.length; !ended;) {
    if (at + 12 > file.length) return damaged;
    const end = at + 12 + file.readUInt32BE(at);
    if (end > file.length) return damaged;
    const type = file.toString("latin1", at + 4, at + 8);
    const data = file.subarray(at + 8, end - 4);
    if (NodeZlib.crc32(file.subarray(at + 4, end - 4)) !== file.readUInt32BE(end - 4)) {
      return damaged;
    }
    if ((header === undefined) !== (type === "IHDR")) return damaged;
    if (type === "IHDR") {
      if (data.length !== 13) return damaged;
      header = data;
    }
    if (type === "IDAT") pixels.push(data);
    if (type === "PLTE" || type === "tRNS") chunks[type] = data;
    if (KEPT.has(type)) kept.push(file.subarray(at, end));
    ended = type === "IEND";
    at = end;
  }
  if (header === undefined) return damaged;
  const side = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  if (side !== height || side < MIN_SIDE || side > MAX_SIDE) {
    return refuse(
      `it is ${side} by ${height} pixels, not a square of ${MIN_SIDE} to ${MAX_SIDE} a side`,
    );
  }
  const type = header.readUInt8(9);
  const channels = CHANNELS[type];
  const depth = header.readUInt8(8);
  if (channels === undefined) return damaged;
  if (depth > 8) return refuse("it has more than 8 bits per channel");
  if (header.readUInt8(12) !== 0) return refuse("it is interlaced");
  const stride = Math.ceil((side * channels * depth) / 8);
  const size = side * (1 + stride);
  let rows: Buffer;
  try {
    rows = NodeZlib.inflateSync(Buffer.concat(pixels), { maxOutputLength: size });
  } catch {
    return damaged;
  }
  if (rows.length !== size) return damaged;
  const png = Buffer.concat(kept);
  if (type === 0 || type === 2) {
    return chunks.tRNS === undefined
      ? { png, type: "png" }
      : refuse("it marks one color as transparent instead of having an alpha channel");
  }
  if (depth !== 8 && type !== PALETTE) return damaged;
  undoFilters(rows, stride, Math.max(1, channels * (depth / 8)));
  const look =
    type === PALETTE
      ? lookOf(usedColors(rows, side, stride, depth, chunks), 4, 0)
      : lookOf(rows, channels, stride);
  if (look === "invisible") return refuse("nothing in it is visible");
  return { png, type: look === "shape" ? "mask" : "png" };
}

/** Works in place, on the server's main thread, so like the rest below it makes nothing per pixel. */
function undoFilters(rows: Buffer, stride: number, step: number) {
  for (let row = 0; row < rows.length; row += stride + 1) {
    const filter = rows[row]!;
    if (filter === 0) continue;
    for (let index = 0; index < stride; index += 1) {
      const at = row + 1 + index;
      const left = index < step ? 0 : rows[at - step]!;
      const up = row === 0 ? 0 : rows[at - stride - 1]!;
      if (filter === 1) rows[at]! += left;
      else if (filter === 2) rows[at]! += up;
      else if (filter === 3) rows[at]! += (left + up) >> 1;
      else
        rows[at]! += paeth(left, up, row === 0 || index < step ? 0 : rows[at - stride - 1 - step]!);
    }
  }
}

function paeth(left: number, up: number, corner: number): number {
  const toLeft = Math.abs(up - corner);
  const toUp = Math.abs(left - corner);
  const toCorner = Math.abs(left + up - corner - corner);
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}

/** The palette's colors that the image uses, as pixels with four channels. */
function usedColors(
  rows: Buffer,
  side: number,
  stride: number,
  depth: number,
  { PLTE = Buffer.alloc(0), tRNS = Buffer.alloc(0) }: Partial<Record<string, Buffer>>,
): Buffer {
  const used = new Uint8Array(256);
  for (let row = 0; row < rows.length; row += stride + 1) {
    for (let column = 0; column < side; column += 1) {
      const bit = column * depth;
      const packed = rows[row + 1 + (bit >> 3)]!;
      used[(packed >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)] = 1;
    }
  }
  const colors: number[] = [];
  for (const [index, isUsed] of used.entries()) {
    if (isUsed === 0) continue;
    const at = index * 3;
    colors.push(PLTE[at] ?? 0, PLTE[at + 1] ?? 0, PLTE[at + 2] ?? 0, tRNS[index] ?? 255);
  }
  return Buffer.from(colors);
}

/** Fainter than this is no part of what one sees. */
const FAINT = 16;

/**
 * A `shape` has gaps, and one color wherever it is visible, such as a plain logo. Rows of `stride`
 * bytes follow their filter byte, or there are none with a stride of 0.
 */
function lookOf(
  pixels: Buffer,
  channels: number,
  stride: number,
): "invisible" | "shape" | "picture" {
  const width = stride === 0 ? pixels.length : stride;
  const lead = stride === 0 ? 0 : 1;
  let first = -1;
  let hasGap = false;
  for (let row = 0; row < pixels.length; row += width + lead) {
    for (let at = row + lead; at < row + lead + width; at += channels) {
      const alpha = pixels[at + channels - 1]!;
      if (alpha < FAINT) {
        hasGap = true;
        continue;
      }
      if (first < 0) first = at;
      // The fainter a pixel, the less exact the color that programs save for it.
      const near = 8 + 255 / alpha;
      for (let part = 0; part < channels - 1; part += 1) {
        if (Math.abs(pixels[at + part]! - pixels[first + part]!) > near) return "picture";
      }
    }
  }
  if (first < 0) return "invisible";
  return hasGap ? "shape" : "picture";
}
