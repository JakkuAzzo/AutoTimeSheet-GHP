(function () {
  'use strict';
  var api = window.GMTPortalApi;
  function status(id, message) { document.getElementById(id).textContent = message; }
  function identity() {
    try {
      var p = JSON.parse(localStorage.getItem('gmt.portal.profile.v1') || '{}');
      return { oid: String(p.oid || '').trim().toLowerCase(), upn: String(p.username || '').trim().toLowerCase() };
    } catch (_) { return {}; }
  }
  function payload(record) {
    var p = record && record.payload;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { p = {}; } }
    return p && typeof p === 'object' ? p : {};
  }
  function owned(record, who) {
    var p = payload(record);
    var oid = String(record.owner_oid || record.ownerOid || p.owner_oid || p.ownerOid || '').trim().toLowerCase();
    var upn = String(record.employee_upn || record.employee_email || record.owner_upn || p.employeeUpn || p.employeeEmail || p.ownerUpn || p.owner_upn || '').trim().toLowerCase();
    if (who.oid && oid) return who.oid === oid;
    return Boolean(who.upn && upn && who.upn === upn);
  }
  function addItem(list, title, detail, href) {
    var li = document.createElement('li');
    var a = document.createElement('a');
    a.href = href; a.textContent = title; li.appendChild(a);
    if (detail) li.appendChild(document.createTextNode(' · ' + detail));
    list.appendChild(li);
  }
  function kind(record) { return String(record.kind || record.action || 'activity').replace(/[-_]/g, ' '); }
  function date(record) { return String(record.updated_at || record.submitted_at || record.record_date || ''); }
  function recordLink(record) {
    var id = record.source_record_id || record.record_id || record.recordId || record.id;
    var page = location.pathname.indexOf('/portal/') !== -1 ? 'submissions.html' : 'portal/submissions.html';
    return page + (id ? '?record=' + encodeURIComponent(String(id)) : '');
  }
  function renderActivity(records, who) {
    var personal = records.filter(function (r) { return r && owned(r, who); }).sort(function (a,b) { return date(b).localeCompare(date(a)); });
    var activity = document.getElementById('account-activity'), updates = document.getElementById('account-updates');
    activity.replaceChildren(); updates.replaceChildren();
    personal.slice(0, 8).forEach(function (r) { addItem(activity, kind(r), [r.status, date(r)].filter(Boolean).join(' · '), recordLink(r)); });
    var recent = personal.filter(function (r) { var prefs = window.GMTNotificationPreferences; var k = prefs ? prefs.kindForRecord(r) : ''; return k !== 'Timesheet' && k !== 'Clock / break' && (!prefs || prefs.allows(k)); }).slice(0, 8);
    recent.forEach(function (r) { addItem(updates, kind(r), [r.status, date(r)].filter(Boolean).join(' · '), recordLink(r)); });
    status('account-activity-status', personal.length ? 'Showing recent matching records.' : 'No matching activity in recent records.');
    status('account-updates-status', recent.length ? 'Showing recent matching updates.' : 'No matching updates in recent records.');
  }
  function renderStats(records, who, month, incomplete) {
    var personal = records.filter(function (r) { return r && owned(r, who); });
    var result = window.GMTStatistics.calculate(personal, { admin: false, identity: who, period: 'month', month: month });
    var labels = { 'worked-days': 'Worked days', 'worked-hours': 'Worked hours', 'holiday-days': 'Holiday days recorded', 'estimates-written': 'Estimates written', 'job-cards-raised': 'Job cards raised', 'tasks-completed': 'Tasks completed' };
    var box = document.getElementById('account-stats');
    Object.keys(labels).forEach(function (key) {
      var card = document.createElement('a'), label = document.createElement('span'), value = document.createElement('strong');
      card.className = 'portal-statistics-card'; card.href = '../tools/stats.html?topic=' + encodeURIComponent(key);
      label.textContent = labels[key]; value.textContent = key === 'worked-hours' ? window.GMTStatistics.formatMinutes(result.values[key]) : String(result.values[key]);
      card.appendChild(label); card.appendChild(value); box.appendChild(card);
    });
    status('account-stats-status', 'Pay month ' + month + (incomplete || result.missingDaily || result.unknownHours ? ' · Some source data is incomplete.' : ' · Based on available records.'));
  }
  async function loadStats(who) {
    await Promise.resolve(window.GMTPayPeriods && window.GMTPayPeriods.ready);
    var parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    var d = {}; parts.forEach(function (p) { d[p.type] = p.value; });
    var today = d.year + '-' + d.month + '-' + d.day;
    var month = window.GMTPayPeriods.payMonthKeyForDate(today), records = [], offset = 0, incomplete = false;
    for (var page = 0; page < 100; page++) {
      var body = await api.history('all', { limit: 1000, offset: offset, payMonth: month });
      if (!body || !Array.isArray(body.records)) throw new Error('History unavailable');
      records = records.concat(body.records);
      if (body.meta && body.meta.upstream && body.meta.upstream !== 'ok') incomplete = true;
      var pagination = body.meta && body.meta.history_pagination;
      if (pagination && pagination.has_more) {
        var next = Number(pagination.next_offset);
        if (!Number.isFinite(next) || next <= offset) throw new Error('Invalid history pagination');
        offset = next;
      } else if (!pagination && body.records.length === 1000) offset += 1000;
      else {
        var seen = Object.create(null);
        records = records.filter(function (r) {
          var id = r && (r.source_record_id || r.record_id || r.recordId || r.id);
          if (!id) return true;
          if (seen[id]) return false;
          seen[id] = true; return true;
        });
        renderStats(records, who, month, incomplete); return;
      }
    }
    throw new Error('History limit reached');
  }
  async function loadAssignedTasks() {
    var records = [], offset = 0, cursor = null, seen = Object.create(null), pages = 0, more = true;
    while (more) {
      if (++pages > 100) throw new Error('Task history limit reached');
      var options = { limit: 1000, taskCreatedOrder: true };
      if (cursor) options.taskAfter = cursor; else if (offset) options.offset = offset;
      var body = await api.history('tasks', options);
      if (!body || !Array.isArray(body.records)) throw new Error('Task history unavailable');
      body.records.forEach(function (task) {
        var id = task.source_record_id || task.record_id;
        if (id && seen[id]) return;
        if (id) seen[id] = true;
        if (task.assigned_to_me === true) records.push(task);
      });
      var p = body.meta && body.meta.history_pagination;
      more = Boolean(p && p.has_more === true);
      if (more && p.next_task_cursor) {
        var key = JSON.stringify(p.next_task_cursor);
        if (!Array.isArray(p.next_task_cursor) || p.next_task_cursor.length !== 2 || seen[key]) throw new Error('Invalid task cursor');
        seen[key] = true; cursor = p.next_task_cursor;
      } else if (more) {
        var next = Number(p.next_offset);
        if (cursor || !Number.isSafeInteger(next) || next <= offset) throw new Error('Invalid task offset');
        offset = next;
      }
    }
    records.slice(0, 8).forEach(function (task) { addItem(document.getElementById('account-tasks'), task.task_title || 'Task', [task.status, task.due_date && 'Due ' + task.due_date].filter(Boolean).join(' · '), '../tasks/'); });
    status('account-tasks-status', records.length ? 'Showing ' + Math.min(records.length, 8) + ' of ' + records.length + ' assigned tasks.' : 'No assigned tasks.');
  }
  async function start() {
    await Promise.resolve(window.GMT_PORTAL_PROFILE_READY);
    var who = identity();
    if (!api || !api.enabled() || (!who.oid && !who.upn)) throw new Error('Account unavailable');
    var outcomes = await Promise.allSettled([
      api.history('all', { limit: 500 }).then(function (body) {
        if (!body || !Array.isArray(body.records)) throw new Error();
        renderActivity(body.records, who);
        document.addEventListener('gmtnotificationpreferences', function () { renderActivity(body.records, who); });
      }),
      loadAssignedTasks(),
      loadStats(who)
    ]);
    if (outcomes[0].status === 'rejected') { status('account-activity-status', 'Activity could not be loaded.'); status('account-updates-status', 'Updates could not be loaded.'); }
    if (outcomes[1].status === 'rejected') status('account-tasks-status', 'Tasks could not be loaded.');
    if (outcomes[2].status === 'rejected') status('account-stats-status', 'Statistics could not be loaded.');
  }
  start().catch(function () { ['account-activity-status', 'account-updates-status', 'account-tasks-status', 'account-stats-status'].forEach(function (id) { status(id, 'Account information is unavailable.'); }); });
}());
