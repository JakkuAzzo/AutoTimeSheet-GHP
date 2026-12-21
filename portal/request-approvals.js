(function () {
  'use strict';
  var section = document.querySelector('[data-request-approval-queue]');
  if (!section || !window.GMTPortalApi) return;
  var status = section.querySelector('[data-request-approval-status]');
  var list = section.querySelector('[data-request-approval-list]');
  var more = section.querySelector('[data-request-approval-more]');
  var refresh = section.querySelector('[data-request-approval-refresh]');
  var requests = [], nextCursor = null, decisionsEnabled = false, busy = false;
  var decisionIds = Object.create(null);
  var noteDrafts = Object.create(null);
  var legacyConfirmations = Object.create(null);
  function safe(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function setStatus(message) { if (status.textContent !== message) status.textContent = message; }
  function draw() {
    list.innerHTML = requests.map(function (item, index) {
      var detail = [item.employeeName, item.date, item.type].filter(Boolean).map(safe).join(' · ');
      return '<article class="portal-task-card" data-request-card="' + index + '"><h4>' + safe(item.title) + '</h4><p class="small-text">' + safe(item.classification === 'unclassified' ? 'Older calendar request — type unconfirmed' : 'Time-off request') + ' · ' + detail + '</p>' +
        (item.notes ? '<p>' + safe(item.notes) + '</p>' : '') +
        (item.incomplete ? '<p class="small-text">Some details cannot be fully displayed here. Ask an administrator to review the complete request.</p>' :
          (decisionsEnabled ? (item.classification === 'unclassified' ? '<label><input type="checkbox" data-confirm-time-off> I confirm this older calendar request is for time off.</label>' : '') + '<label>Decision note <textarea rows="2" maxlength="1000" data-request-note></textarea></label><div class="pay-month-edit-actions"><button type="button" data-request-decision="approve" data-request-index="' + index + '">Approve</button><button type="button" class="secondary" data-request-decision="reject" data-request-index="' + index + '">Reject</button></div><p class="small-text" data-request-result role="status"></p>' : '')) + '</article>';
    }).join('');
    list.querySelectorAll('[data-request-card]').forEach(function (card) {
      var item = requests[Number(card.dataset.requestCard)], note = card.querySelector('[data-request-note]'), confirmation = card.querySelector('[data-confirm-time-off]');
      if (item && note) note.value = noteDrafts[item.recordId] || '';
      if (item && confirmation) confirmation.checked = legacyConfirmations[item.recordId] === item.version;
    });
    more.hidden = nextCursor === null;
    more.disabled = busy;
  }
  async function load(reset, background) {
    if (busy) return;
    busy = true; more.disabled = true; refresh.disabled = true;
    if (!background) setStatus('Loading requests…');
    try {
      var result = await window.GMTPortalApi.requestApprovals(reset ? null : nextCursor);
      if (!result || !Array.isArray(result.requests)) throw new Error('Request queue returned an invalid response.');
      if (reset) requests = result.requests;
      else result.requests.forEach(function (item) {
        var index = requests.findIndex(function (old) { return old.recordId === item.recordId; });
        if (index < 0) requests.push(item); else requests[index] = item;
      });
      decisionsEnabled = result.decisionsEnabled === true;
      nextCursor = result.nextCursor == null ? null : result.nextCursor;
      setStatus(!decisionsEnabled ? 'Requests are shown for review. Dashboard decisions are not connected yet.' :
        (requests.length ? 'Decisions are final in the portal. Outlook calendar publication is not connected.' : 'No time-off requests are awaiting review.'));
      draw();
      return true;
    } catch (error) {
      setStatus(error && error.message ? error.message : 'The request queue could not be loaded.');
      if (reset) { requests = []; nextCursor = null; draw(); }
      return false;
    } finally { busy = false; more.disabled = false; refresh.disabled = false; }
  }
  more.addEventListener('click', function () { if (nextCursor !== null) load(false); });
  refresh.addEventListener('click', function () { load(true); });
  list.addEventListener('input', function (event) {
    if (!event.target.matches('[data-request-note]')) return;
    var card = event.target.closest('[data-request-card]');
    var item = card && requests[Number(card.dataset.requestCard)];
    if (item) noteDrafts[item.recordId] = event.target.value;
  });
  list.addEventListener('change', function (event) {
    if (!event.target.matches('[data-confirm-time-off]')) return;
    var card = event.target.closest('[data-request-card]');
    var item = card && requests[Number(card.dataset.requestCard)];
    if (item) legacyConfirmations[item.recordId] = event.target.checked ? item.version : '';
  });
  list.addEventListener('click', async function (event) {
    var button = event.target.closest('[data-request-decision]');
    if (!button || busy || !decisionsEnabled) return;
    var item = requests[Number(button.dataset.requestIndex)];
    var card = button.closest('[data-request-card]');
    if (!item || !card) return;
    var result = card.querySelector('[data-request-result]');
    var note = card.querySelector('[data-request-note]').value.trim();
    var decision = button.dataset.requestDecision;
    var confirmTimeOff = item.classification === 'unclassified' && Boolean(card.querySelector('[data-confirm-time-off]')?.checked);
    if (item.classification === 'unclassified' && !confirmTimeOff) { result.textContent = 'Confirm this is a time-off request before deciding.'; return; }
    if (decision === 'reject' && !note) { result.textContent = 'Add a reason before rejecting.'; return; }
    var key = JSON.stringify([item.recordId, item.updatedAt, item.version, decision, note, confirmTimeOff]);
    if (!decisionIds[key]) decisionIds[key] = 'request-' + (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2));
    busy = true; card.querySelectorAll('button').forEach(function (control) { control.disabled = true; });
    result.textContent = 'Saving decision…';
    try {
      var response = await window.GMTPortalApi.decideRequest(item.recordId, { requestId: decisionIds[key], decision: decision, updatedAt: item.updatedAt, version: item.version, note: note, confirmTimeOff: confirmTimeOff });
      if (!response || response.ok !== true) throw new Error('The decision was not confirmed.');
      delete noteDrafts[item.recordId];
      delete legacyConfirmations[item.recordId];
      busy = false;
      var refreshed = await load(true);
      setStatus(refreshed ? 'Decision is final in the portal. Outlook calendar publication is not connected.' : 'Decision is final in the portal, but the request queue could not be refreshed. Use Refresh requests.');
      document.dispatchEvent(new CustomEvent('gmt:history-record-updated', { detail: { recordId: item.recordId, refreshDashboard: true } }));
    } catch (error) {
      result.textContent = error && error.message ? error.message : 'The decision could not be confirmed. Refresh the queue before trying again.';
      card.querySelectorAll('button').forEach(function (control) { control.disabled = false; });
    } finally { busy = false; }
  });
  if (typeof window.GMTPortalApi.access !== 'function' || typeof window.GMTPortalApi.requestApprovals !== 'function') return;
  window.GMTPortalApi.access().then(function (access) {
    if (!access || !(access.canReviewRequests || access.isAdmin || access.canManageSubmissions)) return;
    section.hidden = false;
    window.setInterval(function () {
      if (!document.hidden && !busy && requests.length <= 50 && !section.contains(document.activeElement) && !Object.values(noteDrafts).some(function (value) { return String(value || '').trim(); })) load(true, true);
    }, 60000);
    return load(true);
  }).catch(function () {});
}());
