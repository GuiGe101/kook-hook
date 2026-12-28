// Locate the KOOK desktop client and its versioned app directories.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

export interface KookInstall {
  /** Root install dir, e.g. D:\APP\KOOK\KOOK */
  root: string;
  /** Versioned app dir, e.g. D:\APP\KOOK\KOOK\app-0.114.3 */
  appDir: string;
  /** Version string, e.g. 0.114.3 */
  version: string;
  /** resources\app.asar */
  asarPath: string;
  /** resources\app.asar.unpacked */
  unpackedDir: string;
}

const SUPPORTED_VERSIONS = ["0.114.3", "0.114.4"];

function readRegistryInstallLocation(): string | null {
  const keys = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KOOK",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KOOK",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KOOK",
  ];
  for (const key of keys) {
    try {
      const out = execFileSync("reg", ["query", key, "/v", "InstallLocation"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const m = out.match(/InstallLocation\s+REG_\w+\s+(.+?)\s*$/m);
      if (m?.[1]) return m[1].trim().replace(/\\+$/, "");
    } catch {
      // key absent; try the next one
    }
  }
  return null;
}

function candidateRoots(): string[] {
  const roots = new Set<string>();
  const fromRegistry = readRegistryInstallLocation();
  if (fromRegistry) roots.add(fromRegistry);

  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    roots.add(join(localAppData, "Programs", "KOOK"));
    roots.add(join(localAppData, "KOOK"));
  }
  const programFiles = process.env.PROGRAMFILES;
  if (programFiles) roots.add(join(programFiles, "KOOK"));
  const programFilesX86 = process.env["PROGRAMFILES(X86)"];
  if (programFilesX86) roots.add(join(programFilesX86, "KOOK"));

  return [...roots];
}

function parseVersion(dirName: string): string | null {
  const m = dirName.match(/^app-(.+)$/);
  return m?.[1] ?? null;
}

/** Compare dotted versions numerically; returns >0 when a is newer. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number(n) || 0);
  const pb = b.split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Every app-<version> directory under a KOOK install root, newest first. */
export function listAppDirs(root: string): KookInstall[] {
  if (!existsSync(root)) return [];
  const out: KookInstall[] = [];
  for (const name of readdirSync(root)) {
    const version = parseVersion(name);
    if (!version) continue;
    const appDir = join(root, name);
    const resources = join(appDir, "resources");
    const asarPath = join(resources, "app.asar");
    if (!existsSync(asarPath)) continue;
    out.push({
      root,
      appDir,
      version,
      asarPath,
      unpackedDir: join(resources, "app.asar.unpacked"),
    });
  }
  out.sort((a, b) => compareVersions(b.version, a.version));
  return out;
}

export function findKookInstall(preferredVersion?: string): KookInstall | null {
  const all: KookInstall[] = [];
  for (const root of candidateRoots()) {
    all.push(...listAppDirs(root));
  }
  if (all.length === 0) return null;
  all.sort((a, b) => compareVersions(b.version, a.version));
  if (preferredVersion) {
    const exact = all.find((i) => i.version === preferredVersion);
    if (exact) return exact;
  }
  return all[0]!;
}

export function isSupportedVersion(version: string): boolean {
  return SUPPORTED_VERSIONS.includes(version);
}

export function supportedVersions(): readonly string[] {
  return SUPPORTED_VERSIONS;
}

/** True when the client looks like the Electron build this hook targets. */
export function sanityCheck(install: KookInstall): string[] {
  const problems: string[] = [];
  if (!existsSync(install.asarPath)) problems.push("app.asar 不存在");
  const size = existsSync(install.asarPath) ? statSync(install.asarPath).size : 0;
  if (size < 10 * 1024 * 1024) problems.push(`app.asar 体积异常（${size} 字节）`);
  if (!existsSync(join(install.appDir, "KOOK.exe"))) problems.push("KOOK.exe 不存在");
  return problems;
}
