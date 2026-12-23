(async () => {
  const hook = window.__kookhook;
  if (!hook) return "hook missing";

  const log = [];

  // Capture the raw API responses so we can see exactly what KOOK says.
  const originalFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : input && input.url;
    const method = (init && init.method) || "GET";
    const res = await originalFetch.call(this, input, init);
    if (url && String(url).includes("/api/v")) {
      let body = "";
      try {
        body = await res.clone().text();
      } catch {
        body = "<unreadable>";
      }
      log.push({ method, url: String(url), status: res.status, body: body.slice(0, 400) });
    }
    return res;
  };

  let error = null;
  try {
    await hook.publish(true);
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  } finally {
    window.fetch = originalFetch;
  }

  return JSON.stringify(
    {
      error,
      calls: log,
      stateAfter: hook.state,
      statusLine: (() => {
        const el = document.getElementById("kookhook-page");
        if (!el) return null;
        const hint = [...el.querySelectorAll(".kookhook-hint")].pop();
        return hint ? hint.textContent : null;
      })(),
    },
    null,
    2,
  );
})();
