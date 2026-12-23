(async () => {
  const out = { steps: [] };
  const log = (s, v) => out.steps.push({ step: s, ...(v === undefined ? {} : { value: v }) });

  // Step 1: ask the control server what it wants
  let job = null;
  try {
    const r = await fetch("http://127.0.0.1:59778/pending", { cache: "no-store" });
    job = await r.json();
    log("pending", { status: r.status, job });
  } catch (e) {
    log("pending-failed", String(e));
    return JSON.stringify(out, null, 2);
  }

  if (!job || !job.clear) {
    log("no-clear-requested");
    return JSON.stringify(out, null, 2);
  }

  // Step 2: is the hook exposed, and what does it report
  const hook = window.__kookhook;
  log("hook", hook ? { state: hook.state } : "missing");
  if (!hook) return JSON.stringify(out, null, 2);

  // Step 3: run the clear exactly as the poller would
  const t0 = Date.now();
  try {
    const result = await Promise.race([
      hook.clear(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("clear 20s timeout")), 20000)),
    ]);
    log("clear-ok", { ms: Date.now() - t0, result: result ?? null });
  } catch (e) {
    log("clear-failed", { ms: Date.now() - t0, error: String(e) });
  }

  // Step 4: report back
  const qs = `id=${encodeURIComponent(job.id ?? "")}&ok=1&detail=manual-cdp`;
  try {
    const r = await fetch(`http://127.0.0.1:59778/done?${qs}`, { cache: "no-store" });
    log("done", { status: r.status });
  } catch (e) {
    log("done-failed", String(e));
  }

  return JSON.stringify(out, null, 2);
})();
