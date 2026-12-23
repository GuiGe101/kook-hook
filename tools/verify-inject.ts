// Verify a full injection against a copy of a real archive: only the shell HTML
// may change and the loader must be written verbatim; every other packed file
// stays byte-identical and no unpacked entry may be demoted.
// Usage: bun run tools/verify-inject.ts <app.asar> <loader.js> [workDir]

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectPackedPaths,
  countUnpacked,
  getNode,
  isDir,
  readAsarFile,
  readAsarHeader,
  type AsarFileNode,
} from "../patcher/src/asarx.ts";
import { HOOK_MARKER, LOADER_ASAR_PATH, SHELL_ASAR_PATH, injectLoader } from "../patcher/src/inject.ts";
import type { KookInstall } from "../patcher/src/kook.ts";

const [asarArg, loaderArg, workArg] = process.argv.slice(2);
if (!asarArg || !loaderArg || !existsSync(asarArg) || !existsSync(loaderArg)) {
  console.error("usage: verify-inject.ts <app.asar> <loader.js> [workDir]");
  process.exit(2);
}

const work = workArg ?? join(tmpdir(), `kook-hook-inject-${process.pid}`);
mkdirSync(work, { recursive: true });

const pristine = join(work, "app.asar.orig");
const target = join(work, "app.asar");
copyFileSync(asarArg, pristine);
copyFileSync(asarArg, target);
console.log(`工作副本 ${work}`);

const orig = readAsarHeader(pristine);
const pathsBefore = collectPackedPaths(orig.header);
const unpackedBefore = countUnpacked(orig.header);

const fake: KookInstall = {
  root: work,
  appDir: work,
  version: "test",
  asarPath: target,
  unpackedDir: join(work, "app.asar.unpacked"),
};

const result = injectLoader(fake, loaderArg);
console.log(`\n注入  asar ${result.asarBefore} → ${result.asarAfter} 字节，loader ${result.loaderBytes} 字节`);

const after = readAsarHeader(target);
const pathsAfter = collectPackedPaths(after.header);

let changed = 0;
let missing = 0;
const changedPaths: string[] = [];

for (const p of pathsBefore) {
  const a = getNode(orig.header, p);
  const b = getNode(after.header, p);
  if (!a || isDir(a)) continue;
  if (!b || isDir(b)) {
    missing++;
    console.log(`  ✗ 丢失：${p}`);
    continue;
  }
  const bufA = readAsarFile(orig, pristine, a as AsarFileNode);
  const bufB = readAsarFile(after, target, b as AsarFileNode);
  if (!bufA.equals(bufB)) {
    changed++;
    changedPaths.push(p);
  }
}

const loaderNode = getNode(after.header, LOADER_ASAR_PATH);
const loaderBuf =
  loaderNode && !isDir(loaderNode) ? readAsarFile(after, target, loaderNode as AsarFileNode) : null;
const wantLoader = readFileSync(loaderArg);

const shellNode = getNode(after.header, SHELL_ASAR_PATH);
const shellHtml =
  shellNode && !isDir(shellNode)
    ? readAsarFile(after, target, shellNode as AsarFileNode).toString("utf8")
    : "";

const unpackedAfter = countUnpacked(after.header);

console.log(`packed   ${pathsBefore.length} → ${pathsAfter.length} (+${pathsAfter.length - pathsBefore.length})`);
console.log(`unpacked ${unpackedBefore} → ${unpackedAfter}`);
console.log(`变化文件 ${changed}：${changedPaths.join(", ") || "-"}`);
console.log(`丢失     ${missing}`);
console.log(`loader   ${loaderBuf ? (loaderBuf.equals(wantLoader) ? "写入并校验一致" : "内容不一致!") : "缺失!"}`);
console.log(`标记     ${shellHtml.includes(HOOK_MARKER) ? "index.htm 已带注入标记" : "缺少标记!"}`);

const unexpected = changedPaths.filter((p) => p !== SHELL_ASAR_PATH);
const failed =
  missing > 0 ||
  unexpected.length > 0 ||
  unpackedBefore !== unpackedAfter ||
  !loaderBuf ||
  !loaderBuf.equals(wantLoader) ||
  !shellHtml.includes(HOOK_MARKER);

if (failed) {
  console.log("\nVERDICT: FAIL");
  console.log(`artifacts kept in ${work}`);
  process.exit(1);
}

console.log("\nVERDICT: PASS — 只有 index.htm 变化，loader 校验一致，unpacked 全部保留");
rmSync(work, { recursive: true, force: true });
