(async () => {
  const out = {};

  out.hookPresent = Boolean(window.__kookhook);
  out.records = window.__kookhook ? "hook ok" : "no hook";

  // 1) Can the page reach the control server at all?
  try {
    const r = await fetch("http://127.0.0.1:59778/pending", { cache: "no-store" });
    out.pendingStatus = r.status;
    out.pendingBody = await r.text();
  } catch (e) {
    out.pendingError = e && e.message ? e.message : String(e);
  }

  // 2) Can it reach /done?
  try {
    const r = await fetch("http://127.0.0.1:59778/done?id=probe&ok=1&detail=manual", { cache: "no-store" });
    out.doneStatus = r.status;
    out.doneBody = await r.text();
  } catch (e) {
    out.doneError = e && e.message ? e.message : String(e);
  }

  // 3) Can it reach the probe sink?
  try {
    const r = await fetch("http://127.0.0.1:59777/health", { cache: "no-store" });
    out.probeStatus = r.status;
    out.probeBody = await r.text();
  } catch (e) {
    out.probeError = e && e.message ? e.message : String(e);
  }

  return JSON.stringify(out, null, 2);
})();
