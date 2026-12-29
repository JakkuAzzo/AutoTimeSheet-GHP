(function () {
  "use strict";

  var config = window.GMT_APP_CONFIG || {};

  function baseUrl() {
    return String(config.portalApiEndpoint || "").trim().replace(/\/+$/, "");
  }

  function scopes() {
    var value = config.portalApiScopes || config.portalHistoryScopes || config.timesheetHistoryScopes || [];
    if (Array.isArray(value)) return value.map(function (scope) { return String(scope || "").trim(); }).filter(Boolean);
    return String(value || "").split(/\s+/).map(function (scope) { return scope.trim(); }).filter(Boolean);
  }

  function authContext() {
    if (window.parent && window.parent !== window && window.parent.GMT_PORTAL_AUTH) return Promise.resolve(window.parent.GMT_PORTAL_AUTH);
    if (window.parent && window.parent !== window && window.parent.GMT_PORTAL_AUTH_READY) return window.parent.GMT_PORTAL_AUTH_READY;
    if (window.GMT_PORTAL_AUTH && typeof window.GMT_PORTAL_AUTH.acquireToken === "function") return Promise.resolve(window.GMT_PORTAL_AUTH);
    return window.GMT_PORTAL_AUTH_READY || Promise.resolve(window.GMT_PORTAL_AUTH || {});
  }

  async function request(path, options) {
    var endpoint = baseUrl();
    if (!endpoint) return null;
    var settings = options || {};
    var headers = Object.assign({ Accept: "application/json" }, settings.headers || {});
    var requestedScopes = scopes();
    if (requestedScopes.length) {
      var auth = await authContext();
      if (!auth || typeof auth.acquireToken !== "function") throw new Error("Sign-in context unavailable");
      var token = await auth.acquireToken(requestedScopes);
      if (!token) throw new Error("Protected portal access token unavailable");
      headers.Authorization = "Bearer " + token;
    }
    if (Array.isArray(settings.upstreamScopes) && settings.upstreamScopes.length) {
      var upstreamAuth = await authContext();
      if (upstreamAuth && typeof upstreamAuth.acquireToken === "function") {
        var upstreamToken = await upstreamAuth.acquireToken(settings.upstreamScopes, { optional: true });
        if (upstreamToken) headers["X-GMT-Upstream-Authorization"] = "Bearer " + upstreamToken;
      }
    }
    if (Array.isArray(settings.requiredUpstreamScopes) && settings.requiredUpstreamScopes.length) {
      var requiredUpstreamAuth = await authContext();
      if (!requiredUpstreamAuth || typeof requiredUpstreamAuth.acquireToken !== "function") throw new Error("Flow Service sign-in context unavailable");
      var requiredUpstreamToken = await requiredUpstreamAuth.acquireToken(settings.requiredUpstreamScopes);
      if (!requiredUpstreamToken) throw new Error("Flow Service access token unavailable");
      headers["X-GMT-Upstream-Authorization"] = "Bearer " + requiredUpstreamToken;
    }
    if (settings.sharePointCheck && Array.isArray(config.taskSharePointScopes) && config.taskSharePointScopes.length) {
      var sharePointAuth = await authContext();
      if (sharePointAuth && typeof sharePointAuth.acquireToken === "function") {
        var sharePointToken = await sharePointAuth.acquireToken(config.taskSharePointScopes, { optional: true });
        if (sharePointToken) headers["X-GMT-SharePoint-Authorization"] = "Bearer " + sharePointToken;
      }
    }
    if (settings.sharePointRequired && !headers["X-GMT-SharePoint-Authorization"]) {
      throw new Error("Microsoft 365 timesheet access is not connected. Ask an administrator to configure access, then sign in again");
    }
    var fetchOptions = {
      method: settings.method || "GET",
      headers: headers,
      credentials: "include",
      cache: "no-store"
    };
    if (settings.body !== undefined) {
      headers["Content-Type"] = "application/json";
      fetchOptions.body = JSON.stringify(settings.body);
    } else if (settings.rawBody !== undefined) {
      if (settings.contentType) headers["Content-Type"] = String(settings.contentType);
      fetchOptions.body = settings.rawBody;
    }
    var response = await fetch(endpoint + (String(path || "").charAt(0) === "/" ? path : "/" + path), fetchOptions);
    if (response.ok && settings.responseType === 'blob') return response.blob();
    var text = await response.text();
    var body = null;
    try { body = text ? JSON.parse(text) : null; } catch (_) {}
    if (!response.ok) {
      var error = new Error(body && body.error ? body.error : "Protected portal request failed (" + response.status + ")");
      error.status = response.status;
      if (body && Number.isInteger(body.retry_after_seconds)) error.retryAfterSeconds = body.retry_after_seconds;
      throw error;
    }
    return body;
  }

  function enabled() {
    return !!baseUrl();
  }

  function access() {
    return request('/api/access', { method: 'GET' });
  }

  function enquiryQueueStatus() {
    return request('/api/enquiries/intake/queue', { method: 'GET' });
  }

  function retryEnquiryQueue() {
    return request('/api/enquiries/intake/queue/retry', { method: 'POST' });
  }

  function taskSharePointTimesheet(recordId) {
    return request('/api/tasks/timesheet-history/' + encodeURIComponent(recordId), { method:'GET', sharePointCheck:true, sharePointRequired:true });
  }

  async function connectTaskSharePoint() {
    var allowed=Array.isArray(config.taskSharePointScopes) ? config.taskSharePointScopes.filter(Boolean) : [];
    if (!allowed.length) throw new Error('Microsoft 365 timesheet access has not been configured');
    var auth=await authContext();
    if (!auth || typeof auth.acquireToken !== 'function') throw new Error('Microsoft 365 sign-in context is unavailable');
    var token=await auth.acquireToken(allowed);
    if (!token) throw new Error('Microsoft 365 connection was not confirmed');
    return true;
  }

  function taskEstimateIndexRecord(recordId) {
    return request('/api/tasks/estimate-index/' + encodeURIComponent(recordId), { method:'GET' });
  }

  function taskLinkCandidates(kind, page, cursor) {
    return request('/api/tasks/link-candidates?kind=' + encodeURIComponent(kind) + '&page=' + encodeURIComponent(page) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { method: 'GET', sharePointCheck:kind==='timesheets-sharepoint', sharePointRequired:kind==='timesheets-sharepoint' });
  }

  function taskLinkAdd(recordId, ref) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/links', { method: 'POST', body: ref, sharePointCheck:ref?.kind==='timesheets-sharepoint', sharePointRequired:ref?.kind==='timesheets-sharepoint' });
  }

  function taskLinkList(recordId) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/links', { method: 'GET', sharePointCheck:true });
  }

  function taskAttachmentList(recordId) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/attachments', { method: 'GET' });
  }

  async function taskAttachmentDownload(recordId, attachmentId) {
    var endpoint = baseUrl();
    if (!endpoint) throw new Error('Protected task attachments are unavailable');
    var headers = {};
    var requestedScopes = scopes();
    if (requestedScopes.length) {
      var auth = await authContext();
      if (!auth || typeof auth.acquireToken !== 'function') throw new Error('Sign-in context unavailable');
      var token = await auth.acquireToken(requestedScopes);
      if (!token) throw new Error('Protected portal access token unavailable');
      headers.Authorization = 'Bearer ' + token;
    }
    var path = '/api/tasks/' + encodeURIComponent(recordId) + '/attachments/' + encodeURIComponent(attachmentId) + '/content';
    var result = await fetch(endpoint + path, { method: 'GET', headers: headers, credentials: 'include', cache: 'no-store' });
    if (!result.ok) { var message = 'Task attachment could not be downloaded'; try { var body = await result.json(); if (body && body.error) message = body.error; } catch (_) {} throw new Error(message); }
    return result.blob();
  }

  function taskAttachmentStart(recordId, metadata) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/attachments', { method: 'POST', body: metadata });
  }

  function taskAttachmentCancel(recordId, attachmentId) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/attachments/' + encodeURIComponent(attachmentId), { method: 'DELETE' });
  }

  function taskAttachmentUpload(recordId, attachmentId, file) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/attachments/' + encodeURIComponent(attachmentId) + '/content', { method: 'PUT', rawBody: file, contentType: 'application/octet-stream' });
  }

  function taskAssignment(recordId, assigneeUpn, expectedAssigneeUpn) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/assignment', { method: 'POST', body: { assigneeUpn: assigneeUpn, expectedAssigneeUpn: expectedAssigneeUpn } });
  }

  function taskProgress(recordId, progress, expectedProgress) {
    return request('/api/tasks/' + encodeURIComponent(recordId) + '/progress', { method: 'POST', body: { progress: progress, expectedProgress: expectedProgress } });
  }

  function taskStaff() {
    return request('/api/tasks/staff', { method: 'GET' });
  }
  function requestApprovals(cursor) {
    var path = '/api/request-approvals';
    if (cursor && cursor.updatedAt && cursor.recordId) path += '?after=' + encodeURIComponent(cursor.updatedAt) + '&afterId=' + encodeURIComponent(cursor.recordId);
    return request(path);
  }

  function decideRequest(recordId, body) {
    return request('/api/request-approvals/' + encodeURIComponent(recordId) + '/decision', { method: 'POST', body: body || {} });
  }

  function requestOutcome(recordId) {
    return request('/api/request-approvals/' + encodeURIComponent(recordId) + '/outcome');
  }

  async function portalTasks() {
    var tasks = [], cursor = '', pages = 0;
    do {
      var body = await request('/api/portal-tasks' + (cursor ? '?after=' + encodeURIComponent(cursor) : ''));
      if (!body || !Array.isArray(body.tasks)) throw new Error('Task list is unavailable');
      tasks.push.apply(tasks, body.tasks);
      cursor = body.nextCursor || '';
      if (++pages > 100) throw new Error('Task list is too large to load');
    } while (cursor);
    return { tasks: tasks };
  }
  function portalTaskStaff() { return request('/api/portal-tasks/staff'); }
  function portalTaskProgress(id, version, progress) { return request('/api/portal-tasks/' + encodeURIComponent(id) + '/progress', { method: 'POST', body: { version: version, progress: progress } }); }
  function portalTaskAssignment(id, version, assigneeUpn) { return request('/api/portal-tasks/' + encodeURIComponent(id) + '/assignment', { method: 'POST', body: { version: version, assigneeUpn: assigneeUpn } }); }
  function portalTaskDetails(id, body) { return request('/api/portal-tasks/' + encodeURIComponent(id) + '/details', { method: 'POST', body: body }); }
  function portalTaskDelete(id, version, recordVersion) { return request('/api/portal-tasks/' + encodeURIComponent(id) + '/delete', { method: 'POST', body: { version: version, recordVersion: recordVersion } }); }

  function announcement() { return request('/api/admin/announcement'); }
  function saveAnnouncement(body) { return request('/api/admin/announcement', { method: 'POST', body: body }); }

  function appearance() { return request('/api/appearance'); }
  function personalPortalDesign() { return request('/api/personal-portal-design'); }
  function savePersonalPortalDesign(body) { return request('/api/personal-portal-design', {method:'POST',body:body}); }
  function adminAppearance(audience) { return request('/api/admin/appearance?audience=' + encodeURIComponent(audience || 'all')); }
  function saveAppearance(body, audience) { return request('/api/admin/appearance?audience=' + encodeURIComponent(audience || 'all'), {method:'POST', body:body}); }
  function inheritAppearance(version, audience) { return request('/api/admin/appearance?audience=' + encodeURIComponent(audience), {method:'POST', body:{version:version,inherit:true}}); }

  function adminUsers() {
    return request('/api/admin/users', { method: 'GET' });
  }

  function updateUserAccess(body) {
    return request('/api/admin/users', { method: 'POST', body: body || {} });
  }

  function payMonthStarts() {
    return request('/api/pay-month-starts', { method: 'GET' });
  }

  function setPayMonthStart(body) {
    return request('/api/pay-month-starts', { method: 'POST', body: body || {} });
  }

  function importedInvoices(offset) {
    var start=Math.max(0,Math.floor(Number(offset)||0));
    return request('/api/document-import/invoices?limit=1000&offset='+encodeURIComponent(String(start)),{method:'GET'});
  }

  function importDocuments(items) {
    return request('/api/document-import', {method:'POST', body:{items:Array.isArray(items) ? items : []}, upstreamScopes:Array.isArray(config.timesheetHistoryScopes) ? config.timesheetHistoryScopes : []});
  }

  function saveRecord(record) {
    return request("/api/records", { method: "POST", body: record });
  }

  function updateRecord(recordId, record) {
    return request("/api/records/" + encodeURIComponent(recordId), { method: "PATCH", body: record });
  }

  function queueAttachments(recordId, attachments) {
    return request("/api/records/" + encodeURIComponent(recordId) + "/attachments", {
      method: "POST",
      body: { attachments: Array.isArray(attachments) ? attachments : [] }
    });
  }

  function documentTimesheetTarget(data) {
    return request('/api/document-import/timesheet-target', { method: 'POST', body: data });
  }
  function createTimesheetOriginalIntent(data) {
    return request('/api/timesheet-original-intents',{method:'POST',body:data});
  }
  function uploadTimesheetOriginal(intentId,file) {
    var extension=String(file?.name||'').split('.').pop().toLowerCase();
    if(!/^(?:pdf|doc|docx|docm|xls|xlsx|csv|txt|json|png|jpg|jpeg)$/.test(extension)) throw new Error('The original file type is not supported.');
    return request('/api/timesheet-original-intents/'+encodeURIComponent(intentId)+'/content',{method:'PUT',rawBody:file,contentType:'application/octet-stream',headers:{'X-GMT-Original-Extension':extension}});
  }
  function downloadPrivateTimesheetOriginal(intentId) {
    return request('/api/admin/private-timesheet-original-review/'+encodeURIComponent(intentId)+'/content',{method:'GET',responseType:'blob'});
  }
  function fileImportedOriginal(recordId,file) {
    return request('/api/document-import/'+encodeURIComponent(recordId)+'/original',{method:'PUT',rawBody:file,contentType:file.type||'application/octet-stream'});
  }
  function getImportedOriginal(recordId) {
    return request('/api/document-import/'+encodeURIComponent(recordId)+'/original',{method:'GET'});
  }
  function listSharedImportedOriginals(offset) {
    return request('/api/document-import/shared-originals?offset='+encodeURIComponent(String(offset || 0)),{method:'GET'});
  }

  function getRecord(recordId) {
    return request("/api/records/" + encodeURIComponent(recordId), { method: "GET" });
  }

  function deleteRecord(recordId, day) {
    var path = "/api/records/" + encodeURIComponent(recordId);
    var value = String(day || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) path += "?day=" + encodeURIComponent(value);
    return request(path, { method: "DELETE" });
  }

  function deleteTask(recordId, expectedTaskRevision) {
    return request('/api/records/' + encodeURIComponent(recordId) + '?expectedTaskRevision=' + encodeURIComponent(expectedTaskRevision), { method: 'DELETE' });
  }

  function history(kind, options) {
    var value = String(kind || "all").trim() || "all";
    var path = "/api/history?kind=" + encodeURIComponent(value);
    var requestedLimit = options && options.limit;
    if (requestedLimit !== undefined && requestedLimit !== null && requestedLimit !== "") {
      var numericLimit = Number(requestedLimit);
      if (Number.isFinite(numericLimit)) {
        path += "&limit=" + encodeURIComponent(String(Math.min(1000, Math.max(1, Math.floor(numericLimit)))));
      }
    }
    var optionsValue = options || {};
    if (value === 'tasks' && optionsValue.taskCreatedOrder === true) path += '&task_order=created';
    if (value === 'tasks' && Array.isArray(optionsValue.taskAfter)) path += '&task_after=' + encodeURIComponent(JSON.stringify(optionsValue.taskAfter));
    if (value === "job-cards" && optionsValue.excludeArchiveImports === true) path += "&excludeArchiveImports=1";
    if (optionsValue.source === "sharepoint-check") path += "&source=sharepoint-check";
    if (optionsValue.offset !== undefined && optionsValue.offset !== null && optionsValue.offset !== "") {
      var numericOffset = Number(optionsValue.offset);
      if (Number.isFinite(numericOffset)) path += "&offset=" + encodeURIComponent(String(Math.min(1000000, Math.max(0, Math.floor(numericOffset)))));
    }
    var payMonth = String(optionsValue.payMonth || "").trim();
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(payMonth)) path += "&payMonth=" + encodeURIComponent(payMonth);
    return request(path, {
      method: "GET",
      upstreamScopes: optionsValue.source === "sharepoint-check" ? [] : (Array.isArray(config.timesheetHistoryScopes) ? config.timesheetHistoryScopes : [])
    });
  }

  function offsiteAppointments() { return request('/api/offsite-appointments', { method: 'GET' }); }
  function createOffsiteAppointment(body) { return request('/api/offsite-appointments', { method: 'POST', body: body || {} }); }
  function assignOffsiteAppointment(id, body) { return request('/api/offsite-appointments/' + encodeURIComponent(id) + '/assignment', { method: 'POST', body: body || {} }); }
  function recordOffsiteAttendance(id, body) { return request('/api/offsite-appointments/' + encodeURIComponent(id) + '/attendance', { method: 'POST', body: body || {} }); }

  function offsiteRecord(kind, recordId) {
    if (kind !== 'offsite-clock' && kind !== 'offsite-bookings') throw new Error('Unsupported off-site record type');
    return request('/api/' + kind + '/' + encodeURIComponent(String(recordId || '')), { method: 'GET' });
  }

  function offsiteClockMine() {
    return request('/api/offsite-clock/mine', { method: 'GET' });
  }

  function offsiteClockPending() {
    return request('/api/offsite-clock/pending', { method: 'GET' });
  }

  function offsiteClockIn(body) {
    return request('/api/offsite-clock/clock-in', { method: 'POST', body: body || {} });
  }

  function offsiteClockLunchStart(body) {
    return request('/api/offsite-clock/lunch-start', { method: 'POST', body: body || {} });
  }

  function offsiteClockLunchEnd(body) {
    return request('/api/offsite-clock/lunch-end', { method: 'POST', body: body || {} });
  }

  function offsiteClockOut(body) {
    return request('/api/offsite-clock/clock-out', { method: 'POST', body: body || {} });
  }

  function offsiteClockDecision(entryId, body) {
    return request('/api/offsite-clock/' + encodeURIComponent(String(entryId || '')) + '/decision', { method: 'POST', body: body || {} });
  }

  function offsiteBookingsMine() {
    return request('/api/offsite-bookings/mine', { method: 'GET' });
  }

  function offsiteBookingsPending() {
    return request('/api/offsite-bookings/pending', { method: 'GET' });
  }

  function createOffsiteBooking(body) {
    return request('/api/offsite-bookings', { method: 'POST', body: body || {} });
  }

  function amendOffsiteBooking(bookingId, body) {
    return request('/api/offsite-bookings/' + encodeURIComponent(String(bookingId || '')), { method: 'PATCH', body: body || {} });
  }

  function offsiteBookingDecision(bookingId, body) {
    return request('/api/offsite-bookings/' + encodeURIComponent(String(bookingId || '')) + '/decision', { method: 'POST', body: body || {} });
  }

  function estimateIndexList() {
    return request("/api/estimates/index?limit=500", { method: "GET" });
  }

  function searchEstimateArchive(filters) {
    var params = new URLSearchParams();
    var values = filters && typeof filters === "object" ? filters : {};
    Object.keys(values).forEach(function (key) {
      var value = String(values[key] == null ? "" : values[key]).trim();
      if (value) params.set(key, value);
    });
    return request("/api/archive/estimates" + (params.toString() ? "?" + params.toString() : ""), { method: "GET" });
  }

  function jobCardArchiveSearch(filters) {
    var params = new URLSearchParams();
    var values = filters && typeof filters === "object" ? filters : {};
    Object.keys(values).forEach(function (key) {
      var value = String(values[key] == null ? "" : values[key]).trim();
      if (value) params.set(key, value);
    });
    return request("/api/job-cards/archive/search" + (params.toString() ? "?" + params.toString() : ""), { method: "GET" });
  }

  function getJobCardArchiveRecord(recordId) {
    return request("/api/job-cards/archive/" + encodeURIComponent(String(recordId || "")), { method: "GET" });
  }

  function reviewJobCardArchive(recordId, review) {
    return request("/api/job-cards/archive/" + encodeURIComponent(String(recordId || "")) + "/review", { method: "PATCH", body: review || {} });
  }

  function jobCardArchiveAccess() {
    return request("/api/job-cards/archive/access", { method: "GET" });
  }

  async function getJobCardArchiveContentUrl(recordId) {
    var endpoint = baseUrl();
    if (!endpoint) throw new Error("Protected portal archive is not configured");
    var headers = {};
    var requestedScopes = scopes();
    if (requestedScopes.length) {
      var auth = await authContext();
      if (!auth || typeof auth.acquireToken !== "function") throw new Error("Sign-in context unavailable");
      var token = await auth.acquireToken(requestedScopes);
      if (!token) throw new Error("Protected portal access token unavailable");
      headers.Authorization = "Bearer " + token;
    }
    var response = await fetch(endpoint + "/api/job-cards/archive/" + encodeURIComponent(String(recordId || "")) + "/content", {
      method: "GET", headers: headers, credentials: "include", cache: "no-store"
    });
    if (!response.ok) {
      var message = "Scanned job-card page could not be retrieved (" + response.status + ")";
      try { var body = await response.json(); if (body && body.error) message = body.error; } catch (_) {}
      throw new Error(message);
    }
    return URL.createObjectURL(await response.blob());
  }

  function startJobCardImportBatch(batch) {
    return request("/api/admin/job-card-batches/start", { method: "POST", body: batch || {} });
  }

  function jobCardImportBatchStatus(batchId) {
    return request("/api/admin/job-card-batches/" + encodeURIComponent(String(batchId || "")) + "/status", { method: "GET" });
  }

  function createJobCardUploadSession(session) {
    return request("/api/admin/job-card-upload-sessions", { method: "POST", body: session || {} });
  }

  function completeJobCardSourceUpload(sessionId) {
    return request("/api/admin/job-card-batches/complete", { method: "POST", body: { sessionId: String(sessionId || "") } });
  }

  function importJobCardPage(sessionId) {
    return request("/api/admin/job-cards/import", { method: "POST", body: { sessionId: String(sessionId || "") } });
  }

  function jobCardRecordAttachments(recordId) {
    return request("/api/records/" + encodeURIComponent(String(recordId || "")) + "/attachments", { method: "GET" });
  }

  function startJobCardRecordAttachment(recordId, metadata) {
    return request("/api/records/" + encodeURIComponent(String(recordId || "")) + "/attachments", { method: "POST", body: metadata || {} });
  }

  function uploadJobCardRecordAttachment(recordId, attachmentId, file, contentType) {
    var path = "/api/records/" + encodeURIComponent(String(recordId || "")) + "/attachments/" + encodeURIComponent(String(attachmentId || "")) + "/content";
    return request(path, { method: "PUT", rawBody: file, contentType: contentType || file && file.type || "application/octet-stream" });
  }

  function completeJobCardRecordAttachment(recordId, attachmentId) {
    return request("/api/records/" + encodeURIComponent(String(recordId || "")) + "/attachments/" + encodeURIComponent(String(attachmentId || "")) + "/complete", { method: "POST", body: {} });
  }

  async function fetchJobCardRecordAttachment(recordId, attachmentId) {
    var endpoint = baseUrl();
    if (!endpoint) throw new Error("Protected portal attachments are not configured");
    var headers = {};
    var requestedScopes = scopes();
    if (requestedScopes.length) {
      var auth = await authContext();
      if (!auth || typeof auth.acquireToken !== "function") throw new Error("Sign-in context unavailable");
      var token = await auth.acquireToken(requestedScopes);
      if (!token) throw new Error("Protected portal access token unavailable");
      headers.Authorization = "Bearer " + token;
    }
    var path = "/api/records/" + encodeURIComponent(String(recordId || "")) + "/attachments/" + encodeURIComponent(String(attachmentId || "")) + "/content";
    var response = await fetch(endpoint + path, { method: "GET", headers: headers, credentials: "include", cache: "no-store" });
    if (!response.ok) {
      var message = "Job-card attachment could not be opened (" + response.status + ")";
      try { var body = await response.json(); if (body && body.error) message = body.error; } catch (_) {}
      throw new Error(message);
    }
    return response.blob();
  }

  async function uploadJobCardFile(file, uploadUrl, onProgress) {
    var chunkBytes = 10 * 1024 * 1024;
    var totalBytes = Number(file && file.size) || 0;
    var url = String(uploadUrl || "");
    if (!file || !totalBytes || !/^https:\/\//i.test(url)) throw new Error("The SharePoint upload session is unavailable.");
    var offset = 0;
    var retries = 0;
    var pause = function (milliseconds) { return new Promise(function (resolve) { window.setTimeout(resolve, milliseconds); }); };
    var recoverOffset = async function () {
      var statusResponse;
      try { statusResponse = await fetch(url, { method: "GET", headers: { Accept: "application/json" }, cache: "no-store" }); }
      catch (_) { throw new Error("The SharePoint upload paused. Start the import again to retry this file."); }
      if (statusResponse.status === 404) return totalBytes;
      if (!statusResponse.ok) throw new Error("The SharePoint upload paused. Start the import again to retry this file.");
      var statusBody = await statusResponse.json().catch(function () { return {}; });
      var range = Array.isArray(statusBody.nextExpectedRanges) ? statusBody.nextExpectedRanges[0] : "";
      var parsed = String(range || "").match(/^(\d+)(?:-|$)/);
      if (!parsed) throw new Error("The SharePoint upload paused. Start the import again to retry this file.");
      return Math.min(totalBytes, Number(parsed[1]));
    };
    while (offset < totalBytes) {
      var end = Math.min(offset + chunkBytes, totalBytes);
      var response;
      try {
        response = await fetch(url, {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Range": "bytes " + offset + "-" + (end - 1) + "/" + totalBytes
          },
          body: file.slice(offset, end),
          cache: "no-store"
        });
      } catch (_) {
        retries += 1;
        if (retries > 5) throw new Error("The SharePoint upload paused after several connection retries. Retry the batch to continue.");
        var previousOffset = offset;
        offset = await recoverOffset();
        if (typeof onProgress === "function") onProgress(offset, totalBytes);
        if (offset === previousOffset) await pause(250 * retries);
        continue;
      }
      if (response.status === 416 || response.status === 429 || response.status >= 500) {
        retries += 1;
        if (retries > 5) throw new Error("The SharePoint upload paused after several connection retries. Retry the batch to continue.");
        var previousOffset = offset;
        offset = await recoverOffset();
        if (typeof onProgress === "function") onProgress(offset, totalBytes);
        if (offset === previousOffset) await pause(250 * retries);
        continue;
      }
      if (!response.ok) throw new Error("SharePoint rejected a job-card upload chunk (" + response.status + ").");
      retries = 0;
      var nextOffset = end;
      if (response.status === 202) {
        var body = await response.json().catch(function () { return {}; });
        var range = Array.isArray(body.nextExpectedRanges) ? body.nextExpectedRanges[0] : "";
        var parsed = String(range || "").match(/^(\d+)(?:-|$)/);
        if (parsed) nextOffset = Number(parsed[1]);
      } else if (response.status === 200 || response.status === 201) {
        nextOffset = totalBytes;
      }
      if (nextOffset <= offset && nextOffset < totalBytes) throw new Error("SharePoint did not advance the job-card upload.");
      offset = Math.min(totalBytes, nextOffset);
      if (typeof onProgress === "function") onProgress(offset, totalBytes);
    }
    return { uploadedBytes: totalBytes };
  }

  function getEstimateArchiveRecord(archiveId) {
    return request("/api/archive/estimates/" + encodeURIComponent(String(archiveId || "")), { method: "GET" });
  }

  function archiveAppEstimate(record) {
    return request("/api/archive/estimates/app", { method: "POST", body: record || {} });
  }

  function sendEstimate(record) {
    return request("/api/estimates/send", {
      method: "POST", body: record || {},
      requiredUpstreamScopes: Array.isArray(config.estimateSendScopes) ? config.estimateSendScopes : []
    });
  }

  async function getEstimateArchiveContent(archiveId, contentId, fileName) {
    var endpoint = baseUrl();
    if (!endpoint) throw new Error("Protected portal archive is not configured");
    var headers = {};
    var requestedScopes = scopes();
    if (requestedScopes.length) {
      var auth = await authContext();
      if (!auth || typeof auth.acquireToken !== "function") throw new Error("Sign-in context unavailable");
      var token = await auth.acquireToken(requestedScopes);
      if (!token) throw new Error("Protected portal access token unavailable");
      headers.Authorization = "Bearer " + token;
    }
    var path = "/api/archive/estimates/" + encodeURIComponent(String(archiveId || "")) + "/content/" + encodeURIComponent(String(contentId || ""));
    var response = await fetch(endpoint + path, { method: "GET", headers: headers, credentials: "include", cache: "no-store" });
    if (!response.ok) {
      var message = "Archived file could not be downloaded (" + response.status + ")";
      try { var body = await response.json(); if (body && body.error) message = body.error; } catch (_) {}
      throw new Error(message);
    }
    var disposition = response.headers.get("content-disposition") || "";
    var match = disposition.match(/filename="?([^";]+)"?/i);
    var name = String(fileName || (match && match[1]) || "archived-file").replace(/[\\/\r\n]/g, "_");
    var blob = await response.blob();
    var objectUrl = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = objectUrl;
    link.download = name;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(objectUrl); }, 1000);
  }

  async function fetchEstimateArchiveContent(archiveId, contentId) {
    var endpoint = baseUrl();
    if (!endpoint) throw new Error("Protected portal archive is not configured");
    var headers = {};
    var requestedScopes = scopes();
    if (requestedScopes.length) {
      var auth = await authContext();
      if (!auth || typeof auth.acquireToken !== "function") throw new Error("Sign-in context unavailable");
      var token = await auth.acquireToken(requestedScopes);
      if (!token) throw new Error("Protected portal access token unavailable");
      headers.Authorization = "Bearer " + token;
    }
    var path = "/api/archive/estimates/" + encodeURIComponent(String(archiveId || "")) + "/content/" + encodeURIComponent(String(contentId || ""));
    var response = await fetch(endpoint + path, { method: "GET", headers: headers, credentials: "include", cache: "no-store" });
    if (!response.ok) {
      var message = "Archived file could not be opened (" + response.status + ")";
      try { var body = await response.json(); if (body && body.error) message = body.error; } catch (_) {}
      throw new Error(message);
    }
    return response.blob();
  }

  function getProfile() {
    return request("/api/profile", { method: "GET" });
  }

  function saveProfile(profile) {
    var value = profile && typeof profile === "object" ? profile : {};
    var body = {};
    if (Object.prototype.hasOwnProperty.call(value, "name")) body.name = value.name || "";
    if (Object.prototype.hasOwnProperty.call(value, "notificationEmail")) body.notificationEmail = value.notificationEmail || "";
    if (Object.prototype.hasOwnProperty.call(value, "phone")) body.phone = value.phone;
    if (Object.prototype.hasOwnProperty.call(value, "notificationPreferences")) body.notificationPreferences = value.notificationPreferences;
    return request("/api/profile", { method: "PUT", body: body });
  }

  function dispatchCorrections(dryRun) {
    return request('/api/admin/dispatch-queue', { method: 'POST', body: { dryRun: dryRun === true } });
  }

  function correctionQueueStatus() {
    return request('/api/admin/dispatch-queue', { method: 'GET' });
  }

  function sendCorrectionNotice(id,attempts,review) {
    return request('/api/admin/timesheet-change-notice', { method: 'POST', body: {id:id,attempts:attempts,...(review?{review:review}:{})} });
  }

  function xeroConnect() {
    return request("/api/xero/connect", { method: "POST", body: {} });
  }

  function xeroStatus(verify) {
    return request("/api/xero/status" + (verify === false ? "?verify=0" : ""), { method: "GET" });
  }

  function xeroInvoices(tenantId, limit, page, status, refresh) {
    var params = new URLSearchParams();
    if (tenantId) params.set("tenantId", tenantId);
    if (limit) params.set("limit", String(limit));
    if (page) params.set("page", String(page));
    if (status) params.set("status", status);
    if (refresh) params.set("refresh", "1");
    return request("/api/xero/invoices" + (params.toString() ? "?" + params.toString() : ""), { method: "GET" });
  }

  function xeroReceivablesArchivePage(page, tenantId) { return request('/api/xero/invoices?archiveOnly=1&limit=100&page=' + encodeURIComponent(page) + (tenantId ? '&tenantId=' + encodeURIComponent(tenantId) : ''), {method:'GET'}); }
  function xeroReceivablesPage(page, tenantId, cacheRun) {
    return request("/api/xero/invoices?live=1&limit=" + (cacheRun ? 500 : 100) + "&page=" + encodeURIComponent(page) + (tenantId ? "&tenantId=" + encodeURIComponent(tenantId) : "") + (cacheRun ? "&cacheRun=" + encodeURIComponent(cacheRun) : ""), { method: "GET" });
  }

  function receivablesSharedCache(tenantId) {
    return request('/api/xero/receivables/shared-cache' + (tenantId ? '?tenantId=' + encodeURIComponent(tenantId) : ''), {method:'GET'});
  }
  function updateReceivablesSharedCache(body) {
    return request('/api/xero/receivables/shared-cache', {method:'POST',body:body});
  }
  function receivablesCellRecords(tenantId) { return request('/api/xero/receivables/cell-records?tenantId=' + encodeURIComponent(tenantId)); }
  function addReceivablesCellRecord(tenantId, invoiceId, data) { return request('/api/xero/receivables/cell-records/' + encodeURIComponent(invoiceId), {method:'POST',body:Object.assign({},data,{tenant_id:tenantId})}); }
  function updateReceivablesCellRecord(tenantId, id, data) { return request('/api/xero/receivables/cell-records/' + encodeURIComponent(id) + '?tenantId=' + encodeURIComponent(tenantId), {method:'PUT',body:Object.assign({},data,{tenant_id:tenantId})}); }
  function removeReceivablesCellRecord(tenantId, id) { return request('/api/xero/receivables/cell-records/' + encodeURIComponent(id) + '?tenantId=' + encodeURIComponent(tenantId), {method:'DELETE'}); }
  function receivablesCellImage(tenantId, id) { return request('/api/xero/receivables/cell-records/' + encodeURIComponent(id) + '/image?tenantId=' + encodeURIComponent(tenantId)); }
  function receivablesFollowups(tenantId) {
    return request('/api/xero/receivables/followups?tenantId=' + encodeURIComponent(tenantId), { method:'GET' });
  }
  function receivablesReconciliation(tenantId, invoiceId) {
    return request('/api/xero/receivables/reconciliation/' + encodeURIComponent(invoiceId) + '?tenantId=' + encodeURIComponent(tenantId), {method:'GET'});
  }
  function saveReceivablesFollowup(tenantId, invoiceId, data) {
    return request('/api/xero/receivables/followups/' + encodeURIComponent(invoiceId), { method:'PUT', body:Object.assign({}, data, {tenant_id:tenantId}) });
  }
  function xeroSetupData(tenantId) {
    var params = new URLSearchParams();
    if (tenantId) params.set("tenantId", tenantId);
    return request("/api/xero/setup-data" + (params.toString() ? "?" + params.toString() : ""), { method: "GET" });
  }

  function xeroRecords(query, limit, offset) {
    var params = new URLSearchParams();
    if (query) params.set("q", query);
    if (limit) params.set("limit", String(limit));
    if (offset != null) params.set("offset", String(offset));
    return request("/api/xero/records" + (params.toString() ? "?" + params.toString() : ""), { method: "GET" });
  }

  function xeroInvoice(invoiceId, tenantId) {
    var params = new URLSearchParams();
    if (tenantId) params.set("tenantId", tenantId);
    return request("/api/xero/invoices/" + encodeURIComponent(invoiceId) + (params.toString() ? "?" + params.toString() : ""), { method: "GET" });
  }

  function xeroCreateInvoice(body) {
    return request("/api/xero/invoices", { method: "POST", body: body || {} });
  }

  function xeroUpdateInvoice(invoiceId, body) {
    return request("/api/xero/invoices/" + encodeURIComponent(invoiceId), { method: "PATCH", body: body || {} });
  }

  function xeroSendInvoice(invoiceId, tenantId) {
    return request("/api/xero/invoices/" + encodeURIComponent(invoiceId) + "/send", { method: "POST", body: { tenantId: tenantId || "" } });
  }

  function xeroDeleteInvoice(invoiceId, tenantId) {
    return request("/api/xero/invoices/" + encodeURIComponent(invoiceId) + "/delete", { method: "POST", body: { tenantId: tenantId || "" } });
  }

  function xeroLinkInvoice(invoiceId, recordIds, tenantId) {
    return request("/api/xero/invoices/" + encodeURIComponent(invoiceId) + "/links", { method: "POST", body: { tenantId: tenantId || "", recordIds: Array.isArray(recordIds) ? recordIds : [] } });
  }

  function xeroInvoiceLinks(invoiceId, tenantId) {
    var params = new URLSearchParams();
    if (tenantId) params.set("tenantId", tenantId);
    return request("/api/xero/invoices/" + encodeURIComponent(invoiceId) + "/links" + (params.toString() ? "?" + params.toString() : ""), { method: "GET" });
  }

  function linkArchivedJobCardInvoice(recordId, invoiceNumber) {
    return request('/api/job-cards/archive/' + encodeURIComponent(recordId) + '/invoice-link', { method: 'POST', body: { invoiceNumber: invoiceNumber } });
  }

  function linkSubmittedJobCardInvoice(recordId, invoiceNumber, tenantId) {
    return request('/api/records/job-cards/' + encodeURIComponent(recordId) + '/invoice-link', { method: 'POST', body: { invoiceNumber: invoiceNumber, tenantId: tenantId || '' } });
  }

  function recordInvoiceLinks(kind, recordId) {
    return request("/api/records/" + encodeURIComponent(kind) + "/" + encodeURIComponent(recordId) + "/invoices", { method: "GET" });
  }

  function estimateIndexUpsert(estimate) {
    return request("/api/estimates/index", { method: "POST", body: estimate || {} });
  }

  function xeroLookupInvoice(invoiceNumber, tenantId) {
    return request("/api/xero/invoices/lookup", { method: "POST", body: { invoiceNumber: invoiceNumber, tenantId: tenantId || "" } });
  }

  function xeroSyncJobCard(recordId, invoiceNumber, tenantId) {
    return request("/api/xero/job-cards/" + encodeURIComponent(recordId) + "/sync", { method: "POST", body: { invoiceNumber: invoiceNumber || "", tenantId: tenantId || "" } });
  }

  window.GMTPortalApi = {
    enabled: enabled,
    request: request,
    access: access,
    enquiryQueueStatus: enquiryQueueStatus,
    retryEnquiryQueue: retryEnquiryQueue,
    requestApprovals: requestApprovals,
    decideRequest: decideRequest,
    requestOutcome: requestOutcome,
    portalTasks: portalTasks,
    portalTaskStaff: portalTaskStaff,
    portalTaskProgress: portalTaskProgress,
    portalTaskAssignment: portalTaskAssignment,
    portalTaskDetails: portalTaskDetails,
    portalTaskDelete: portalTaskDelete,
    announcement: announcement,
    saveAnnouncement: saveAnnouncement,
    appearance: appearance,
    personalPortalDesign: personalPortalDesign,
    savePersonalPortalDesign: savePersonalPortalDesign,
    adminAppearance: adminAppearance,
    saveAppearance: saveAppearance,
    inheritAppearance: inheritAppearance,
    adminUsers: adminUsers,
    updateUserAccess: updateUserAccess,
    payMonthStarts: payMonthStarts,
    setPayMonthStart: setPayMonthStart,
    taskStaff: taskStaff,
    taskLinkCandidates: taskLinkCandidates,
    connectTaskSharePoint: connectTaskSharePoint,
    taskEstimateIndexRecord: taskEstimateIndexRecord,
    taskSharePointTimesheet: taskSharePointTimesheet,
    taskLinkAdd: taskLinkAdd,
    taskLinkList: taskLinkList,
    taskProgress: taskProgress,
    taskAssignment: taskAssignment,
    taskAttachmentList: taskAttachmentList,
    taskAttachmentDownload: taskAttachmentDownload,
    taskAttachmentStart: taskAttachmentStart,
    taskAttachmentUpload: taskAttachmentUpload,
    taskAttachmentCancel: taskAttachmentCancel,
    importedInvoices: importedInvoices,
    importDocuments: importDocuments,
    documentTimesheetTarget: documentTimesheetTarget,
    createTimesheetOriginalIntent: createTimesheetOriginalIntent,
    uploadTimesheetOriginal: uploadTimesheetOriginal,
    downloadPrivateTimesheetOriginal: downloadPrivateTimesheetOriginal,
    fileImportedOriginal: fileImportedOriginal,
    getImportedOriginal: getImportedOriginal,
    listSharedImportedOriginals: listSharedImportedOriginals,
    saveRecord: saveRecord,
    updateRecord: updateRecord,
    queueAttachments: queueAttachments,
    getRecord: getRecord,
    deleteRecord: deleteRecord,
    deleteTask: deleteTask,
    history: history,
    offsiteAppointments: offsiteAppointments,
    createOffsiteAppointment: createOffsiteAppointment,
    assignOffsiteAppointment: assignOffsiteAppointment,
    recordOffsiteAttendance: recordOffsiteAttendance,
    offsiteRecord: offsiteRecord,
    offsiteClockMine: offsiteClockMine,
    offsiteClockPending: offsiteClockPending,
    offsiteClockIn: offsiteClockIn,
    offsiteClockLunchStart: offsiteClockLunchStart,
    offsiteClockLunchEnd: offsiteClockLunchEnd,
    offsiteClockOut: offsiteClockOut,
    offsiteClockDecision: offsiteClockDecision,
    offsiteBookingsMine: offsiteBookingsMine,
    offsiteBookingsPending: offsiteBookingsPending,
    createOffsiteBooking: createOffsiteBooking,
    amendOffsiteBooking: amendOffsiteBooking,
    offsiteBookingDecision: offsiteBookingDecision,
    estimateIndexList: estimateIndexList,
    searchEstimateArchive: searchEstimateArchive,
    jobCardArchiveSearch: jobCardArchiveSearch,
    getJobCardArchiveRecord: getJobCardArchiveRecord,
    reviewJobCardArchive: reviewJobCardArchive,
    jobCardArchiveAccess: jobCardArchiveAccess,
    getJobCardArchiveContentUrl: getJobCardArchiveContentUrl,
    startJobCardImportBatch: startJobCardImportBatch,
    jobCardImportBatchStatus: jobCardImportBatchStatus,
    createJobCardUploadSession: createJobCardUploadSession,
    completeJobCardSourceUpload: completeJobCardSourceUpload,
    importJobCardPage: importJobCardPage,
    jobCardRecordAttachments: jobCardRecordAttachments,
    startJobCardRecordAttachment: startJobCardRecordAttachment,
    uploadJobCardRecordAttachment: uploadJobCardRecordAttachment,
    completeJobCardRecordAttachment: completeJobCardRecordAttachment,
    fetchJobCardRecordAttachment: fetchJobCardRecordAttachment,
    uploadJobCardFile: uploadJobCardFile,
    getEstimateArchiveRecord: getEstimateArchiveRecord,
    getEstimateArchiveContent: getEstimateArchiveContent,
    fetchEstimateArchiveContent: fetchEstimateArchiveContent,
    archiveAppEstimate: archiveAppEstimate,
    sendEstimate: sendEstimate,
    getProfile: getProfile,
    saveProfile: saveProfile,
    dispatchCorrections: dispatchCorrections,
    correctionQueueStatus: correctionQueueStatus,
    sendCorrectionNotice: sendCorrectionNotice,
    xeroConnect: xeroConnect,
    xeroStatus: xeroStatus,
    xeroInvoices: xeroInvoices,
    xeroReceivablesPage: xeroReceivablesPage,
    xeroReceivablesArchivePage: xeroReceivablesArchivePage,
    receivablesSharedCache: receivablesSharedCache,
    updateReceivablesSharedCache: updateReceivablesSharedCache,
    receivablesCellRecords: receivablesCellRecords,
    addReceivablesCellRecord: addReceivablesCellRecord,
    updateReceivablesCellRecord: updateReceivablesCellRecord,
    receivablesCellImage: receivablesCellImage,
    removeReceivablesCellRecord: removeReceivablesCellRecord,
    receivablesFollowups: receivablesFollowups,
    receivablesReconciliation: receivablesReconciliation,
    saveReceivablesFollowup: saveReceivablesFollowup,
    xeroSetupData: xeroSetupData,
    xeroRecords: xeroRecords,
    xeroInvoice: xeroInvoice,
    xeroCreateInvoice: xeroCreateInvoice,
    xeroUpdateInvoice: xeroUpdateInvoice,
    xeroSendInvoice: xeroSendInvoice,
    xeroDeleteInvoice: xeroDeleteInvoice,
    xeroLinkInvoice: xeroLinkInvoice,
    xeroInvoiceLinks: xeroInvoiceLinks,
    recordInvoiceLinks: recordInvoiceLinks,
    linkArchivedJobCardInvoice: linkArchivedJobCardInvoice,
    linkSubmittedJobCardInvoice: linkSubmittedJobCardInvoice,
    estimateIndexUpsert: estimateIndexUpsert,
    xeroLookupInvoice: xeroLookupInvoice,
    xeroSyncJobCard: xeroSyncJobCard
  };
}());
