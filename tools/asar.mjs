// Minimal read-only asar inspector. Supports: list, cat, grep.
// Usage:
//   bun tools/asar.mjs list  <app.asar> [dirPrefix]
//   bun tools/asar.mjs cat   <app.asar> <filePath>
//   bun tools/asar.mjs grep  <app.asar> <pattern> [filePrefix] [maxHits]

import { readFileSync, openSync, readSync, closeSync } from "node:fs";

const ASAR_HEADER_PROBE = 16;

function readHeader(asarPath) {
  const fd = openSync(asarPath, "r");
  try {
    const head = Buffer.alloc(ASAR_HEADER_PROBE);
    readSync(fd, head, 0, ASAR_HEADER_PROBE, 0);

    const pickleSize = head.readUInt32LE(0);
    if (pickleSize !== 4) {
      throw new Error(`Unexpected asar pickle header: ${pickleSize}`);
    }
    const jsonLen = head.readUInt32LE(12);
    if (jsonLen <= 0 || jsonLen > 64 * 1024 * 1024) {
      throw new Error(`Unreasonable asar header length: ${jsonLen}`);
    }

    const raw = Buffer.alloc(jsonLen);
    readSync(fd, raw, 0, jsonLen, ASAR_HEADER_PROBE);

    // data starts after the header, aligned to 4 bytes
    const dataStart = ASAR_HEADER_PROBE + jsonLen + ((4 - ((ASAR_HEADER_PROBE + jsonLen) % 4)) % 4);

    return { header: JSON.parse(raw.toString("utf8")), dataStart };
  } finally {
    closeSync(fd);
  }
}

function walk(node, prefix, out) {
  if (!node || typeof node !== "object") return;
  if (node.files) {
    for (const [name, child] of Object.entries(node.files)) {
      walk(child, prefix ? `${prefix}/${name}` : name, out);
    }
    return;
  }
  out.push({
    path: prefix,
    size: node.size ?? 0,
    unpacked: node.unpacked === true,
    offset: node.offset,
  });
}

function listEntries(asarPath) {
  const { header } = readHeader(asarPath);
  const out = [];
  walk(header, "", out);
  return out;
}

function readEntry(asarPath, entry) {
  if (entry.unpacked) {
    throw new Error(`${entry.path} is stored unpacked; read it from app.asar.unpacked`);
  }
  const { dataStart } = readHeader(asarPath);
  const fd = openSync(asarPath, "r");
  try {
    const buf = Buffer.alloc(entry.size);
    readSync(fd, buf, 0, entry.size, dataStart + Number(entry.offset));
    return buf;
  } finally {
    closeSync(fd);
  }
}

function findEntry(entries, path) {
  const norm = path.replace(/^\/+/, "");
  const hit = entries.find((e) => e.path === norm);
  if (!hit) throw new Error(`Entry not found: ${norm}`);
  return hit;
}

const [cmd, asarPath, ...rest] = process.argv.slice(2);
if (!cmd || !asarPath) {
  console.error("usage: asar.mjs <list|cat|grep> <app.asar> [...]");
  process.exit(2);
}

if (cmd === "list") {
  const prefix = rest[0] ?? "";
  const entries = listEntries(asarPath).filter((e) => e.path.startsWith(prefix));
  for (const e of entries) {
    console.log(`${String(e.size).padStart(10)}  ${e.unpacked ? "U" : " "}  ${e.path}`);
  }
  console.log(`\n${entries.length} entries`);
} else if (cmd === "cat") {
  const entries = listEntries(asarPath);
  const entry = findEntry(entries, rest[0]);
  process.stdout.write(readEntry(asarPath, entry));
} else if (cmd === "grep") {
  const pattern = rest[0];
  const filePrefix = rest[1] ?? "";
  const maxHits = Number(rest[2] ?? 40);
  if (!pattern) throw new Error("grep needs a pattern");
  const re = new RegExp(pattern, "g");

  const entries = listEntries(asarPath).filter(
    (e) => !e.unpacked && e.size > 0 && e.size < 32 * 1024 * 1024 && e.path.startsWith(filePrefix),
  );

  let hits = 0;
  for (const entry of entries) {
    if (!/\.(js|json|mjs|cjs|html|css|txt)$/i.test(entry.path)) continue;
    let text;
    try {
      text = readEntry(asarPath, entry).toString("utf8");
    } catch {
      continue;
    }
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      const from = Math.max(0, m.index - 160);
      const to = Math.min(text.length, m.index + 240);
      const snippet = text.slice(from, to).replace(/\s+/g, " ");
      console.log(`\n--- ${entry.path} @${m.index}\n${snippet}`);
      hits++;
      if (hits >= maxHits) {
        console.log(`\n[stopped at ${maxHits} hits]`);
        process.exit(0);
      }
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  console.log(`\n${hits} hits`);
} else {
  console.error(`unknown command: ${cmd}`);
  process.exit(2);
}
