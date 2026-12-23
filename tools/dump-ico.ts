// Dump the largest PNG frame out of an .ico so it can be inspected.
// Usage: bun run tools/dump-ico.ts <icon.ico> <out.png>

import { readFileSync, writeFileSync } from "node:fs";

const [icoPath, outPath] = process.argv.slice(2);
if (!icoPath || !outPath) {
  console.error("usage: dump-ico.ts <icon.ico> <out.png>");
  process.exit(2);
}

const buf = readFileSync(icoPath);
const reserved = buf.readUInt16LE(0);
const type = buf.readUInt16LE(2);
const count = buf.readUInt16LE(4);

console.log(`reserved=${reserved} type=${type} frames=${count}`);

let best: { size: number; bytes: Buffer } | null = null;

for (let i = 0; i < count; i++) {
  const off = 6 + i * 16;
  const w = buf[off] === 0 ? 256 : buf[off];
  const h = buf[off + 1] === 0 ? 256 : buf[off + 1];
  const bytesInRes = buf.readUInt32LE(off + 8);
  const imageOffset = buf.readUInt32LE(off + 12);
  const isPng = buf.readUInt32BE(imageOffset) === 0x89504e47;

  console.log(`  frame ${i}: ${w}x${h}  ${bytesInRes} bytes  png=${isPng}  offset=${imageOffset}`);

  if (isPng && (!best || w > best.size)) {
    best = { size: w, bytes: buf.subarray(imageOffset, imageOffset + bytesInRes) };
  }
}

if (!best) {
  console.error("no PNG frame found");
  process.exit(1);
}

writeFileSync(outPath, best.bytes);
console.log(`\nwrote ${best.size}x${best.size} frame -> ${outPath}`);
