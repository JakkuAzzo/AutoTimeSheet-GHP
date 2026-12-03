(() => {
  const form = document.querySelector('[data-appointment-form]');
  const status = document.querySelector('[data-appointment-status]');
  const list = document.querySelector('[data-appointment-list]');
  const safe = value => String(value || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let pendingId = '';
  async function load() {
    try {
      const data = await window.GMTPortalApi.offsiteAppointments();
      list.innerHTML = data.appointments.length ? data.appointments.slice().sort((a,b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).map(a => `<article class="offsite-entry"><h4>${safe(a.site)}</h4><p>${safe(a.workDate)} · ETA ${safe(a.eta)}</p><p>${a.assignedUpn ? `Engineer: ${safe(a.assignedUpn)}` : 'Awaiting engineer assignment'}</p>${a.jobCard ? `<p><a href="../jobs/?record=${encodeURIComponent(a.jobCard)}">Open linked job card</a></p>` : ''}${a.contact ? `<p>Contact: ${safe(a.contact)}</p>` : ''}</article>`).join('') : '<p>No off-site appointments yet.</p>';
    } catch (error) { list.textContent = error.message || 'Appointments could not be loaded.'; }
  }
  form.addEventListener('input', () => { pendingId = ''; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button'); button.disabled = true;
    pendingId ||= `appointment-${crypto.randomUUID()}`;
    const body = Object.fromEntries(new FormData(form)); body.requestId = pendingId;
    try { if (!window.GMTPortalApi.enabled()) throw new Error('The protected appointment service is not connected.'); const result = await window.GMTPortalApi.createOffsiteAppointment(body); if (!result || !result.appointment) throw new Error('The appointment was not confirmed. Retry safely.'); pendingId = ''; form.reset(); status.textContent = 'Off-site appointment submitted.'; await load(); }
    catch (error) { status.textContent = error.message || 'The appointment could not be submitted. You can retry.'; }
    finally { button.disabled = false; }
  });
  async function loadJobCards() {
    const select=form.elements.jobCard, message=document.querySelector('[data-job-card-status]');
    try {
      const data=await window.GMTPortalApi.history('job-cards');
      (data.records || []).forEach(record=>{ if (!record.source_record_id) return; const option=document.createElement('option'); option.value=record.source_record_id; option.textContent=[record.job_ref || record.source_record_id,record.client || record.employee_name || ''].filter(Boolean).join(' · '); select.appendChild(option); });
      message.textContent=select.options.length > 1 ? 'Choose a job card you can access.' : 'No job cards available to link.';
    } catch (_) { message.textContent='Job cards could not be loaded. You can book without one.'; }
  }
  load(); loadJobCards();
})();
