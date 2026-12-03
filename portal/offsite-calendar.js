(() => {
  const api = window.GMTPortalApi;
  const escape = s => String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  window.GMTOffsiteCalendar = {
    async events() {
      if (!api || !api.enabled()) return [];
      const data = await api.offsiteAppointments();
      return data.appointments.map(a => ({id:a.id, recordId:a.id, type:'Off-site appointment', date:a.workDate, title:`Off-site · ${a.eta}`, detail:`${a.site} · ${a.assignedUpn || 'Unassigned'}`, owner:a.assignedUpn, status:'Appointment'}));
    }
  };
  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-calendar-record-kind="Off-site appointment"]');
    if (!el) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const id = el.getAttribute('data-calendar-record-id');
    let data;
    try { data = await api.offsiteAppointments(); } catch (err) { alert(err.message || 'Appointments could not be loaded.'); return; }
    const item = data.appointments.find(a => a.id === id); if (!item) { alert('This appointment is no longer available.'); return; }
    const dialog = document.createElement('dialog');
    dialog.innerHTML = `<form method="dialog"><h2>Off-site appointment</h2><p>${escape(item.workDate)} · ETA ${escape(item.eta)}</p><p>${escape(item.site)}</p>${item.contact ? `<p>Contact: ${escape(item.contact)}</p>` : ''}${item.jobCard ? `<p><a href="../jobs/?record=${encodeURIComponent(item.jobCard)}">Job card: ${escape(item.jobCard)}</a></p>` : ''}<label>Assign to engineer (signed-in email)<input name="engineer" type="email" maxlength="240" required value="${escape(item.assignedUpn)}"></label><p data-status role="status"></p><button type="submit" value="save">Save assignment</button> <button type="button" class="secondary" data-close>Cancel</button></form>`;
    document.body.appendChild(dialog);
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    dialog.querySelector('form').addEventListener('submit', async ev => { ev.preventDefault(); const button=dialog.querySelector('button'); button.disabled=true; try { const result=await api.assignOffsiteAppointment(id,{engineerUpn:dialog.querySelector('input').value,updatedAt:item.updatedAt}); if (!result || !result.appointment) throw new Error('Assignment was not confirmed.'); dialog.close(); document.dispatchEvent(new CustomEvent('gmtoffsiteassignment', {detail:result.appointment})); } catch(err) { dialog.querySelector('[data-status]').textContent=err.message || 'Assignment could not be saved.'; button.disabled=false; } });
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    dialog.showModal();
  }, true);
})();
