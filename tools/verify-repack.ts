// Verify that repacking an asar reproduces every packed file byte-for-byte.
// Usage: bun run tools/verify-repack.ts <source.asar> [workDir]

import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectPackedPaths,
  getNode,
  isDir,
  readAsarFile,
  readAsarHeader,
  writeAsar,
  type AsarFileNode,
} from "../patcher/src/asarx.ts";

const source = process.argv[2];
if (!source || !existsSync(source)) {
  console.error("usage: verify-repack.ts <source.asar> [workDir]");
  process.exit(2);
}

const work = process.argv[3] ?? join(tmpdir(), `kook-hook-verify-${process.pid}`);
mkdirSync(work, { recursive: true });

const copyPath = join(work, "source-copy.asar");
const outPath = join(work, "repacked.asar");

console.log(`source   ${source}`);
console.log(`workdir  ${work}`);

const t0 = Date.now();
copyFileSync(source, copyPath);
console.log(`copied   ${statSync(copyPath).size} bytes in ${Date.now() - t0}ms`);

const headerA = readAsarHeader(copyPath);
const paths = collectPackedPaths(headerA.header);
console.log(`entries  ${paths.length} packed`);

// Repack with no content changes at all.
const t1 = Date.now();
const before = { bytes: statSync(copyPath).size };
const result = writeAsar(copyPath, outPath, structuredClone(headerA.header), new Map());
console.log(
  `repacked ${result.packedFiles} packed / ${result.unpackedFiles} unpacked, ${result.totalBytes} bytes in ${Date.now() - t1}ms`,
);

const headerB = readAsarHeader(outPath);
const pathsB = collectPackedPaths(headerB.header);

let mismatched = 0;
let missing = 0;
const problems: string[] = [];

for (const p of paths) {
  const nodeA = getNode(headerA.header, p);
  const nodeB = getNode(headerB.header, p);
  if (!nodeA || isDir(nodeA)) continue;
  if (!nodeB || isDir(nodeB)) {
    missing++;
    if (problems.length < 10) problems.push(`missing in repack: ${p}`);
    continue;
  }
  const a = readAsarFile(headerA, copyPath, nodeA as AsarFileNode);
  const b = readAsarFile(headerB, outPath, nodeB as AsarFileNode);
  if (a.length !== b.length || !a.equals(b)) {
    mismatched++;
    if (problems.length < 10) problems.push(`mismatch: ${p} (${a.length} vs ${b.length})`);
  }
}

// Confirm nothing was silently demoted from unpacked to packed.
const unpackedA = countUnpacked(headerA.header);
const unpackedB = countUnpacked(headerB.header);

function countUnpacked(node: ReturnType<typeof readAsarHeader>["header"]): number {
  let n = 0;
  const visit = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    const rec = v as Record<string, unknown>;
    if (typeof rec.files === "object" && rec.files) {
      for (const child of Object.values(rec.files as Record<string, unknown>)) visit(child);
      return;
    }
    if (rec.unpacked === true) n++;
  };
  visit(node);
  return n;
}

console.log(`\npacked paths   ${paths.length} → ${pathsB.length}`);
console.log(`unpacked       ${unpackedA} → ${unpackedB}`);
console.log(`size           ${before.bytes} → ${statSync(outPath).size} bytes`);
console.log(`mismatched     ${mismatched}`);
console.log(`missing        ${missing}`);

if (problems.length > 0) {
  console.log("\nfirst problems:");
  for (const p of problems) console.log(`  - ${p}`);
}

const failed = mismatched > 0 || missing > 0 || unpackedA !== unpackedB || paths.length !== pathsB.length;
if (failed) {
  console.log("\nVERDICT: FAIL");
  console.log(`artifacts kept in ${work}`);
  process.exit(1);
}

console.log("\nVERDICT: PASS — repack is byte-identical for every packed file");
rmSync(work, { recursive: true, force: true });
