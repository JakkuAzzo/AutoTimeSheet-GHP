(function () {
  'use strict';
  var section = document.querySelector('[data-request-approval-queue]');
  if (!section || !window.GMTPortalApi) return;
  var status = section.querySelector('[data-request-approval-status]');
  var list = section.querySelector('[data-request-approval-list]');
  var more = section.querySelector('[data-request-approval-more]');
  var refresh = section.querySelector('[data-request-approval-refresh]');
  var requests = [], nextOffset = null, decisionsEnabled = false, busy = false;
  var decisionIds = Object.create(null);
  function safe(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function draw() {
    list.innerHTML = requests.map(function (item, index) {
      var detail = [item.employeeName, item.date, item.type, item.assignee].filter(Boolean).map(safe).join(' · ');
      return '<article class="portal-task-card" data-request-card="' + index + '"><h4>' + safe(item.title) + '</h4><p class="small-text">' + safe(item.kind === 'calendar' ? 'Calendar request' : 'Task request') + ' · ' + detail + '</p>' +
        (item.notes ? '<p>' + safe(item.notes) + '</p>' : '') +
        (decisionsEnabled ? '<label>Decision note <textarea rows="2" maxlength="1000" data-request-note></textarea></label><div class="pay-month-edit-actions"><button type="button" data-request-decision="approve" data-request-index="' + index + '">Approve</button><button type="button" class="secondary" data-request-decision="reject" data-request-index="' + index + '">Reject</button></div><p class="small-text" data-request-result role="status"></p>' : '') + '</article>';
    }).join('');
    more.hidden = nextOffset === null;
    more.disabled = busy;
  }
  async function load(reset) {
    if (busy) return;
    busy = true; more.disabled = true; refresh.disabled = true;
    status.textContent = 'Loading requests…';
    try {
      var result = await window.GMTPortalApi.requestApprovals(reset ? 0 : nextOffset);
      if (!result || !Array.isArray(result.requests)) throw new Error('Request queue returned an invalid response.');
      requests = reset ? result.requests : requests.concat(result.requests.filter(function (item) { return !requests.some(function (old) { return old.recordId === item.recordId; }); }));
      decisionsEnabled = result.decisionsEnabled === true;
      nextOffset = result.nextOffset == null ? null : result.nextOffset;
      status.textContent = !decisionsEnabled ? 'Requests are shown for review. Dashboard decisions are not connected yet.' :
        (requests.length ? 'Decisions are recorded in the portal. Outlook calendar publication is not connected.' : 'No requests are awaiting review.');
      draw();
    } catch (error) {
      status.textContent = error && error.message ? error.message : 'The request queue could not be loaded.';
      if (reset) { requests = []; nextOffset = null; draw(); }
    } finally { busy = false; more.disabled = false; refresh.disabled = false; }
  }
  more.addEventListener('click', function () { if (nextOffset !== null) load(false); });
  refresh.addEventListener('click', function () { load(true); });
  list.addEventListener('click', async function (event) {
    var button = event.target.closest('[data-request-decision]');
    if (!button || busy || !decisionsEnabled) return;
    var item = requests[Number(button.dataset.requestIndex)];
    var card = button.closest('[data-request-card]');
    if (!item || !card) return;
    var result = card.querySelector('[data-request-result]');
    var note = card.querySelector('[data-request-note]').value.trim();
    var decision = button.dataset.requestDecision;
    if (decision === 'reject' && !note) { result.textContent = 'Add a reason before rejecting.'; return; }
    var key = JSON.stringify([item.recordId, item.updatedAt, item.version, decision, note]);
    if (!decisionIds[key]) decisionIds[key] = 'request-' + (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2));
    busy = true; card.querySelectorAll('button').forEach(function (control) { control.disabled = true; });
    result.textContent = 'Saving decision…';
    try {
      var response = await window.GMTPortalApi.decideRequest(item.recordId, { requestId: decisionIds[key], decision: decision, updatedAt: item.updatedAt, version: item.version, note: note });
      if (!response || response.ok !== true) throw new Error('The decision was not confirmed.');
      busy = false;
      await load(true);
      status.textContent = 'Decision recorded in the portal. Outlook calendar publication is not connected.';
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
    return load(true);
  }).catch(function () {});
}());
