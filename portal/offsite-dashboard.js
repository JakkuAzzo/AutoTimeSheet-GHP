(() => {
  const states = new WeakMap();
  function status(card, message) { const el=card.querySelector('.clock-status'); if (el) el.textContent=message; }
  function localDateTime() { const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16); }
  function requestLocation(card) {
    const el=card.querySelector('[data-location-status]');
    if (!navigator.geolocation) { el.textContent='Location is unavailable; enter the road or site name.'; return; }
    el.textContent='Requesting your location…';
    navigator.geolocation.getCurrentPosition(async pos => {
      try {
        // A reverse-geocoding provider receives the approximate coordinates to resolve a road name.
        const url=`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&lat=${encodeURIComponent(pos.coords.latitude)}&lon=${encodeURIComponent(pos.coords.longitude)}`;
        const response=await fetch(url,{headers:{Accept:'application/json'},referrerPolicy:'no-referrer'}); if(!response.ok) throw new Error();
        const data=await response.json(); const a=data.address || {};
        const label=[a.road || a.pedestrian || a.path || a.suburb, a.city || a.town || a.village].filter(Boolean).join(', ');
        if (!label) throw new Error();
        card.elements.clock_location.value=label; el.textContent='Approximate location added; you can edit it.';
      } catch (_) { el.textContent='Could not find a road name. Enter your location manually.'; }
    }, () => { el.textContent='Location permission was not granted. Enter your location manually.'; }, {enableHighAccuracy:false,timeout:10000,maximumAge:60000});
  }
  function openDetails(card) {
    const state=states.get(card); if (!card.elements.offsite_appointment.value) return;
    const dialog=document.createElement('dialog');
    dialog.innerHTML='<form><h2>Site staff details</h2><label>Time<input name="time" type="datetime-local" required></label><label>First name<input name="firstName" maxlength="120" required></label><label>Last name<input name="lastName" maxlength="120" required></label><label>Role/Position<input name="role" maxlength="240" required></label><p class="small-text">Save the details, then choose Arrive or Departure.</p><button type="submit">Save</button> <button type="button" class="secondary" data-cancel>Cancel</button></form>';
    document.body.appendChild(dialog); const form=dialog.querySelector('form');
    form.elements.time.value=localDateTime();
    form.addEventListener('submit', e => { e.preventDefault(); state.details=Object.fromEntries(new FormData(form)); state.requestId=''; dialog.close(); status(card,'Details saved. Choose Arrive or Departure and submit.'); });
    dialog.querySelector('[data-cancel]').onclick=() => { card.elements.offsite_appointment.value=''; state.details=null; dialog.close(); };
    dialog.addEventListener('cancel',()=>{card.elements.offsite_appointment.value='';state.details=null;});
    dialog.addEventListener('close',()=>dialog.remove(),{once:true}); dialog.showModal();
    requestLocation(card);
  }
  function init(card) {
    states.set(card,{details:null,requestId:''});
    card.elements.offsite_appointment.addEventListener('change',()=>{states.get(card).details=null;openDetails(card);});
    card.querySelector('[data-appointment-location]').addEventListener('click',()=>requestLocation(card));
    card.addEventListener('input',()=>{states.get(card).requestId='';});
    card.querySelectorAll('[data-clock-action]').forEach(button=>button.addEventListener('click',()=>{states.get(card).requestId='';}));
  }
  async function load(card) {
    const select=card.elements.offsite_appointment; select.innerHTML='<option value="">Choose an appointment</option>';
    const profile=JSON.parse(localStorage.getItem('gmt.portal.profile.v1') || '{}');
    const data=await window.GMTPortalApi.offsiteAppointments();
    data.appointments.filter(a=>a.assignedUpn && a.assignedUpn.toLowerCase() === String(profile.username || '').toLowerCase()).forEach(a=>{const option=document.createElement('option');option.value=a.id;option.textContent=`${a.workDate} · ${a.eta} · ${a.site}`;select.appendChild(option);});
    card.querySelector('[data-appointment-help]').textContent=select.options.length > 1 ? 'Select an appointment to enter site staff details. Attendance stays separate from timesheets.' : 'No appointments are assigned to you. Assign one in the shared calendar.';
  }
  async function submit(card,payload) {
    const state=states.get(card), id=card.elements.offsite_appointment.value;
    if (!id || !state.details) {status(card,'Select an appointment and save the site staff details.');return;}
    if (!payload.location || /^\s*-?\d+(?:\.\d+)?,\s*-?\d/.test(payload.location)) {status(card,'Enter a road or site name for your current location.');return;}
    const time=new Date(state.details.time); if (!Number.isFinite(time.getTime())) {status(card,'Enter a valid time.');return;}
    const button=card.querySelector('[data-clock-submit]'); button.disabled=true;
    state.requestId ||= `attendance-${crypto.randomUUID()}`;
    try {
      if (!window.GMTPortalApi.enabled()) throw new Error('The protected appointment service is not connected.');
      const result=await window.GMTPortalApi.recordOffsiteAttendance(id,{requestId:state.requestId,action:payload.action === 'clock_out'?'departure':'arrival',time:time.toISOString(),site:payload.location,firstName:state.details.firstName,lastName:state.details.lastName,role:state.details.role});
      if (!result || !result.attendance) throw new Error('Attendance was not confirmed. Retry safely.');
      state.requestId=''; state.details=null; card.elements.offsite_appointment.value=''; status(card,`Off-site ${payload.action === 'clock_out'?'departure':'arrival'} submitted.`);
    } catch(err) {status(card,err.message || 'Attendance could not be submitted. You can retry.');}
    finally {button.disabled=false;}
  }
  window.GMTOffsiteDashboard={init,load,submit};
})();
