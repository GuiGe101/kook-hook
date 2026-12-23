// Minimal CDP client for driving the KOOK renderer during development.
// Usage:
//   bun run tools/cdp.ts list
//   bun run tools/cdp.ts shot <out.png>
//   bun run tools/cdp.ts eval "<js expression>"
//   bun run tools/cdp.ts click "<css selector>"
//   bun run tools/cdp.ts html "<css selector>" [maxChars]

import { readFileSync, writeFileSync } from "node:fs";

const ENDPOINT = process.env.CDP_ENDPOINT ?? "http://127.0.0.1:9222";

interface Target {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl: string;
}

async function targets(): Promise<Target[]> {
  const res = await fetch(`${ENDPOINT}/json/list`);
  if (!res.ok) throw new Error(`CDP discovery failed: ${res.status}`);
  return (await res.json()) as Target[];
}

async function pickTarget(): Promise<Target> {
  const all = await targets();
  const page = all.find((t) => t.type === "page" && t.url.includes("localhost:5888"));
  if (!page) {
    throw new Error(`no KOOK page target found; saw: ${all.map((t) => `${t.type}:${t.url}`).join(", ")}`);
  }
  return page;
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String((ev as MessageEvent).data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (msg.id === undefined) return;
      const slot = this.pending.get(msg.id);
      if (!slot) return;
      this.pending.delete(msg.id);
      if (msg.error) slot.reject(new Error(msg.error.message ?? "CDP error"));
      else slot.resolve(msg.result);
    });
  }

  static async connect(url: string): Promise<CdpSession> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("CDP websocket error")), { once: true });
    });
    return new CdpSession(ws);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

async function evaluate(session: CdpSession, expression: string): Promise<unknown> {
  const res = await session.send<{
    result?: { value?: unknown; description?: string };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    const detail = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "eval failed";
    throw new Error(detail);
  }
  return res.result?.value;
}

const [cmd, ...args] = process.argv.slice(2);

try {
  if (cmd === "list") {
    for (const t of await targets()) {
      console.log(`${t.type}\t${t.title}\t${t.url}\n  ${t.webSocketDebuggerUrl}`);
    }
  } else {
    const target = await pickTarget();
    const session = await CdpSession.connect(target.webSocketDebuggerUrl);
    try {
      await session.send("Runtime.enable");
      await session.send("Page.enable");

      if (cmd === "shot") {
        const out = args[0] ?? "shot.png";
        const res = await session.send<{ data: string }>("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: false,
        });
        writeFileSync(out, Buffer.from(res.data, "base64"));
        console.log(`saved ${out}`);
      } else if (cmd === "eval") {
        const expr = args.join(" ");
        const value = await evaluate(session, expr);
        console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
      } else if (cmd === "evalfile") {
        const file = args[0];
        if (!file) throw new Error("evalfile needs a .js path");
        const expr = readFileSync(file, "utf8");
        const value = await evaluate(session, expr);
        console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
      } else if (cmd === "click") {
        const selector = args[0];
        if (!selector) throw new Error("click needs a selector");
        const ok = await evaluate(
          session,
          `(() => { const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return "not-found";
            el.scrollIntoView({block:"center"});
            el.click();
            return "clicked"; })()`,
        );
        console.log(String(ok));
      } else if (cmd === "html") {
        const selector = args[0];
        const max = Number(args[1] ?? 4000);
        if (!selector) throw new Error("html needs a selector");
        const text = await evaluate(
          session,
          `(() => { const el = document.querySelector(${JSON.stringify(selector)});
            return el ? el.outerHTML : "not-found"; })()`,
        );
        const s = String(text);
        console.log(s.length > max ? s.slice(0, max) + `\n…(${s.length} chars total)` : s);
      } else {
        throw new Error(`unknown command: ${cmd}`);
      }
    } finally {
      session.close();
    }
  }
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
