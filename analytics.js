(() => {
  const analytics = window.GMT_APP_CONFIG?.umami;
  if (!analytics?.enabled || !analytics.websiteId || !analytics.scriptUrl) return;
  // Do not load third-party analytics on authenticated portal or callback routes.
  const path = window.location.pathname.replace(/\/+/g, '/');
  if (!(path === '/' || /^\/(?:services|process|reviews)(?:\/|$)/.test(path))) return;

  let scriptUrl;
  try { scriptUrl = new URL(analytics.scriptUrl, window.location.href); } catch (_) { return; }
  if (scriptUrl.protocol !== 'https:') return;
  if ([...document.scripts].some((script) => script.dataset.websiteId === analytics.websiteId)) return;

  const script = document.createElement('script');
  script.defer = true;
  script.src = scriptUrl.href;
  script.dataset.websiteId = analytics.websiteId;
  script.dataset.excludeSearch = 'true';
  script.dataset.excludeHash = 'true';
  script.referrerPolicy = 'no-referrer';
  document.head.appendChild(script);
})();
