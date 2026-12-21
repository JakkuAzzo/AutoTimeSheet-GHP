(() => {
  const main = document.querySelector('main'), form = document.querySelector('[data-form]');
  const status = document.querySelector('[data-status]'), updated = document.querySelector('[data-updated]');
  const preset = document.querySelector('[data-announcement-preset]'), preview = document.querySelector('[data-announcement-preview]');
  const presets = {
    holiday: 'Holiday opening hours: GMT closes at [closing time and date] and reopens at [reopening time and date].',
    closure: 'GMT is temporarily closed from [closing date and time] until [reopening date and time].',
    hours: 'Our opening hours will change from [start date] to [end date]. We will be open [hours].',
    offer: 'Special offer: [describe offer]. Available until [end date]. [Terms or contact details].'
  };
  let version = 0;
  function updatePreview() {
    const value = form.elements.message.value;
    form.elements.message.setCustomValidity(/\[[^\]]*\]/.test(value) ? 'Replace the bracketed preset details before saving.' : '');
    if (preview) preview.textContent = value || 'Enter a message to see a preview.';
    const pagePreview=document.querySelector('[data-announcement-page-preview]');
    if (pagePreview) pagePreview.dataset.placement=form.elements.placement.value;
    syncPagePreview();
  }
  const previewFrame = document.querySelector('[data-announcement-frame]');
  function syncPagePreview() {
    if (!previewFrame) return;
    try {
      const doc=previewFrame.contentDocument;
      if (!doc?.head) return;
      let style=doc.getElementById('gmt-announcement-preview-style');
      if (!style) { style=doc.createElement('style'); style.id='gmt-announcement-preview-style'; doc.head.append(style); }
      const height=Math.max(0, Math.ceil(preview?.offsetHeight || 0));
      const placement=form.elements.placement.value;
      // Apply layout offsets in this frame only and suppress the published banner.
      style.textContent = `.public-announcement { display:none !important; }
        body { padding-top:${placement==='top' ? height : 0}px !important; padding-bottom:${placement==='top' ? 0 : height}px !important; }
        body .site-nav-bar { top:${placement==='top' ? height : 0}px !important; }
        body .public-next-section-control { inset-block-end:${placement==='top' ? 12 : height+12}px !important; }`;
    } catch (_) { /* Cross-origin redirects cannot be modified. */ }
  }
  previewFrame?.addEventListener('load', syncPagePreview);
  if (preview && typeof ResizeObserver !== 'undefined') new ResizeObserver(syncPagePreview).observe(preview);
  form.elements.message.addEventListener('input', updatePreview);
  form.elements.placement.addEventListener('change', updatePreview);
  document.querySelector('[data-apply-preset]')?.addEventListener('click', () => {
    if (!preset || !Object.hasOwn(presets, preset.value)) return;
    form.elements.message.value = presets[preset.value]; updatePreview(); form.elements.message.focus();
  });
  function london(iso) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }
  function message(text) { status.textContent = text; }
  async function refresh() {
    const data = await window.GMTPortalApi.announcement();
    if (!data) throw new Error('Protected portal access is not connected.');
    const row = data.announcement;
    version = row?.version || 0;
    form.elements.message.value = row?.message || '';
    form.elements.startsLocal.value = row ? london(row.starts_at) : london(new Date().toISOString());
    form.elements.endsLocal.value = row ? london(row.ends_at) : '';
    form.elements.enabled.checked = !!row?.enabled;
    form.elements.placement.value = row?.placement || 'bottom';
    updatePreview();
    updated.textContent = row ? `Last saved ${new Date(row.updated_at).toLocaleString('en-GB', {timeZone: 'Europe/London'})} by ${row.updated_by}.` : 'No announcement has been saved.';
    message('');
  }
  window.GMTPortalApi.access().then(async access => {
    if (!access?.isAdmin) throw new Error('The website and portal manager is available only to portal administrators.');
    await refresh(); main.hidden = false;
  }).catch(error => message(error.message || 'Could not check administrator access.'));
  form.addEventListener('submit', async event => {
    event.preventDefault(); const button = form.querySelector('[type=submit]'); button.disabled = true;
    try {
      await window.GMTPortalApi.saveAnnouncement({ message: form.elements.message.value, startsLocal: form.elements.startsLocal.value, endsLocal: form.elements.endsLocal.value, enabled: form.elements.enabled.checked, placement: form.elements.placement.value, version });
      await refresh(); message('Announcement saved. The public site will update within a minute.');
    } catch (error) { message(error.message || 'Could not save the announcement.'); }
    finally { button.disabled = false; }
  });
  document.querySelector('[data-refresh]').addEventListener('click', () => refresh().catch(error => message(error.message)));
})();
