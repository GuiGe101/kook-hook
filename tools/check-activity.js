(async () => {
  const raw = localStorage.getItem("authorization") || sessionStorage.getItem("authorization");
  const token = raw.trim().replace(/^"|"$/g, "");
  const sid = window.kaiheiSocket?.session?.sessionId;
  const headers = { Authorization: token, "Content-Type": "application/json", "x-client-version": "0.114.3" };
  if (sid) headers["x-client-sessionid"] = sid;

  const out = {};

  // 1) who am I
  const meRes = await fetch("https://www.kookapp.cn/api/v3/user/me", { headers });
  const me = await meRes.json();
  const meId = me && me.data ? me.data.id : null;
  out.me = { status: meRes.status, id: meId, username: me && me.data ? me.data.username : null };

  if (!meId) return JSON.stringify(out, null, 2);

  // 2) how do others see me (this is what carries the activity)
  const viewRes = await fetch(`https://www.kookapp.cn/api/v3/user/view?target_id=${meId}&user_id=${meId}`, { headers });
  const viewText = await viewRes.text();
  let view = null;
  try {
    view = JSON.parse(viewText);
  } catch {
    /* ignore */
  }
  const d = view && view.data ? view.data : null;
  out.selfView = {
    status: viewRes.status,
    online: d ? d.online : null,
    game: d ? d.game : null,
    music: d ? d.music : null,
    rawHead: !d ? viewText.slice(0, 200) : undefined,
  };

  // 3) personal panel (the profile popup data)
  const panelRes = await fetch(`https://www.kookapp.cn/api/v3/user/get-personal-panel?user_id=${meId}`, { headers });
  const panel = await panelRes.json();
  out.panel = {
    status: panelRes.status,
    game: panel && panel.data ? panel.data.game : null,
    music: panel && panel.data ? panel.data.music : null,
  };

  return JSON.stringify(out, null, 2);
})();
