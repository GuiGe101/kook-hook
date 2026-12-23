(() => {
  const pick = (el) => {
    const cls = typeof el.className === "string" ? el.className : "";
    return cls;
  };
  const meCandidates = [...document.querySelectorAll('[class*="me-"], [class*="user-info"], [class*="avatar"]')]
    .slice(0, 20)
    .map(pick)
    .filter(Boolean);

  const settingsOpen = Boolean(document.querySelector(".user-setting-mf-page-mask"));
  const navItem = document.getElementById("kookhook-nav-item");
  const page = document.getElementById("kookhook-page");

  return JSON.stringify(
    {
      url: location.href,
      settingsOpen,
      hookLoaded: Boolean(window.__kookhook),
      hookNavInjected: Boolean(navItem),
      hookNavText: navItem ? navItem.textContent.trim() : null,
      hookPageMounted: Boolean(page),
      meCandidates,
    },
    null,
    2,
  );
})();
