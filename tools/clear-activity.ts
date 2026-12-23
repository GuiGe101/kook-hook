// Try to recover the KOOK auth token from the client's LevelDB and clear the
// leftover activity. The token is used in memory only and never printed.
// Usage: bun run tools/clear-activity.ts [--dry]

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dry = process.argv.includes("--dry");
const leveldb = join(process.env.APPDATA ?? "", "KOOK", "Local Storage", "leveldb");

if (!existsSync(leveldb)) {
  console.error(`找不到 Local Storage: ${leveldb}`);
  process.exit(1);
}

/** Scan LevelDB files for the `authorization` key and the value next to it. */
function findToken(): string | null {
  const files = readdirSync(leveldb).filter((f) => f.endsWith(".ldb") || f.endsWith(".log"));
  for (const name of files) {
    const buf = readFileSync(join(leveldb, name));
    const text = buf.toString("latin1");
    const idx = text.indexOf("authorization");
    if (idx < 0) continue;

    // Values sit right after the key with a few control bytes between them.
    for (let pad = 1; pad <= 32; pad++) {
      const slice = text.slice(idx + "authorization".length + pad, idx + 13 + pad + 200);
      const m = slice.match(/^[\x20-\x7e]{16,300}/);
      if (!m) continue;
      const candidate = m[0].replace(/^[^A-Za-z0-9+/=_.-]+/, "").replace(/[^A-Za-z0-9+/=_.-]+$/, "");
      // KOOK tokens are long opaque strings; filter out obvious UI strings.
      if (candidate.length >= 24 && /^[A-Za-z0-9+/=_.-]+$/.test(candidate)) {
        if (/^(authorization|Bearer|undefined|null)/i.test(candidate)) continue;
        return candidate;
      }
    }
  }
  return null;
}

const token = findToken();
if (!token) {
  console.error("没有在本地存储里找到 authorization，需要走注入路线。");
  process.exit(2);
}

console.log(`token 已读取（长度 ${token.length}，不打印内容）`);

if (dry) {
  console.log("dry run：不做任何请求");
  process.exit(0);
}

const headers: Record<string, string> = {
  Authorization: token,
  "Content-Type": "application/json",
  "x-client-version": "0.114.3",
};

async function call(method: string, path: string, body?: unknown): Promise<void> {
  const res = await fetch(`https://www.kookapp.cn${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  console.log(`${method} ${path} -> ${res.status} ${text.slice(0, 160)}`);
}

// Confirm the token works before touching anything.
const me = await fetch("https://www.kookapp.cn/api/v3/user/me", { headers });
if (me.status !== 200) {
  console.log(`token 校验失败：${me.status}`);
  process.exit(3);
}
const meJson = (await me.json()) as { data?: { id?: string; username?: string } };
console.log(`token 有效：${meJson.data?.username ?? "?"} (${meJson.data?.id ?? "?"})`);

// Show what is currently attached.
const panel = await fetch(
  `https://www.kookapp.cn/api/v3/user/get-personal-panel?user_id=${meJson.data?.id}`,
  { headers },
);
const panelJson = (await panel.json()) as {
  data?: { game?: { name?: string } | null; music?: { music_name?: string } | null };
};
console.log(`当前活动：game=${panelJson.data?.game?.name ?? "无"} music=${panelJson.data?.music?.music_name ?? "无"}`);

// Clear it.
await call("PATCH", "/api/v2/games/activity/0");
await call("POST", "/api/v2/games/music-activity", {});

// Verify.
const after = await fetch(
  `https://www.kookapp.cn/api/v3/user/get-personal-panel?user_id=${meJson.data?.id}`,
  { headers },
);
const afterJson = (await after.json()) as {
  data?: { game?: { name?: string } | null; music?: { music_name?: string } | null };
};
console.log(`清除后：game=${afterJson.data?.game?.name ?? "无"} music=${afterJson.data?.music?.music_name ?? "无"}`);
