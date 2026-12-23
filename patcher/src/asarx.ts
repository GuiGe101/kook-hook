// Minimal asar reader/writer that preserves unpacked markers, links and offsets.
// Written by hand so a repack never demotes an `unpacked` entry into the archive
// (KOOK ships 533 unpacked native modules that would stop loading if we did).

import { closeSync, openSync, readSync, writeSync, ftruncateSync } from "node:fs";

const PICKLE_HEADER = 16;
const MAX_HEADER = 64 * 1024 * 1024;

export interface AsarFileNode {
  size?: number;
  offset?: string | number;
  unpacked?: boolean;
  link?: string;
  executable?: boolean;
  integrity?: unknown;
}

export interface AsarDirNode {
  files: Record<string, AsarNode>;
}

export type AsarNode = AsarFileNode | AsarDirNode;

export function isDir(node: AsarNode): node is AsarDirNode {
  return typeof (node as AsarDirNode).files === "object" && (node as AsarDirNode).files !== null;
}

export interface AsarArchive {
  header: AsarDirNode;
  dataStart: number;
}

export function readAsarHeader(asarPath: string): AsarArchive {
  const fd = openSync(asarPath, "r");
  try {
    const head = Buffer.alloc(PICKLE_HEADER);
    if (readSync(fd, head, 0, PICKLE_HEADER, 0) !== PICKLE_HEADER) {
      throw new Error("asar 文件过短，无法读取头部");
    }
    if (head.readUInt32LE(0) !== 4) {
      throw new Error(`不是有效的 asar：pickle 头为 ${head.readUInt32LE(0)}`);
    }
    const jsonLen = head.readUInt32LE(12);
    if (jsonLen <= 0 || jsonLen > MAX_HEADER) {
      throw new Error(`asar 头部长度异常：${jsonLen}`);
    }
    const raw = Buffer.alloc(jsonLen);
    if (readSync(fd, raw, 0, jsonLen, PICKLE_HEADER) !== jsonLen) {
      throw new Error("asar 头部读取不完整");
    }
    const padded = jsonLen + ((4 - (jsonLen % 4)) % 4);
    return {
      header: JSON.parse(raw.toString("utf8")) as AsarDirNode,
      dataStart: PICKLE_HEADER + padded,
    };
  } finally {
    closeSync(fd);
  }
}

/** Read one packed file's bytes out of the archive. */
export function readAsarFile(archive: AsarArchive, asarPath: string, node: AsarFileNode): Buffer {
  if (node.unpacked) throw new Error("该条目在 app.asar.unpacked 里，不在归档内");
  const size = node.size ?? 0;
  const offset = Number(node.offset ?? 0);
  const fd = openSync(asarPath, "r");
  try {
    const buf = Buffer.alloc(size);
    if (size > 0 && readSync(fd, buf, 0, size, archive.dataStart + offset) !== size) {
      throw new Error(`读取条目失败：期望 ${size} 字节`);
    }
    return buf;
  } finally {
    closeSync(fd);
  }
}

export function getNode(root: AsarDirNode, path: string): AsarNode | null {
  const parts = path.split("/").filter(Boolean);
  let cur: AsarNode = root;
  for (const part of parts) {
    if (!isDir(cur)) return null;
    const next = cur.files[part];
    if (!next) return null;
    cur = next;
  }
  return cur;
}

/** Create (or replace) a packed file entry's content in the in-memory tree. */
export function setPackedFile(
  root: AsarDirNode,
  path: string,
  content: Buffer,
  replacements: Map<AsarFileNode, Buffer>,
): void {
  const parts = path.split("/").filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) throw new Error(`非法路径：${path}`);

  let cur: AsarDirNode = root;
  for (const part of parts) {
    const next = cur.files[part];
    if (!next) {
      const created: AsarDirNode = { files: {} };
      cur.files[part] = created;
      cur = created;
    } else if (isDir(next)) {
      cur = next;
    } else {
      throw new Error(`路径冲突：${part} 是文件，不能作为目录`);
    }
  }

  const existing = cur.files[fileName];
  const node: AsarFileNode = existing && !isDir(existing) ? existing : {};
  node.size = content.length;
  node.unpacked = false;
  delete node.link;
  cur.files[fileName] = node;
  replacements.set(node, content);
}

/**
 * Rewrite the archive with the given content replacements applied.
 * Every other entry keeps its bytes. Unpacked entries stay unpacked and are
 * copied through untouched (their data lives outside the archive).
 */
export function writeAsar(
  sourceAsarPath: string,
  outAsarPath: string,
  header: AsarDirNode,
  replacements: Map<AsarFileNode, Buffer>,
): { packedFiles: number; unpackedFiles: number; totalBytes: number } {
  const source = readAsarHeader(sourceAsarPath);

  // Walk the tree in a stable order, emitting data for packed files only.
  const chunks: Buffer[] = [];
  let cursor = 0;
  let packedFiles = 0;
  let unpackedFiles = 0;

  const visit = (node: AsarNode): void => {
    if (isDir(node)) {
      for (const name of Object.keys(node.files).sort()) {
        visit(node.files[name]!);
      }
      return;
    }
    if (node.unpacked) {
      unpackedFiles++;
      // Drop any stale offset so the writer stays canonical.
      delete node.offset;
      return;
    }
    if (node.link) {
      // Symlink entries carry no payload.
      delete node.offset;
      return;
    }
    const replacement = replacements.get(node);
    const data = replacement ?? readAsarFile(source, sourceAsarPath, node);
    node.size = data.length;
    node.offset = String(cursor);
    cursor += data.length;
    chunks.push(data);
    packedFiles++;
  };

  visit(header);

  const json = Buffer.from(JSON.stringify(header), "utf8");
  const padded = json.length + ((4 - (json.length % 4)) % 4);

  const head = Buffer.alloc(PICKLE_HEADER);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);

  const padding = Buffer.alloc(padded - json.length);

  const out = openSync(outAsarPath, "w");
  try {
    writeSync(out, head, 0, head.length, 0);
    writeSync(out, json, 0, json.length, PICKLE_HEADER);
    if (padding.length > 0) {
      writeSync(out, padding, 0, padding.length, PICKLE_HEADER + json.length);
    }
    let at = PICKLE_HEADER + padded;
    for (const chunk of chunks) {
      writeSync(out, chunk, 0, chunk.length, at);
      at += chunk.length;
    }
    ftruncateSync(out, at);
  } finally {
    closeSync(out);
  }

  return { packedFiles, unpackedFiles, totalBytes: PICKLE_HEADER + padded + cursor };
}

/** Collect every packed file path in the tree (for diagnostics). */
export function collectPackedPaths(root: AsarDirNode): string[] {
  const out: string[] = [];
  const visit = (node: AsarNode, prefix: string): void => {
    if (isDir(node)) {
      for (const [name, child] of Object.entries(node.files)) {
        visit(child, prefix ? `${prefix}/${name}` : name);
      }
      return;
    }
    if (!node.unpacked && !node.link) out.push(prefix);
  };
  visit(root, "");
  return out;
}

/** Count entries flagged `unpacked: true` anywhere in the tree. */
export function countUnpacked(root: AsarDirNode): number {
  let n = 0;
  const visit = (node: AsarNode): void => {
    if (isDir(node)) {
      for (const child of Object.values(node.files)) visit(child);
      return;
    }
    if (node.unpacked === true) n++;
  };
  visit(root);
  return n;
}
