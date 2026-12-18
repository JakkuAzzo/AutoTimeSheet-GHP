(() => {
  const main = document.querySelector('main'), form = document.querySelector('[data-form]');
  const status = document.querySelector('[data-status]'), updated = document.querySelector('[data-updated]');
  let version = 0;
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
    updated.textContent = row ? `Last saved ${new Date(row.updated_at).toLocaleString('en-GB', {timeZone: 'Europe/London'})} by ${row.updated_by}.` : 'No announcement has been saved.';
    message('Announcement loaded.');
  }
  window.GMTPortalApi.access().then(async access => {
    if (!access?.isAdmin) throw new Error('Website announcements are available only to portal administrators.');
    await refresh(); main.hidden = false;
  }).catch(error => message(error.message || 'Could not check administrator access.'));
  form.addEventListener('submit', async event => {
    event.preventDefault(); const button = form.querySelector('[type=submit]'); button.disabled = true;
    try {
      await window.GMTPortalApi.saveAnnouncement({ message: form.elements.message.value, startsLocal: form.elements.startsLocal.value, endsLocal: form.elements.endsLocal.value, enabled: form.elements.enabled.checked, version });
      await refresh(); message('Announcement saved. The public site will update within a minute.');
    } catch (error) { message(error.message || 'Could not save the announcement.'); }
    finally { button.disabled = false; }
  });
  document.querySelector('[data-refresh]').addEventListener('click', () => refresh().catch(error => message(error.message)));
})();
