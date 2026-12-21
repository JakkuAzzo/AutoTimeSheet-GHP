(() => {
  const endpoint = String(window.GMT_APP_CONFIG?.portalApiEndpoint || '').replace(/\/+$/, '');
  if (!endpoint) return;
  const banner = document.createElement('aside');
  banner.className = 'public-announcement';
  banner.setAttribute('aria-label', 'Website announcement');
  banner.setAttribute('role', 'status');
  banner.tabIndex = 0;
  let current = null, timer, expiryTimer, observer;
  function remove() {
    banner.remove(); document.body.classList.remove('has-public-announcement'); observer?.disconnect(); observer = null;
    document.body.style.removeProperty('--announcement-height'); delete document.body.dataset.announcementPlacement;
  }
  function render() {
    clearTimeout(expiryTimer);
    const remaining = current ? Date.parse(current.ends_at) - Date.now() : 0;
    if (!current || remaining <= 0) { remove(); return; }
    banner.textContent = current.message;
    const placement = ['top', 'bottom', 'floating'].includes(current.placement) ? current.placement : 'bottom';
    banner.dataset.placement = placement;
    document.body.dataset.announcementPlacement = placement;
    if (!banner.isConnected) {
      document.body.append(banner); document.body.classList.add('has-public-announcement');
      if ('ResizeObserver' in window) { observer = new ResizeObserver(size); observer.observe(banner); }
    }
    size();
    expiryTimer = setTimeout(render, Math.min(remaining, 2147483647));
  }
  function size() { if (banner.isConnected) document.body.style.setProperty('--announcement-height', `${banner.offsetHeight}px`); }
  async function refresh() {
    clearTimeout(timer);
    try {
      const response = await fetch(endpoint + '/api/public/announcement', { cache: 'no-store', credentials: 'omit' });
      if (!response.ok) throw new Error('Announcement unavailable');
      const data = await response.json(); current = data.announcement; render();
    } catch (_) { render(); }
    timer = setTimeout(refresh, 60000);
  }
  window.addEventListener('resize', size);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  refresh();
})();
