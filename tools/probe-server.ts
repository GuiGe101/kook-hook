// Local sink for loader probes. The injected loader POSTs DOM snapshots here so
// the harness can read them without a screenshot or DevTools.
// Usage: bun run tools/probe-server.ts [port] [outFile]

import { writeFileSync } from "node:fs";

const port = Number(process.argv[2] ?? 59777);
const outFile = process.argv[3] ?? "";

interface ProbeBody {
  kind?: string;
  records?: unknown;
  dom?: unknown;
}

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
          "Access-Control-Allow-Headers": "*",
        },
      });
    }

    if (url.pathname === "/health") {
      return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } });
    }

    if (url.pathname === "/probe" && req.method === "POST") {
      const text = await req.text();
      console.log(`\n===== probe ${new Date().toISOString()} (${text.length} bytes) =====`);
      try {
        const body = JSON.parse(text) as ProbeBody;
        console.log(`kind: ${body.kind ?? "?"}`);
        console.log(JSON.stringify(body, null, 2));
      } catch {
        console.log(text);
      }
      if (outFile) {
        writeFileSync(outFile, text, "utf8");
        console.log(`written to ${outFile}`);
      }
      return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } });
    }

    return new Response("not found", { status: 404 });
  },
});

console.log(`probe server listening on http://127.0.0.1:${server.port}`);
console.log(`  POST /probe   receive a probe payload`);
console.log(`  GET  /health  liveness check`);
