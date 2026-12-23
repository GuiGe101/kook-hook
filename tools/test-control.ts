// Standalone harness that mimics the patcher's control server, so the loader's
// polling channel can be verified without clicking through the GUI.
// Usage: bun run tools/test-control.ts [--clear]

import { createServer } from "node:http";

const doClear = process.argv.includes("--clear");
const jobId = Math.random().toString(16).slice(2, 10);
const started = Date.now();

let pendingServed = 0;
let doneReceived: unknown = null;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Private-Network": "true",
  };

  if (req.method === "OPTIONS") {
    console.log(`  [OPTIONS 预检] ${url.pathname}`);
    res.writeHead(204, cors);
    res.end();
    return;
  }

  if (url.pathname === "/pending") {
    pendingServed++;
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[${elapsed}s] loader 轮询 #${pendingServed}`);
    res.writeHead(200, { ...cors, "Content-Type": "application/json" });
    res.end(JSON.stringify({ clear: doClear, id: jobId }));
    return;
  }

  if (url.pathname === "/done") {
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    const report = {
      id: url.searchParams.get("id"),
      ok: url.searchParams.get("ok") === "1",
      detail: url.searchParams.get("detail"),
    };
    doneReceived = report;
    console.log(`[${elapsed}s] loader 回报完成（${req.method}）：${JSON.stringify(report)}`);
    res.writeHead(200, { ...cors, "Content-Type": "application/json" });
    res.end("{}");

    setTimeout(() => {
      console.log("\n=== 结果 ===");
      console.log(`轮询次数：${pendingServed}`);
      console.log(`完成回报：${JSON.stringify(doneReceived)}`);
      finish(doneReceived ? 0 : 1);
    }, 500);
    return;
  }

  res.writeHead(404, cors);
  res.end();
});

function finish(code: number): void {
  server.close(() => process.exit(code));
}

server.listen(59778, "127.0.0.1", () => {
  console.log(`控制通道已启动 http://127.0.0.1:59778  (clear=${doClear}, job=${jobId})`);
  console.log("等待 loader 轮询…（loader 每 4 秒一次）\n");
});

const lifetimeMs = Number(process.env.CONTROL_LIFETIME_MS ?? 180_000);
setTimeout(() => {
  console.log(`\n超时：${lifetimeMs / 1000} 秒内没有收到完成回报`);
  console.log(`轮询次数：${pendingServed}`);
  finish(pendingServed > 0 ? 0 : 1);
}, lifetimeMs);
