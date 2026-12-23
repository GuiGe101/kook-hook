(() => {
  const bus = window.__hostStub && window.__hostStub.events && window.__hostStub.events.userSettingEvent;
  if (!bus) return "no userSettingEvent bus";

  const before = Boolean(document.querySelector(".user-setting-mf-page-mask"));

  // Try the plain event first.
  try {
    bus.emit("openSetting");
  } catch (e) {
    return `emit failed: ${e && e.message}`;
  }

  return JSON.stringify({
    maskBefore: before,
    maskAfter: Boolean(document.querySelector(".user-setting-mf-page-mask")),
    listenerCount: bus._events && bus._events.openSetting ? 1 : 0,
    note: "mask appears asynchronously; re-check after a tick",
  });
})();
