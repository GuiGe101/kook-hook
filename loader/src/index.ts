// KookHook — custom status for the KOOK desktop client.
// Adds a "自定义状态" entry under 设置 → 应用设置 and reports the chosen
// game/music activity through the client's own credentials.

const LOG_PREFIX = "[kook-hook]";
const NAV_ID = "kookhook-nav-item";
const PAGE_ID = "kookhook-page";
const STATE_KEY = "kookhook.state.v1";
const API_BASE = "https://www.kookapp.cn";
const PROBE_URL = "http://127.0.0.1:59777/probe";

// Control channel used by the patcher during a restore. The patcher listens
// here, asks us to clear the account activity, and records that we did it.
const CONTROL_BASE = "http://127.0.0.1:59778";
const CONTROL_POLL_MS = 4000;

// ---------- state ----------

interface HookState {
  enabled: boolean;
  gameOn: boolean;
  musicOn: boolean;
  /** "custom" = free-typed name (no icon); "library" = a game from KOOK's catalogue (has icon) */
  gameMode: "custom" | "library";
  gameName: string;
  libraryGameId: number;
  musicTitle: string;
  musicArtist: string;
  musicSoftware: "cloudmusic" | "qqmusic" | "kugou";
  /** game_id returned by the server for the current game name */
  gameId: number;
}

const DEFAULT_STATE: HookState = {
  enabled: false,
  gameOn: true,
  musicOn: true,
  gameMode: "custom",
  gameName: "",
  libraryGameId: 0,
  musicTitle: "",
  musicArtist: "",
  musicSoftware: "qqmusic",
  gameId: 0,
};

function loadState(): HookState {
  try {
    const raw = window.localStorage.getItem(STATE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<HookState>;
    return { ...DEFAULT_STATE, ...parsed };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

let state: HookState = loadState();
/** What we last successfully published, to avoid redundant requests. */
let published: { gameId: number; music: string } = { gameId: 0, music: "" };

function saveState(): void {
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // storage may be full or blocked; the panel still works for this session
  }
}

// ---------- diagnostics ----------

function log(...parts: unknown[]): void {
  const original = (window.console as unknown as { _log?: (...a: unknown[]) => void })._log;
  const line = `${LOG_PREFIX} ${parts.map((p) => (typeof p === "string" ? p : safeJson(p))).join(" ")}`;
  if (original) original.call(window.console, line);
  else console.info(line);
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function reportError(where: string, err: unknown): void {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  log(`error@${where}`, detail);
  void fetch(PROBE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: safeJson({ kind: "kookhook-error", where, detail, at: Date.now() }),
  }).catch(() => {});
}

// ---------- credentials ----------

function authToken(): string | null {
  const raw =
    window.localStorage.getItem("authorization") ?? window.sessionStorage.getItem("authorization");
  if (!raw) return null;
  // Stored value may be a bare token or a JSON-quoted string.
  const trimmed = raw.trim().replace(/^"|"$/g, "");
  return trimmed.length > 0 ? trimmed : null;
}

function sessionId(): string | null {
  const sock = (window as unknown as { kaiheiSocket?: { session?: { sessionId?: string } } })
    .kaiheiSocket;
  const id = sock?.session?.sessionId;
  return id && id.length > 0 ? id : null;
}

interface KookResponse {
  code?: number;
  message?: string;
  data?: unknown;
}

async function kookFetch(
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
): Promise<KookResponse> {
  const token = authToken();
  if (!token) throw new Error("未找到登录凭据，请重新登录 KOOK");

  const headers: Record<string, string> = {
    Authorization: token,
    "Content-Type": "application/json",
    "x-client-version": "0.114.4",
    // Marks KookHook's own calls so the music guard lets them through.
    "x-kookhook-internal": "1",
  };
  const sid = sessionId();
  if (sid) headers["x-client-sessionid"] = sid;

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    // 偶发挂起的请求不能把整个上报流程锁死：到点中止并报错。
    signal: AbortSignal.timeout(12000),
  });

  const text = await res.text();

  // Several v2 endpoints answer 204 with an empty body; that is success.
  if (text.trim().length === 0) {
    return { code: 0, data: null };
  }

  let parsed: KookResponse;
  try {
    parsed = JSON.parse(text) as KookResponse;
  } catch {
    throw new Error(`接口返回非 JSON（${res.status}）：${text.slice(0, 120)}`);
  }

  // Most v3 endpoints wrap payloads as {code,data}; several v2 ones return the
  // object itself. Only treat a numeric non-zero code as a failure.
  if (typeof parsed.code === "number" && parsed.code !== 0) {
    throw new Error(parsed.message || `接口错误 code=${parsed.code}`);
  }

  // Normalise: expose the payload under `.data` either way.
  if (!("data" in parsed) || parsed.data === undefined) {
    return { code: 0, data: parsed };
  }
  return parsed;
}

// ---------- publishing ----------

interface CatalogGame {
  id: number;
  name: string;
  icon: string;
}

/** KOOK's own game catalogue, used as the icon library. */
let catalog: CatalogGame[] = [];
let catalogLoading = false;
let catalogLoaded = false;
/** Set when the catalogue request failed, so we stop retrying and never loop. */
let catalogError = "";

async function loadCatalog(force = false): Promise<void> {
  if (catalogLoading) return;
  if (catalogLoaded && !force) return;
  // A failed request must not start a retry loop: renderPage() calls this on
  // every render, and a rejected request that resolves anyway would re-render
  // forever and hang the settings page.
  if (catalogError && !force) return;
  catalogLoading = true;
  try {
    const res = await kookFetch("GET", "/api/v2/games");
    const raw = res.data;
    const list: unknown[] = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { items?: unknown[] })?.items)
        ? ((raw as { items: unknown[] }).items)
        : [];
    catalog = [];
    for (const item of list) {
      const g = item as { id?: number; name?: string; icon?: string; type?: number };
      if (typeof g?.id !== "number" || !g?.name) continue;
      catalog.push({ id: g.id, name: g.name.trim(), icon: g.icon ?? "" });
    }
    // Official entries first (they carry icons), then alphabetical.
    catalog.sort((a, b) => {
      const ai = a.icon ? 0 : 1;
      const bi = b.icon ? 0 : 1;
      if (ai !== bi) return ai - bi;
      return a.name.localeCompare(b.name, "zh-CN");
    });
    catalogLoaded = true;
    catalogError = "";
    log("catalog loaded", { total: catalog.length, withIcon: catalog.filter((g) => g.icon).length });
  } catch (err) {
    catalogError = err instanceof Error ? err.message : String(err);
    reportError("loadCatalog", err);
  } finally {
    catalogLoading = false;
  }
}

/** Create (or reuse) a custom game entry and return its server id. */
async function ensureGameId(name: string): Promise<number> {
  if (state.gameId > 0) return state.gameId;

  const res = await kookFetch("POST", "/api/v2/games", {
    name,
    // Leave this empty on purpose. KOOK matches running processes against this
    // field, so a fixed "kookhook" made every KookHook.exe launch look like
    // this game — even with the master switch off and nothing published.
    process_name: "",
    start_time: Math.floor(Date.now() / 1000),
  });
  const data = res.data as { id?: number } | undefined;
  const id = typeof data?.id === "number" ? data.id : Number(data?.id ?? 0);
  if (!id) throw new Error("创建自定义游戏失败：响应里没有 id");
  state.gameId = id;
  saveState();
  log("game created", id);
  return id;
}

async function publishGame(): Promise<void> {
  if (!state.enabled || !state.gameOn) return;

  // Library mode uses KOOK's own game id, which already carries an icon.
  // Custom mode creates an entry; those cannot carry a custom icon.
  let id: number;
  if (state.gameMode === "library" && state.libraryGameId > 0) {
    id = state.libraryGameId;
  } else {
    const name = state.gameName.trim();
    if (!name) return;
    id = await ensureGameId(name);
  }

  if (published.gameId === id) return;

  await kookFetch("PATCH", `/api/v2/games/activity/${id}`);
  published.gameId = id;
  log("game published", { id, mode: state.gameMode });
}

const INTERNAL_HEADER = "x-kookhook-internal";

/** True while KookHook owns「正在听」, i.e. the master switch and a title are set. */
function musicTakeover(): boolean {
  return Boolean(state.enabled && state.musicOn && state.musicTitle.trim());
}

/** Set while KookHook itself dispatches, so the guard lets its own writes through. */
let internalDispatch = false;

/**
 * KOOK 界面上的「正在听」读的是本地 userInfo.music，不是接口返回的数据。
 * KOOK 自己识别音乐时也是两步一起做：dispatch 本地状态 + 上报接口。
 * 只调接口的话，服务器那边可能有值，自己的客户端却一直显示不出来。
 */
function syncLocalMusic(
  music: { software: string; singer: string; music_name: string } | null,
): void {
  try {
    const store = (window as unknown as { reduxStore?: { dispatch?: (action: unknown) => void } })
      .reduxStore;
    if (!store?.dispatch) return;
    internalDispatch = true;
    try {
      store.dispatch({ type: "CHANGE_USERINFO", payload: { music } });
    } finally {
      internalDispatch = false;
    }
  } catch (err) {
    reportError("syncLocalMusic", err);
  }
}

/**
 * 播放器切歌时 KOOK 会自己 dispatch 本地状态、并 POST music-activity，
 * 把用户手填的「正在听」顶掉。接管期间这两条路都要挡住：
 * 本地那半条直接丢弃，网络那半条拦下来。KookHook 自己的请求带
 * x-kookhook-internal 头，照常放行。
 */
function installMusicGuard(): void {
  try {
    const store = (window as unknown as {
      reduxStore?: { dispatch?: (action: unknown) => unknown; __kookhookGuard?: boolean };
    }).reduxStore;

    if (store?.dispatch && !store.__kookhookGuard) {
      const originalDispatch = store.dispatch.bind(store);
      store.dispatch = (action: unknown) => {
        const a = action as { type?: string; payload?: Record<string, unknown> } | null;
        if (
          !internalDispatch &&
          musicTakeover() &&
          a?.type === "CHANGE_USERINFO" &&
          a.payload &&
          typeof a.payload === "object" &&
          "music" in a.payload
        ) {
          return action;
        }
        return originalDispatch(action);
      };
      store.__kookhookGuard = true;
    }

    const originalFetch = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (musicTakeover() && String(url).includes("/api/v2/games/music-activity")) {
          const headers = new Headers(init?.headers);
          if (!headers.has(INTERNAL_HEADER)) {
            return Promise.resolve(new Response(null, { status: 204 }));
          }
        }
      } catch {
        // fall through to the real fetch
      }
      return originalFetch(input as RequestInfo, init);
    }) as typeof window.fetch;
  } catch (err) {
    reportError("installMusicGuard", err);
  }
}

async function publishMusic(): Promise<void> {
  if (!state.enabled || !state.musicOn) return;
  const title = state.musicTitle.trim();
  const artist = state.musicArtist.trim() || "未知歌手";
  if (!title) return;

  const key = `${state.musicSoftware}|${artist}|${title}`;
  if (published.music === key) return;

  await kookFetch("POST", "/api/v2/games/music-activity", {
    software: state.musicSoftware,
    singer: artist,
    music_name: title,
  });
  syncLocalMusic({
    software: state.musicSoftware,
    singer: artist,
    music_name: title,
  });
  published.music = key;
  log("music published", { key });
}

/** Push whatever is currently configured. Safe to call repeatedly. */
async function publishAll(force = false): Promise<void> {
  if (force) {
    published = { gameId: 0, music: "" };
  }
  if (!state.enabled) {
    await clearAll();
    return;
  }
  try {
    await publishGame();
  } catch (err) {
    reportError("publishGame", err);
  }
  try {
    await publishMusic();
  } catch (err) {
    reportError("publishMusic", err);
  }
}

/** Drop any activity we previously set. */
async function clearAll(): Promise<void> {
  // Always send the clear: `published` only tracks what this page session sent,
  // and a fresh page load starts empty even though the server still holds a state.
  try {
    await kookFetch("PATCH", "/api/v2/games/activity/0");
    log("game cleared");
  } catch (err) {
    reportError("clearGame", err);
  }
  published.gameId = 0;

  try {
    await kookFetch("POST", "/api/v2/games/music-activity", {});
    log("music cleared");
  } catch (err) {
    reportError("clearMusic", err);
  }
  syncLocalMusic(null);
  published.music = "";
}

// ---------- styling helpers ----------

const STYLE_ID = "kookhook-styles";

function injectStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = `
.kookhook-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid var(--color-line-secondary, rgba(128,128,128,.18));}
.kookhook-row:last-child{border-bottom:none;}
.kookhook-row-label{font-size:14px;color:var(--color-text-primary, inherit);line-height:1.5;}
.kookhook-row-desc{font-size:12px;color:var(--color-text-tertiary, #8a8f99);margin-top:4px;line-height:1.5;}
.kookhook-field{display:flex;flex-direction:column;gap:8px;padding:14px 0;border-bottom:1px solid var(--color-line-secondary, rgba(128,128,128,.18));}
.kookhook-field:last-child{border-bottom:none;}
.kookhook-input,.kookhook-select{box-sizing:border-box;height:34px;padding:0 10px;border-radius:6px;font-size:13px;color:var(--color-text-primary, inherit);background:var(--color-bg-setting-sunken, rgba(128,128,128,.10));border:1px solid var(--color-line-secondary, rgba(128,128,128,.22));outline:none;font-family:inherit;}
.kookhook-input:focus,.kookhook-select:focus{border-color:var(--color-text-link, #46a5f7);}
.kookhook-input:disabled,.kookhook-select:disabled{opacity:.45;cursor:not-allowed;}
.kookhook-select{appearance:none;-webkit-appearance:none;padding-right:28px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 14px) 14px,calc(100% - 9px) 14px;background-size:5px 5px;background-repeat:no-repeat;}
.kookhook-inline{display:flex;gap:10px;align-items:center;}
.kookhook-hint{font-size:12px;color:var(--color-text-tertiary, #8a8f99);}
.kookhook-actions{display:flex;gap:10px;padding-top:16px;}
.kookhook-disabled{opacity:.45;}
.kookhook-status{font-size:12px;padding:3px 8px;border-radius:4px;background:var(--color-bg-setting-sunken, rgba(128,128,128,.14));color:var(--color-text-secondary, #b6bcc6);}
`;
  document.head.appendChild(el);
}

/** Switch that mirrors KOOK's own look using the same theme variables. */
function createSwitch(checked: boolean, disabled: boolean, onChange: (v: boolean) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.setAttribute(
    "style",
    [
      "width:36px",
      "height:20px",
      "border-radius:10px",
      "position:relative",
      "flex:0 0 auto",
      "transition:background .18s ease",
      `background:${checked ? "var(--color-text-link,#46a5f7)" : "var(--color-bg-setting-sunken,rgba(128,128,128,.35))"}`,
      disabled ? "opacity:.45;cursor:not-allowed" : "cursor:pointer",
    ].join(";"),
  );
  const knob = document.createElement("div");
  knob.setAttribute(
    "style",
    [
      "width:16px",
      "height:16px",
      "border-radius:50%",
      "background:#fff",
      "position:absolute",
      "top:2px",
      `left:${checked ? "18px" : "2px"}`,
      "transition:left .18s ease",
      "box-shadow:0 1px 2px rgba(0,0,0,.25)",
    ].join(";"),
  );
  wrap.appendChild(knob);
  if (!disabled) {
    wrap.addEventListener("click", () => onChange(!checked));
  }
  return wrap;
}

function disabledSwitch(disabled: boolean): HTMLElement {
  const el = createSwitch(false, true, () => {});
  if (disabled) el.style.opacity = "0.35";
  return el;
}

/** A row with a label on the left and a control on the right. */
function makeRow(label: string, desc: string, control: HTMLElement): HTMLElement {
  const row = document.createElement("div");
  row.className = "kookhook-row";
  const text = document.createElement("div");
  const l = document.createElement("div");
  l.className = "kookhook-row-label";
  l.textContent = label;
  text.appendChild(l);
  if (desc) {
    const d = document.createElement("div");
    d.className = "kookhook-row-desc";
    d.textContent = desc;
    text.appendChild(d);
  }
  row.appendChild(text);
  row.appendChild(control);
  return row;
}

function makeField(label: string, desc: string, control: HTMLElement): HTMLElement {
  const field = document.createElement("div");
  field.className = "kookhook-field";
  const l = document.createElement("div");
  l.className = "kookhook-row-label";
  l.textContent = label;
  field.appendChild(l);
  if (desc) {
    const d = document.createElement("div");
    d.className = "kookhook-row-desc";
    d.textContent = desc;
    field.appendChild(d);
  }
  field.appendChild(control);
  return field;
}

function makePanel(title: string): HTMLElement {
  const panel = document.createElement("div");
  panel.className = "user-setting-mf-panel";
  const head = document.createElement("div");
  head.className = "user-setting-mf-panel-header";
  const left = document.createElement("div");
  left.className = "user-setting-mf-panel-header-left";
  const t = document.createElement("div");
  t.className = "user-setting-mf-panel-title";
  t.textContent = title;
  left.appendChild(t);
  head.appendChild(left);
  panel.appendChild(head);
  return panel;
}

// ---------- the settings page ----------

function renderPage(): HTMLElement {
  const page = document.createElement("div");
  page.id = PAGE_ID;
  page.className = "user-setting-mf-page";

  const header = document.createElement("div");
  header.className = "user-setting-mf-page-header";
  const title = document.createElement("div");
  title.className = "user-setting-mf-page-title";
  title.textContent = "自定义状态";
  header.appendChild(title);
  page.appendChild(header);

  // --- master switch ---
  const general = makePanel("总开关");
  general.appendChild(
    makeRow(
      "自定义状态",
      "打开后由本功能接管「正在玩 / 正在听」，关闭则回到 KOOK 官方识别。",
      createSwitch(state.enabled, false, (v) => {
        state.enabled = v;
        saveState();
        void publishAll();
        rerender();
      }),
    ),
  );
  page.appendChild(general);

  // --- playing ---
  const gamePanel = makePanel("正在玩");
  const gameDisabled = !state.enabled;

  gamePanel.appendChild(
    makeRow(
      "显示正在玩",
      gameDisabled ? "请先打开总开关" : "",
      createSwitch(state.gameOn, gameDisabled, (v) => {
        state.gameOn = v;
        saveState();
        if (!v && published.gameId > 0) {
          void kookFetch("PATCH", "/api/v2/games/activity/0")
            .then(() => {
              published.gameId = 0;
              log("game cleared by switch");
            })
            .catch((e) => reportError("clearGameSwitch", e));
        } else {
          void publishAll();
        }
        rerender();
      }),
    ),
  );

  // --- source mode ---
  const modeSelect = document.createElement("select");
  modeSelect.className = "kookhook-select";
  modeSelect.disabled = gameDisabled || !state.gameOn;
  for (const [value, label] of [
    ["custom", "自定义名称（无图标）"],
    ["library", "从 KOOK 游戏库选择（带图标）"],
  ] as const) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    modeSelect.appendChild(o);
  }
  modeSelect.value = state.gameMode;
  modeSelect.addEventListener("change", () => {
    state.gameMode = modeSelect.value as HookState["gameMode"];
    state.gameId = 0;
    saveState();
    rerender();
  });
  gamePanel.appendChild(
    makeField("显示方式", "KOOK 不允许给自定义条目设置图标，想要图标就用游戏库里的条目", modeSelect),
  );

  if (state.gameMode === "custom") {
    const nameInput = document.createElement("input");
    nameInput.className = "kookhook-input";
    nameInput.maxLength = 10;
    nameInput.placeholder = "最多 10 个字";
    nameInput.value = state.gameName;
    nameInput.disabled = gameDisabled || !state.gameOn;
    nameInput.addEventListener("input", () => {
      state.gameName = nameInput.value.slice(0, 10);
      state.gameId = 0; // a new name needs a new server entry
      saveState();
      counter.textContent = `${state.gameName.length}/10`;
    });

    const counter = document.createElement("div");
    counter.className = "kookhook-hint";
    counter.textContent = `${state.gameName.length}/10`;

    const nameWrap = document.createElement("div");
    nameWrap.style.display = "flex";
    nameWrap.style.flexDirection = "column";
    nameWrap.style.gap = "6px";
    nameWrap.appendChild(nameInput);
    nameWrap.appendChild(counter);
    gamePanel.appendChild(makeField("游戏名称", "随便填，会作为「正在玩 xxx」显示", nameWrap));
  } else {
    if (!catalogLoaded && !catalogError) void loadCatalog().then(() => rerender());

    const search = document.createElement("input");
    search.className = "kookhook-input";
    search.placeholder = catalogLoading
      ? "正在加载游戏库…"
      : catalogError
        ? "游戏库加载失败"
        : "搜索游戏名";
    search.disabled = Boolean(catalogError);

    const picker = document.createElement("select");
    picker.className = "kookhook-select";
    picker.disabled = gameDisabled || !state.gameOn || !catalogLoaded;

    const fill = (keyword: string): void => {
      const kw = keyword.trim().toLowerCase();
      picker.replaceChildren();
      const none = document.createElement("option");
      none.value = "0";
      none.textContent = "— 未选择 —";
      picker.appendChild(none);

      const matched = kw
        ? catalog.filter((g) => g.name.toLowerCase().includes(kw)).slice(0, 200)
        : catalog.filter((g) => g.icon).slice(0, 200);
      for (const g of matched) {
        const o = document.createElement("option");
        o.value = String(g.id);
        o.textContent = g.name;
        picker.appendChild(o);
      }
      picker.value = String(state.libraryGameId || 0);
    };

    fill("");
    search.addEventListener("input", () => fill(search.value));
    picker.addEventListener("change", () => {
      state.libraryGameId = Number(picker.value) || 0;
      state.gameId = 0;
      saveState();
      rerender();
    });

    const pickedGame = catalog.find((g) => g.id === state.libraryGameId);
    const pickWrap = document.createElement("div");
    pickWrap.style.display = "flex";
    pickWrap.style.flexDirection = "column";
    pickWrap.style.gap = "8px";
    pickWrap.appendChild(search);
    pickWrap.appendChild(picker);
    if (pickedGame) {
      const picked = document.createElement("div");
      picked.className = "kookhook-hint";
      picked.textContent = `已选择：${pickedGame.name}${pickedGame.icon ? "（带图标）" : "（该条目没有图标）"}`;
      pickWrap.appendChild(picked);
    }
    if (catalogError) {
      const failed = document.createElement("div");
      failed.className = "kookhook-hint";
      failed.style.color = "var(--color-text-warning, #e0a030)";
      failed.textContent = `游戏库没能加载（${catalogError}）。可以切回「自定义名称」，或者重新打开 KOOK 设置页再试。`;
      pickWrap.appendChild(failed);
    }
    gamePanel.appendChild(makeField("游戏", "只列出 KOOK 游戏库里有图标的条目", pickWrap));
  }

  page.appendChild(gamePanel);

  // --- listening ---
  const musicPanel = makePanel("正在听");
  musicPanel.appendChild(
    makeRow(
      "显示正在听",
      gameDisabled ? "请先打开总开关" : "",
      createSwitch(state.musicOn, gameDisabled, (v) => {
        state.musicOn = v;
        saveState();
        if (!v && published.music) {
          void kookFetch("POST", "/api/v2/games/music-activity", {})
            .then(() => {
              published.music = "";
              log("music cleared by switch");
            })
            .catch((e) => reportError("clearMusicSwitch", e));
        } else {
          void publishAll();
        }
        rerender();
      }),
    ),
  );

  const titleInput = document.createElement("input");
  titleInput.className = "kookhook-input";
  titleInput.placeholder = "歌曲名";
  titleInput.value = state.musicTitle;
  titleInput.disabled = gameDisabled || !state.musicOn;
  titleInput.addEventListener("input", () => {
    state.musicTitle = titleInput.value;
    saveState();
  });
  musicPanel.appendChild(makeField("歌名", "", titleInput));

  const artistInput = document.createElement("input");
  artistInput.className = "kookhook-input";
  artistInput.placeholder = "歌手名";
  artistInput.value = state.musicArtist;
  artistInput.disabled = gameDisabled || !state.musicOn;
  artistInput.addEventListener("input", () => {
    state.musicArtist = artistInput.value;
    saveState();
  });
  musicPanel.appendChild(makeField("歌手", "", artistInput));

  const softwareSelect = document.createElement("select");
  softwareSelect.className = "kookhook-select";
  softwareSelect.disabled = gameDisabled || !state.musicOn;
  for (const [value, label] of [
    ["qqmusic", "QQ音乐"],
    ["cloudmusic", "网易云音乐"],
    ["kugou", "酷狗音乐"],
  ] as const) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    softwareSelect.appendChild(o);
  }
  softwareSelect.value = state.musicSoftware;
  softwareSelect.addEventListener("change", () => {
    state.musicSoftware = softwareSelect.value as HookState["musicSoftware"];
    saveState();
  });
  musicPanel.appendChild(makeField("平台", "决定「正在听」旁边显示哪个来源", softwareSelect));

  page.appendChild(musicPanel);

  // --- actions ---
  const actions = document.createElement("div");
  actions.className = "kookhook-actions";

  const applyBtn = document.createElement("button");
  applyBtn.className = "kook-button kook-button-primary kook-button-sm";
  applyBtn.textContent = "立即生效";
  applyBtn.disabled = !state.enabled;
  applyBtn.addEventListener("click", () => {
    applyBtn.disabled = true;
    applyBtn.textContent = "上报中…";

    // 页面可能被 KOOK 重渲染过，applyBtn 这个引用届时已经不在 DOM 里，
    // 所以恢复时按 id 重新找当前页面上的那个按钮。
    const restore = (): void => {
      const page = document.getElementById(PAGE_ID);
      const live = page?.querySelector<HTMLButtonElement>("button.kook-button-primary") ?? null;
      const target = live ?? applyBtn;
      target.disabled = !state.enabled;
      target.textContent = "立即生效";
      rerender();
    };

    // 上报偶发挂起时不能把按钮锁死在「上报中」：到点无论如何先恢复。
    const timer = window.setTimeout(restore, 8000);
    publishAll(true).then(
      () => {
        window.clearTimeout(timer);
        restore();
      },
      () => {
        window.clearTimeout(timer);
        restore();
      },
    );
  });
  actions.appendChild(applyBtn);

  const clearBtn = document.createElement("button");
  clearBtn.className = "kook-button kook-button-default kook-button-sm";
  clearBtn.textContent = "清除状态";
  clearBtn.addEventListener("click", () => {
    clearBtn.disabled = true;
    void clearAll().finally(() => {
      clearBtn.disabled = false;
      rerender();
    });
  });
  actions.appendChild(clearBtn);

  page.appendChild(actions);

  const status = document.createElement("div");
  status.className = "kookhook-hint";
  status.style.paddingTop = "12px";
  status.textContent = describeStatus();
  page.appendChild(status);

  return page;
}

function describeStatus(): string {
  if (!state.enabled) return "当前：已关闭，KOOK 使用官方识别";
  const bits: string[] = [];
  if (state.gameOn) {
    if (state.gameMode === "library") {
      const g = catalog.find((x) => x.id === state.libraryGameId);
      if (g) bits.push(`正在玩 ${g.name}`);
    } else if (state.gameName.trim()) {
      bits.push(`正在玩 ${state.gameName.trim()}`);
    }
  }
  if (state.musicOn && state.musicTitle.trim()) {
    bits.push(`正在听 ${state.musicTitle.trim()}${state.musicArtist.trim() ? " - " + state.musicArtist.trim() : ""}`);
  }
  return bits.length > 0 ? `当前：${bits.join("，")}` : "当前：已开启，但还没有填写内容";
}

// ---------- nav injection ----------

let pageVisible = false;
let hiddenSibling: HTMLElement | null = null;

function showPage(mask: HTMLElement): void {
  const mainContent = mask.querySelector<HTMLElement>(".user-setting-mf-page-main-content");
  if (!mainContent) {
    reportError("showPage", "找不到 .user-setting-mf-page-main-content");
    return;
  }

  const existing = document.getElementById(PAGE_ID);
  if (existing) existing.remove();

  // Hide whatever KOOK is showing; remember it so we can restore on nav away.
  const current = [...mainContent.children].find(
    (c): c is HTMLElement => c instanceof HTMLElement && c.id !== PAGE_ID,
  );
  if (current) {
    hiddenSibling = current;
    current.style.display = "none";
  }

  const page = renderPage();
  mainContent.appendChild(page);
  pageVisible = true;
  markNavActive();
  log("page shown");
}

function hidePage(): void {
  const page = document.getElementById(PAGE_ID);
  if (page) page.remove();
  if (hiddenSibling && hiddenSibling.isConnected) hiddenSibling.style.display = "";
  hiddenSibling = null;
  pageVisible = false;
  markNavActive();
}

function rerender(): void {
  if (!pageVisible) return;
  const mask = document.querySelector<HTMLElement>(".user-setting-mf-page-mask");
  if (mask) showPage(mask);
}

function markNavActive(): void {
  const nav = document.getElementById(NAV_ID);
  if (!nav) return;
  const text = nav.querySelector<HTMLElement>(".user-setting-mf-nav-text");
  nav.classList.toggle("active", pageVisible);
  if (text) text.style.color = pageVisible ? "var(--color-text-link, #46a5f7)" : "";
}

function injectNav(): boolean {
  if (document.getElementById(NAV_ID)) return true;

  const mask = document.querySelector<HTMLElement>(".user-setting-mf-page-mask");
  if (!mask) return false;

  const groups = [...mask.querySelectorAll<HTMLElement>(".user-setting-mf-mask-setting-nav-group")];
  // Find the group whose name is 应用设置; fall back to the last group.
  let target: HTMLElement | null = null;
  for (const g of groups) {
    const name = g.querySelector(".user-setting-mf-mask-nav-group-name")?.textContent?.trim();
    if (name === "应用设置") {
      target = g;
      break;
    }
  }
  if (!target) target = groups[groups.length - 1] ?? null;
  if (!target) {
    reportError("injectNav", "没有找到可插入的导航分组");
    return false;
  }

  const item = document.createElement("div");
  item.id = NAV_ID;
  item.className = "user-setting-mf-mask-nav-group-item";

  const text = document.createElement("div");
  text.className = "user-setting-mf-nav-text";
  text.textContent = "自定义状态";
  item.appendChild(text);

  item.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const currentMask = document.querySelector<HTMLElement>(".user-setting-mf-page-mask");
    if (!currentMask) return;
    showPage(currentMask);
  });

  target.appendChild(item);
  log("nav injected");
  return true;
}

/** Watch for the settings panel appearing and re-inject when it re-renders. */
function watchSettings(): void {
  let wasOpen = false;

  const tick = (): void => {
    const mask = document.querySelector<HTMLElement>(".user-setting-mf-page-mask");
    if (mask) {
      if (!wasOpen) {
        wasOpen = true;
        log("settings opened");
      }
      injectNav();

      // If the remote MFE re-rendered the main area, our page may be orphaned.
      if (pageVisible && !document.getElementById(PAGE_ID)) {
        const mainContent = mask.querySelector<HTMLElement>(".user-setting-mf-page-main-content");
        if (mainContent) {
          mainContent.appendChild(renderPage());
        } else {
          pageVisible = false;
        }
      }
      // If the user clicked another nav item, KOOK replaced the content.
      if (pageVisible) {
        const mainContent = mask.querySelector<HTMLElement>(".user-setting-mf-page-main-content");
        const mine = document.getElementById(PAGE_ID);
        if (mainContent && mine && !mainContent.contains(mine)) {
          pageVisible = false;
          hiddenSibling = null;
        }
      }
    } else if (wasOpen) {
      wasOpen = false;
      pageVisible = false;
      hiddenSibling = null;
      log("settings closed");
    }
  };

  const observer = new MutationObserver(() => tick());
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.setInterval(tick, 1500);
}

// ---------- boot ----------

function boot(): void {
  injectStyles();
  watchSettings();
  installMusicGuard();
  log("booted", { href: location.href, enabled: state.enabled });

  startControlPolling();

  // Warm the catalogue so the library picker is ready when the panel opens.
  window.setTimeout(() => {
    void loadCatalog();
  }, 6000);

  // Replay the saved status once the session is up.
  if (state.enabled) {
    let tries = 0;
    const tryPublish = (): void => {
      tries++;
      if (sessionId()) {
        void publishAll(true);
        return;
      }
      if (tries < 20) window.setTimeout(tryPublish, 3000);
    };
    window.setTimeout(tryPublish, 4000);
  }
}

/**
 * Watch for a restore request coming from the patcher. Clearing the activity
 * from inside the client keeps the request on KOOK's own request stack, so it
 * looks like normal client traffic instead of a bare token call.
 */
let controlBusy = false;
const controlDiag = {
  polls: 0,
  okResponses: 0,
  clearSeen: 0,
  runs: 0,
  lastJob: null as unknown,
  lastError: "",
  stage: "idle",
  doneStatus: 0,
  doneError: "",
  recordError: "",
};

/** Diagnostics must never break the control flow. */
function safeRecord(event: string, detail: unknown): void {
  try {
    log(event, detail);
  } catch (err) {
    controlDiag.recordError = err instanceof Error ? err.message : String(err);
  }
}

function startControlPolling(): void {
  const poll = async (): Promise<void> => {
    controlDiag.polls++;
    if (controlBusy) return;
    try {
      const res = await fetch(`${CONTROL_BASE}/pending`, { cache: "no-store" });
      if (!res.ok) {
        controlDiag.lastError = `pending status ${res.status}`;
        return;
      }
      controlDiag.okResponses++;
      const job = (await res.json()) as { clear?: boolean; id?: string };
      controlDiag.lastJob = job;
      if (!job.clear) return;

      controlBusy = true;
      controlDiag.clearSeen++;
      controlDiag.runs++;
      controlDiag.stage = "clear-start";
      safeRecord("control-clear-start", job.id ?? "");

      let ok = true;
      let detail = "cleared";
      try {
        controlDiag.stage = "clearing";
        // Guard against a hanging request leaving the channel stuck forever.
        await Promise.race([
          clearAll(),
          new Promise((_, reject) => window.setTimeout(() => reject(new Error("清除请求超时")), 20000)),
        ]);
        published = { gameId: 0, music: "" };
        // Stop replaying on the next launch: the user is going back to stock.
        state.enabled = false;
        saveState();
        controlDiag.stage = "cleared";
      } catch (err) {
        ok = false;
        detail = err instanceof Error ? err.message : String(err);
        reportError("controlClear", err);
        controlDiag.stage = "clear-failed";
      }

      // Report with GET: a POST with a JSON body would need a CORS preflight,
      // which is unreliable from the client's origin.
      const qs = `id=${encodeURIComponent(job.id ?? "")}&ok=${ok ? 1 : 0}&detail=${encodeURIComponent(detail)}`;
      controlDiag.stage = "reporting";
      safeRecord("control-reporting", qs);
      try {
        const doneRes = await fetch(`${CONTROL_BASE}/done?${qs}`, { cache: "no-store" });
        controlDiag.doneStatus = doneRes.status;
        controlDiag.stage = "reported";
        safeRecord("control-reported", `status=${doneRes.status}`);
      } catch (err) {
        controlDiag.doneError = err instanceof Error ? err.message : String(err);
        controlDiag.stage = "report-failed";
        safeRecord("control-report-failed", controlDiag.doneError);
      }
    } catch (err) {
      // Patcher not running is the normal case; anything else is worth logging.
      const msg = err instanceof Error ? err.message : String(err);
      if (!/Failed to fetch|NetworkError|ECONNREFUSED/i.test(msg)) {
        controlDiag.lastError = `poll:${msg}`;
        safeRecord("control-poll-error", msg);
      }
    } finally {
      controlBusy = false;
    }
  };

  window.setInterval(() => {
    void poll();
  }, CONTROL_POLL_MS);

  // Exposed for diagnostics from the devtools console.
  (window as unknown as Record<string, unknown>).__kookhookControl = controlDiag;
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}

(window as unknown as Record<string, unknown>).__kookhook = {
  get state() {
    return state;
  },
  publish: publishAll,
  clear: clearAll,
};
