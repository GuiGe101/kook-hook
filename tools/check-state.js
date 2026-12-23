(() => {
  const hook = window.__kookhook;
  const sock = window.kaiheiSocket;
  const raw = localStorage.getItem("authorization") || sessionStorage.getItem("authorization");

  return JSON.stringify(
    {
      state: hook ? hook.state : "hook missing",
      hasToken: Boolean(raw),
      tokenLooksValid: Boolean(raw && raw.length > 10),
      hasSessionId: Boolean(sock && sock.session && sock.session.sessionId),
      sessionIdPrefix: sock && sock.session && sock.session.sessionId
        ? String(sock.session.sessionId).slice(0, 8) + "…"
        : null,
      pageMounted: Boolean(document.getElementById("kookhook-page")),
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
