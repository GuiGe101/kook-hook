// KookHook patcher — interactive when double-clicked, scriptable from the CLI.
// Commands: status | inject | restore   (no argument opens a menu)

import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { execFileSync } from "node:child_process";
import {
  findKookInstall,
  isSupportedVersion,
  listAppDirs,
  sanityCheck,
  supportedVersions,
  type KookInstall,
} from "./kook.ts";
import {
  backupPath,
  cleanUserTraces,
  hasBackup,
  injectLoader,
  isInjected,
  restoreOriginal,
} from "./inject.ts";
import { LOADER_BASE64, LOADER_SIZE } from "./generated-loader.ts";

const loaderBuffer = Buffer.from(LOADER_BASE64, "base64");

function line(text = ""): void {
  console.log(text);
}

function fail(message: string): never {
  line(`\n  ✗ ${message}\n`);
  process.exit(1);
}

function ok(message: string): void {
  line(`  ✓ ${message}`);
}

function isKookRunning(): boolean {
  try {
    const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq KOOK.exe", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return /KOOK\.exe/i.test(out);
  } catch {
    return false;
  }
}

function requireInstall(): KookInstall {
  const install = findKookInstall();
  if (!install) {
    fail("没有找到本机的 KOOK 客户端。\n    请确认 KOOK 已正常安装。");
  }
  const problems = sanityCheck(install);
  if (problems.length > 0) {
    fail(`KOOK 安装目录看起来不完整：\n    - ${problems.join("\n    - ")}`);
  }
  return install;
}

function requireClosed(): void {
  if (isKookRunning()) {
    fail("KOOK 正在运行，文件被占用。\n    请先完全退出 KOOK（托盘图标也要退出），再重试。");
  }
}

function describe(install: KookInstall): void {
  const state = isInjected(install) ? "已注入" : "原版";
  const supported = isSupportedVersion(install.version);
  line(`  KOOK 版本    ${install.version}${supported ? "" : "  ⚠ 未验证的版本"}`);
  line(`  客户端目录   ${install.appDir}`);
  line(`  当前状态     ${state}`);
  if (hasBackup(install)) line(`  备份文件     ${backupPath(install)}`);
}

function doInject(): void {
  const install = requireInstall();
  line("\n  KOOK 客户端");
  describe(install);

  if (isInjected(install)) {
    ok("已经注入过了，无需重复操作。");
    return;
  }
  requireClosed();

  line(`\n  正在注入…（loader ${LOADER_SIZE} 字节）`);
  const result = injectLoader(install, loaderBuffer);
  ok("注入完成");
  line(`    asar      ${result.asarBefore} → ${result.asarAfter} 字节`);
  if (result.createdBackup) line(`    备份      ${backupPath(install)}`);
  line("\n  重新启动 KOOK，在 设置 → 应用设置 里就能看到「自定义状态」。");
}

function doRestore(): void {
  const install = requireInstall();
  line("\n  KOOK 客户端");
  describe(install);
  requireClosed();

  if (!hasBackup(install)) {
    if (!isInjected(install)) {
      ok("当前就是原版，没有需要还原的内容。");
      return;
    }
    fail("检测到已注入，但备份文件不见了。\n    无法自动还原，请重新安装 KOOK。");
  }

  line("\n  正在还原…");
  const result = restoreOriginal(install);
  ok("已还原为原版");
  line(`    asar      ${result.asarBytes} 字节`);
  line(`    备份      ${result.backupRemoved ? "已删除" : "删除失败，请手动删除"}`);
  const traces = cleanUserTraces();
  if (traces.length > 0) line(`    痕迹      ${traces.join(", ")}`);
  line("\n  重新启动 KOOK 即回到完全原版的状态。");
}

async function menu(): Promise<void> {
  line("");
  line("  ╔══════════════════════════════════════╗");
  line("  ║   KookHook — KOOK 自定义状态          ║");
  line("  ╚══════════════════════════════════════╝");

  const install = findKookInstall();
  if (install) {
    line("");
    describe(install);
  } else {
    line("\n  没有找到 KOOK 客户端。");
  }

  line("");
  line("  1  注入（添加「自定义状态」到设置页）");
  line("  2  还原（恢复成官方原版并清理痕迹）");
  line("  3  只看状态，不做修改");
  line("  0  退出");
  line("");

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await rl.question("  请选择 [1/2/3/0]: ")).trim();
    line("");
    switch (answer) {
      case "1":
        doInject();
        break;
      case "2":
        doRestore();
        break;
      case "3": {
        const i = requireInstall();
        line("  KOOK 客户端");
        describe(i);
        const all = listAppDirs(i.root);
        if (all.length > 1) {
          line(`  版本目录     ${all.map((x) => x.version).join(", ")}`);
        }
        line(`  支持版本     ${supportedVersions().join(", ")}`);
        line(`  运行中       ${isKookRunning() ? "是" : "否"}`);
        break;
      }
      case "0":
        break;
      default:
        line("  没有这个选项。");
    }
  } finally {
    rl.close();
  }
}

const command = process.argv[2];

if (!command) {
  await menu();
} else {
  try {
    switch (command) {
      case "status":
        doRestoreStatus();
        break;
      case "inject":
        doInject();
        break;
      case "restore":
        doRestore();
        break;
      default:
        fail(`未知命令：${command}\n    可用：status | inject | restore`);
    }
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

function doRestoreStatus(): void {
  const i = requireInstall();
  line("\n  KOOK 客户端");
  describe(i);
  const all = listAppDirs(i.root);
  if (all.length > 1) line(`  版本目录     ${all.map((x) => x.version).join(", ")}`);
  line(`  支持版本     ${supportedVersions().join(", ")}`);
  line(`  运行中       ${isKookRunning() ? "是" : "否"}`);
  line("");
}
