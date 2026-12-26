(() => {
  'use strict';
  const status = document.getElementById('offsite-record-status');
  const title = document.getElementById('offsite-record-title');
  const details = document.getElementById('offsite-record-details');
  async function load() {
    const params = new URLSearchParams(location.search);
    const kind = params.get('kind') || '';
    const id = params.get('record') || '';
    try {
      if (!['offsite-clock', 'offsite-bookings'].includes(kind) || !/^[0-9a-f-]{36}$/i.test(id) || !window.GMTPortalApi?.enabled() || !window.GMTPortalApi.offsiteRecord) throw new Error('Unavailable');
      const result = await window.GMTPortalApi.offsiteRecord(kind, id);
      const record = kind === 'offsite-clock' ? result?.entry : result?.booking;
      const actualId = kind === 'offsite-clock' ? record?.entryId : record?.bookingId;
      if (String(actualId || '').toLowerCase() !== id.toLowerCase()) throw new Error('Unavailable');
      title.textContent = kind === 'offsite-clock' ? 'Off-site shift' : 'Off-site booking';
      const fields = kind === 'offsite-clock'
        ? [['Staff',record.ownerName || record.ownerUpn],['Date',record.workDate],['Site',record.site],['Status',record.status],['Clock in',record.clockInAt],['Lunch start',record.lunchStartAt],['Lunch end',record.lunchEndAt],['Clock out',record.clockOutAt],['Decision note',record.decisionNote]]
        : [['Staff',record.ownerName || record.ownerUpn],['Date',record.workDate],['Site',record.site],['Status',record.status],['Start',record.start],['End',record.end],['Note',record.note],['Decision note',record.decisionNote]];
      details.replaceChildren();
      for (const [label,value] of fields) {
        if (!value) continue;
        const term = document.createElement('dt'); term.textContent = label;
        const description = document.createElement('dd'); description.textContent = String(value);
        details.append(term,description);
      }
      status.textContent = 'Record loaded for your account.';
    } catch (_) {
      details.replaceChildren();
      status.textContent = 'This off-site record is unavailable to your account or could not be loaded.';
    }
  }
  document.addEventListener('DOMContentLoaded', load);
})();
