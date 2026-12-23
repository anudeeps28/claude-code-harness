// Reads a PNG (8 bits per channel, RGB or RGBA, not interlaced, which is what a screenshot is) and counts
// its colours, so a blank picture of the right size is told apart from a drawn one.
import zlib from 'node:zlib';

export interface Picture { readonly width: number; readonly height: number; readonly colours: number }

export function readPng(data: Buffer): Picture {
  if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG file');
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const [depth, type, interlace] = [data[24], data[25], data[28]];
  if (depth !== 8 || (type !== 2 && type !== 6) || interlace !== 0) {
    throw new Error(`cannot read this PNG: depth ${depth}, colour type ${type}, interlace ${interlace}`);
  }
  const chunks: Buffer[] = [];
  for (let at = 8; at < data.length; at += data.readUInt32BE(at) + 12) {
    if (data.toString('ascii', at + 4, at + 8) === 'IDAT') chunks.push(data.subarray(at + 8, at + 8 + data.readUInt32BE(at)));
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const step = type === 6 ? 4 : 3;
  const stride = width * step;
  const colours = new Set<string>();
  let above = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start];
    const row = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const left = i >= step ? row[i - step]! : 0;
      const up = above[i]!;
      const upLeft = i >= step ? above[i - step]! : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        add = a <= b && a <= c ? left : b <= c ? up : upLeft;
      }
      row[i] = (row[i]! + add) & 0xff;
    }
    for (let i = 0; i < stride; i += step) colours.add(row.toString('hex', i, i + 3));
    above = row;
  }
  return { width, height, colours: colours.size };
}
