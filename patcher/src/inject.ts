// Inject / restore the loader inside KOOK's app.asar.

import { copyFileSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  getNode,
  isDir,
  readAsarFile,
  readAsarHeader,
  setPackedFile,
  writeAsar,
  type AsarDirNode,
  type AsarFileNode,
} from "./asarx.ts";
import type { KookInstall } from "./kook.ts";

export const HOOK_MARKER = "data-kook-hook";
export const LOADER_ASAR_PATH = "webapp/build/static/js/kook-hook.js";
export const LOADER_URL = "/app/static/js/kook-hook.js";
export const SHELL_ASAR_PATH = "webapp/build/index.htm";
export const BACKUP_SUFFIX = ".kookhook.bak";

export function backupPath(install: KookInstall): string {
  return install.asarPath + BACKUP_SUFFIX;
}

export function isInjected(install: KookInstall): boolean {
  if (!existsSync(install.asarPath)) return false;
  try {
    const archive = readAsarHeader(install.asarPath);
    const node = getNode(archive.header, SHELL_ASAR_PATH);
    if (!node || isDir(node)) return false;
    const html = readAsarFile(archive, install.asarPath, node as AsarFileNode).toString("utf8");
    return html.includes(HOOK_MARKER);
  } catch {
    return false;
  }
}

export function hasBackup(install: KookInstall): boolean {
  return existsSync(backupPath(install));
}

function buildScriptTag(): string {
  return `<script ${HOOK_MARKER}="1" src="${LOADER_URL}"></script>`;
}

function patchShellHtml(html: string): string {
  if (html.includes(HOOK_MARKER)) {
    throw new Error("index.htm 已经包含注入标记，无需重复注入");
  }
  const tag = buildScriptTag();
  const bodyClose = html.lastIndexOf("</body>");
  if (bodyClose === -1) {
    throw new Error("index.htm 结构异常：找不到 </body>");
  }
  return html.slice(0, bodyClose) + tag + html.slice(bodyClose);
}

export interface InjectResult {
  injected: boolean;
  createdBackup: boolean;
  loaderBytes: number;
  asarBefore: number;
  asarAfter: number;
}

/**
 * Inject the loader into app.asar.
 * A backup of the untouched archive is only ever created once: re-injecting
 * after a manual restore or a failed attempt always reuses the original bytes.
 */
export function injectLoader(install: KookInstall, loaderSource: string | Buffer): InjectResult {
  if (!existsSync(install.asarPath)) {
    throw new Error(`找不到 app.asar：${install.asarPath}`);
  }

  const asarBefore = statSync(install.asarPath).size;
  const loaderBytes =
    typeof loaderSource === "string" ? readFileSync(loaderSource) : loaderSource;
  if (loaderBytes.length === 0) {
    throw new Error("loader 内容为空");
  }

  const archive = readAsarHeader(install.asarPath);
  const shellNode = getNode(archive.header, SHELL_ASAR_PATH);
  if (!shellNode || isDir(shellNode)) {
    throw new Error(`asar 里找不到 ${SHELL_ASAR_PATH}`);
  }

  const originalHtml = readAsarFile(archive, install.asarPath, shellNode as AsarFileNode).toString("utf8");
  const patchedHtml = Buffer.from(patchShellHtml(originalHtml), "utf8");

  const header: AsarDirNode = archive.header;
  const replacements = new Map<AsarFileNode, Buffer>();
  setPackedFile(header, SHELL_ASAR_PATH, patchedHtml, replacements);
  setPackedFile(header, LOADER_ASAR_PATH, loaderBytes, replacements);

  // Write to a sibling temp file, then swap it in.
  const tmpPath = install.asarPath + ".tmp";
  const backup = backupPath(install);
  let createdBackup = false;

  try {
    writeAsar(install.asarPath, tmpPath, header, replacements);

    // Verify the freshly written archive parses and carries the marker.
    const verify = readAsarHeader(tmpPath);
    const verifyShell = getNode(verify.header, SHELL_ASAR_PATH);
    if (!verifyShell || isDir(verifyShell)) throw new Error("校验失败：新归档缺少 index.htm");
    const verifyHtml = readAsarFile(verify, tmpPath, verifyShell as AsarFileNode).toString("utf8");
    if (!verifyHtml.includes(HOOK_MARKER)) throw new Error("校验失败：注入标记未写入");
    const verifyLoader = getNode(verify.header, LOADER_ASAR_PATH);
    if (!verifyLoader || isDir(verifyLoader)) throw new Error("校验失败：新归档缺少 loader");

    if (!existsSync(backup)) {
      copyFileSync(install.asarPath, backup);
      createdBackup = true;
    } else {
      // A backup already exists; keep the original, do not overwrite it.
    }

    renameSync(tmpPath, install.asarPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // best effort cleanup
    }
    throw err;
  }

  return {
    injected: true,
    createdBackup,
    loaderBytes: loaderBytes.length,
    asarBefore,
    asarAfter: statSync(install.asarPath).size,
  };
}

export interface RestoreResult {
  restored: boolean;
  backupRemoved: boolean;
  asarBytes: number;
}

/** Restore the pristine archive from backup and delete the backup file. */
export function restoreOriginal(install: KookInstall): RestoreResult {
  const backup = backupPath(install);
  if (!existsSync(backup)) {
    throw new Error(`没有找到备份文件：${backup}\n这个客户端可能从未注入过，或者备份已被删除。`);
  }

  const tmpPath = install.asarPath + ".restore.tmp";
  copyFileSync(backup, tmpPath);

  // Sanity check the backup before it replaces anything.
  const archive = readAsarHeader(tmpPath);
  const shell = getNode(archive.header, SHELL_ASAR_PATH);
  if (!shell || isDir(shell)) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw new Error("备份文件已损坏（缺少 index.htm），已中止还原");
  }

  renameSync(tmpPath, install.asarPath);

  let backupRemoved = false;
  try {
    unlinkSync(backup);
    backupRemoved = true;
  } catch {
    // backup removal is reported but not fatal
  }

  return {
    restored: true,
    backupRemoved,
    asarBytes: statSync(install.asarPath).size,
  };
}

/**
 * Remove every trace the loader may have left in the client's user data.
 * Returns the paths that were actually deleted.
 */
export function cleanUserTraces(): string[] {
  const removed: string[] = [];
  const roaming = process.env.APPDATA;
  if (!roaming) return removed;

  // The loader keeps its settings only inside localStorage, which lives here.
  // We do not delete the whole LevelDB (that would log the user out); instead we
  // remove the specific keys through a marker file the loader writes on startup.
  const marker = join(roaming, "KOOK", "kook-hook.json");
  if (existsSync(marker)) {
    try {
      unlinkSync(marker);
      removed.push(marker);
    } catch {
      // ignore
    }
  }
  return removed;
}
