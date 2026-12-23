// Diagnose why the member list and the profile card disagree about activity.
// Reads only; never prints the token.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const leveldb = join(process.env.APPDATA ?? "", "KOOK", "Local Storage", "leveldb");

function findToken(): string | null {
  if (!existsSync(leveldb)) return null;
  for (const name of readdirSync(leveldb)) {
    if (!name.endsWith(".ldb") && !name.endsWith(".log")) continue;
    const text = readFileSync(join(leveldb, name)).toString("latin1");
    const idx = text.indexOf("authorization");
    if (idx < 0) continue;
    for (let pad = 1; pad <= 40; pad++) {
      const slice = text.slice(idx + 13 + pad, idx + 13 + pad + 300);
      const m = slice.match(/^[\x20-\x7e]{16,300}/);
      if (!m) continue;
      const c = m[0].replace(/^[^A-Za-z0-9+/=_.-]+/, "").replace(/[^A-Za-z0-9+/=_.-]+$/, "");
      if (c.length >= 24 && !/^(authorization|Bearer)/i.test(c)) return c;
    }
  }
  return null;
}

const token = findToken();
if (!token) {
  console.error("no token");
  process.exit(1);
}

const headers: Record<string, string> = {
  Authorization: token,
  "Content-Type": "application/json",
  "x-client-version": "0.114.3",
};

async function get(path: string): Promise<any> {
  const r = await fetch(`https://www.kookapp.cn${path}`, { headers });
  const t = await r.text();
  try {
    return { status: r.status, json: JSON.parse(t) };
  } catch {
    return { status: r.status, text: t.slice(0, 200) };
  }
}

const me = await get("/api/v3/user/me");
const meId = me.json?.data?.id;
console.log(`我：${me.json?.data?.username} (${meId})`);

// 1) profile card source
const panel = await get(`/api/v3/user/get-personal-panel?user_id=${meId}`);
console.log("\n=== 资料卡 get-personal-panel ===");
console.log(JSON.stringify(panel.json?.data?.game ?? null, null, 2));

// 2) user view (what the client asks when opening someone's card)
const view = await get(`/api/v3/user/view?target_id=${meId}&user_id=${meId}`);
console.log("\n=== user/view ===");
console.log(`status ${view.status}`);
console.log(JSON.stringify(view.json?.data?.game ?? view.json ?? null, null, 2).slice(0, 500));

// 3) member list source — the guild the user is currently in
const guilds = await get("/api/v3/guild/index?guild_id=none&type=-1");
const items = guilds.json?.data?.items ?? guilds.json?.data ?? [];
const gid = Array.isArray(items) ? items[0]?.id : null;
console.log(`\n=== 服务器 ${gid} 的成员列表 ===`);
if (gid) {
  const members = await get(`/api/v2/guilds/users-v2/${gid}?offset=0&perPage=50`);
  const list = members.json?.data?.data ?? members.json?.data?.items ?? [];
  const mine = Array.isArray(list) ? list.find((m: any) => String(m.id) === String(meId)) : null;
  console.log(`status ${members.status}, 成员数 ${Array.isArray(list) ? list.length : "?"}`);
  console.log("我的条目里的 game：");
  console.log(JSON.stringify(mine?.game ?? null, null, 2));
}

// 4) cached copy in the renderer (what the UI last received)
console.log("\n=== 客户端成员缓存 ===");
console.log("（需要渲染进程，见 check-state）");
