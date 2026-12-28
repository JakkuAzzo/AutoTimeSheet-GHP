import { loadTaskDirectory, applyTaskDirectory } from './task-directory.js';
import { taskSyncProvider, drainTaskSync, taskSyncSummary, reconcileTaskSyncOperation, retryFailedTaskSync } from './task-sync-runtime.js';
import { estimateIndexReference, isEstimateIndexReference } from './task-estimate-index.js';
import { eligibleSharePointTimesheets, findSharePointTimesheet } from './task-sharepoint-timesheets.js';
import { createDelegatedSharePointVerifier } from './task-sharepoint-delegated-access.js';
import { ingestFlowEnquiry } from './enquiry-flow-intake.js';
import { MAX_ENQUIRY_MESSAGE_CHARS, MAX_TASK_BODY_CHARS, TASK_BODY_PREVIEW_CHARS } from './task-body-limits.js';
import { enquiryTaskQueueConfig, processEnquiryTaskQueue } from './enquiry-task-queue.js';
import { taskRecordLinksEndpoint } from './task-record-links.js';
import { createTaskInvoiceLookup } from './task-invoice-lookup.js';
import { taskAttachmentsEndpoint } from './task-attachments.js';
import { canReadTask, taskVisibilityPredicate, sharedTaskScopePredicate, validateTaskAudience } from './task-visibility.js';
import {readPersonalDesign, savePersonalDesign} from './personal-portal-design.js';
import { readAppearance, manageAppearance, effectivePersonalAppearance } from './website-appearance.js';
import { currentAnnouncement, manageAnnouncement } from './public-announcements.js';
import { offsiteAppointmentsEndpoint } from './offsite-appointments.js';
import { requestApprovalsEndpoint } from './request-approvals.js';
import { portalTaskManagementEndpoint } from './portal-task-management.js';
import { addCellRecord, listCellRecords, removeCellRecord, updateCellRecord, validateCellRecord } from './receivables-cell-records.js';
import { fiveYearCutoff, refreshFromXero, signPage, verifyPages, publishPointer, validateSnapshotRows, checkBaselineFromXero } from './receivables-shared-cache.js';
import { listFollowups, saveFollowup } from './receivables-followup.js';
import { readInvoiceReconciliation } from './receivables-reconciliation.js';
import payPeriods from '../../pay-periods.js';
import { deduplicateProviderRecords, removeStaleAbsenceRows } from './provider-reconciliation.js';
import { canonicalEstimateInput, createEstimateIndexStore, correlateEstimateRecords } from './estimate-index.js';
import { normalizeEstimateArchiveRecord, queryEstimateArchive, upsertEstimateArchive, upsertEstimateAssociation } from './estimate-archive.js';
import { linkArchivedJobCardInvoice, linkSubmittedJobCardInvoice } from './job-card-invoice-link.js';
import { getJobCardArchiveRecord, getJobCardBatch, jobCardBatchStatus, normalizeJobCardEntry, queryJobCardArchive, reviewJobCardArchive, startJobCardBatch, upsertJobCardArchive, upsertJobCardSourceFile } from './job-card-archive.js';
import { offsiteClockEndpoint } from './offsite-clock.js';
import { completeJobCardAttachmentUpload, expireJobCardAttachmentUploadSession, findCompletedJobCardAttachment, getJobCardAttachment, getJobCardAttachmentUploadSession, listJobCardAttachments, normalizeJobCardAttachmentMetadata, readJobCardAttachmentBytes, reserveJobCardAttachmentUploadSession } from './job-card-attachments.js';

const ALLOWED_KINDS = new Set(['timesheets', 'clock', 'estimates', 'job-cards', 'calendar', 'tasks', 'audit', 'enquiries']);
const MAX_BODY_BYTES = 1_300_000;
const MAX_TIMESHEET_RECEIPT_BYTES = 32_768;
const MAX_RECORD_ID = 180;
const MAX_TEXT = 6000;
const MAX_ATTACHMENT_BYTES = 220_000;
const MAX_ATTACHMENT_TOTAL_BYTES = 700_000;
const MAX_QUEUE_BATCH = 25;
const MAX_PROFILE_NAME = 240;
const MAX_PROFILE_EMAIL = 320;
const ATTACHMENT_FIELDS = new Set(['attachment_record', 'attachment', 'attachment_csv', 'attachment_calendar_sync']);
const SAFE_PAYROLL_ROW_KEYS = new Set(['Absence reason', 'Total hours', 'Total minutes', 'Worked hours', 'Worked minutes', 'Basic hours', 'Basic minutes', 'OT x1.5 hours', 'OT x1.5 minutes', 'OT x2.0 hours', 'OT x2.0 minutes', 'Weighted hours']);
const JWKS_CACHE = new Map();
const SHAREPOINT_TOKEN_CACHE = new Map();
const SHAREPOINT_FOLDER_CACHE = new Set();

function now() {
  return new Date().toISOString();
}

function json(data, status = 200, origin = '', extraHeaders = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    vary: 'Origin'
  };
  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
  }
  Object.entries(extraHeaders || {}).forEach(([name, value]) => { headers[name] = value; });
  return new Response(JSON.stringify(data), { status, headers });
}

function corsHeaders(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'Authorization, X-GMT-Upstream-Authorization, X-GMT-SharePoint-Authorization, Content-Type, Accept',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'cache-control': 'no-store',
    vary: 'Origin'
  };
}

function base64UrlDecode(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function base64UrlEncode(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value || []);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomBase64Url(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function sha256Base64Url(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value || '')));
  return base64UrlEncode(new Uint8Array(bytes));
}

function decodeJsonPart(value) {
  return JSON.parse(new TextDecoder().decode(base64UrlDecode(value)));
}

function constantTimeEqual(left, right) {
  const a = new TextEncoder().encode(String(left || ''));
  const b = new TextEncoder().encode(String(right || ''));
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i] ^ b[i];
  return difference === 0;
}

function csvSet(value) {
  return new Set(String(value || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean));
}

function audienceValue(value) {
  return String(value || '').trim().toLowerCase().replace(/\/+$/, '');
}

function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  if (!origin) return '';
  const allowed = csvSet(env.ALLOWED_ORIGINS);
  return allowed.has(origin.toLowerCase()) ? origin : null;
}

function bearerToken(request, headerName = 'Authorization') {
  const value = request.headers.get(headerName) || '';
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function signingKey(tenantId, kid) {
  const cacheKey = `${tenantId}:${kid}`;
  if (JWKS_CACHE.has(cacheKey)) return JWKS_CACHE.get(cacheKey);
  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/discovery/v2.0/keys`, {
    headers: { accept: 'application/json' },
    cf: { cacheTtl: 3600, cacheEverything: true }
  });
  if (!response.ok) throw new Error('Microsoft signing keys unavailable');
  const body = await response.json();
  const jwk = Array.isArray(body.keys) ? body.keys.find((item) => item.kid === kid) : null;
  if (!jwk) throw new Error('Microsoft signing key not found');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  JWKS_CACHE.set(cacheKey, key);
  return key;
}

function tokenIdentity(claims, env) {
  const tenantId = String(env.ENTRA_TENANT_ID || '').trim().toLowerCase();
  const tokenTenant = String(claims.tid || '').trim().toLowerCase();
  if (!tenantId || !tokenTenant || !constantTimeEqual(tokenTenant, tenantId)) throw new Error('Wrong Microsoft tenant');
  const audiences = new Set(String(env.ENTRA_AUDIENCES || '').split(',').map(audienceValue).filter(Boolean));
  if (!audiences.size || !audiences.has(audienceValue(claims.aud))) throw new Error('Token audience is not permitted');
  const expectedIssuers = new Set([
    `https://login.microsoftonline.com/${tenantId}/v2.0`,
    `https://sts.windows.net/${tenantId}/`
  ]);
  if (!expectedIssuers.has(String(claims.iss || '').toLowerCase())) throw new Error('Token issuer is not permitted');
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) < nowSeconds - 60) throw new Error('Token has expired');
  if (claims.nbf && Number(claims.nbf) > nowSeconds + 60) throw new Error('Token is not active');
  const oid = String(claims.oid || '').trim();
  const upn = String(claims.preferred_username || claims.upn || claims.email || '').trim().toLowerCase();
  if (!oid || !upn) throw new Error('Token has no employee identity');
  const adminUpns = new Set([...csvSet(env.ADMIN_UPNS), ...csvSet(env.ADDITIONAL_ADMIN_UPNS)]);
  const adminOids = csvSet(env.ADMIN_OIDS);
  const adminGroups = csvSet(env.ADMIN_GROUP_IDS);
  const engineerGroups = csvSet(env.ENGINEER_GROUP_IDS);
  const timesheetViewerUpns = csvSet(env.TIMESHEET_VIEWER_UPNS);
  const submissionsAdminUpns = csvSet(env.SUBMISSIONS_ADMIN_UPNS);
  const requestApproverUpns = csvSet(env.REQUEST_APPROVER_UPNS);
  const payMonthStartAdminUpns = csvSet(env.PAY_MONTH_START_ADMIN_UPNS);
  const jobCardAdminUpns = csvSet(env.JOB_CARD_ADMIN_UPNS);
  const operationsAdminUpns = csvSet(env.OPERATIONS_ADMIN_UPNS);
  const hrAdminUpns = csvSet(env.HR_ADMIN_UPNS);
  const xeroAdminUpns = csvSet(env.XERO_ADMIN_UPNS);
  const offsiteDutyManagerUpns = csvSet(env.OFFSITE_DUTY_MANAGER_UPNS);
  const groups = Array.isArray(claims.groups) ? claims.groups.map((item) => String(item).toLowerCase()) : [];
  const isAdmin = adminUpns.has(upn) || adminOids.has(oid.toLowerCase()) || groups.some((group) => adminGroups.has(group));
  const isHrAdmin = isAdmin || hrAdminUpns.has(upn);
  const isSubmissionAdmin = submissionsAdminUpns.has(upn);
  return {
    oid,
    upn,
    taskStaffUpns: [...csvSet(env.TASK_STAFF_UPNS)],
    name: String(claims.name || '').trim(),
    aud: audienceValue(claims.aud),
    clientId: String(claims.azp || claims.appid || '').trim().toLowerCase(),
    scopes: typeof claims.scp === 'string' ? claims.scp.split(/\s+/).filter(Boolean) : [],
    tid: tokenTenant,
    isAdmin,
    isEngineer: groups.some((group) => engineerGroups.has(group)),
    isHrAdmin,
    isTimesheetViewer: timesheetViewerUpns.has(upn),
    isSubmissionAdmin,
    canReviewRequests: isAdmin || isSubmissionAdmin || requestApproverUpns.has(upn),
    canReviewOffsite: offsiteDutyManagerUpns.has(upn),
    canManagePayMonthStarts: payMonthStartAdminUpns.has(upn),
    isXeroAdmin: isAdmin || xeroAdminUpns.has(upn),
    isOperationsAdmin: isAdmin || operationsAdminUpns.has(upn),
    isJobCardAdmin: isAdmin || operationsAdminUpns.has(upn) || jobCardAdminUpns.has(upn)
  };
}

function canViewAllRecords(identity, kind = '') {
  const category = canonicalKind(kind);
  if (!identity) return false;
  if (identity.isSubmissionAdmin === true) return true;
  if (category === 'timesheets' || category === 'clock') return identity.isTimesheetViewer === true;
  return Boolean(identity.isAdmin || (category === 'job-cards' && !identity.isHrAdmin) || (identity.isHrAdmin && category === 'calendar') || (identity.isOperationsAdmin && category !== 'timesheets' && category !== 'clock') || (category === 'job-cards' && identity.isJobCardAdmin));
}

// Returns null for legacy task records. New task audiences are always checked
// before role grants; a malformed stored payload is not treated as public.
function managedTaskReadDecision(identity, row) {
  if (!row || canonicalKind(row.kind || row.action) !== 'tasks') return null;
  let payload = row.payload;
  if (Object.hasOwn(row, 'payload_json')) {
    if (typeof row.payload_json !== 'string') return false;
    try { payload = JSON.parse(row.payload_json); } catch (_) { return false; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (!Object.hasOwn(payload, 'taskVisibility')) return null;
  return canReadTask(identity, { owner_oid: row.owner_oid, payload }, identity?.taskStaffUpns);
}

function canAccessRecord(identity, row) {
  if (!identity || !row) return false;
  const taskDecision = managedTaskReadDecision(identity, row);
  if (taskDecision !== null) return taskDecision;
  if (identity.isSubmissionAdmin === true) return true;
  const category = canonicalKind(row.kind);
  const ownRecord = row.owner_oid === identity.oid || (category === 'timesheets' && row.action === 'pay_month_correction' && row.owner_upn?.toLowerCase() === identity.upn?.toLowerCase());
  if (category === 'timesheets' || category === 'clock') return Boolean(ownRecord || (identity.isAdmin && identity.isTimesheetViewer === true));
  return Boolean(ownRecord || identity.isAdmin || (identity.isOperationsAdmin && category !== 'timesheets' && category !== 'clock') || (category === 'job-cards' && identity.isJobCardAdmin));
}

function recordPayMonthKey(row, payPeriods = defaultPayPeriods()) {
  if (!row) return '';
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : payloadObject(row);
  const declared = text(payload.payMonth || payload.pay_month, '', 7);
  if (row.action === 'pay_month_correction' && /^\d{4}-\d{2}$/.test(declared)) return declared;
  const dates = Array.isArray(payload.rows) ? payload.rows.map((entry) => text(entry?.date, '', 10)).filter(Boolean) : [];
  return payCycleKeyForDate(dates[0] || payload.date || row.record_date || row.start_date || row.end_date, payPeriods) || declared;
}

function isOwnerRecord(identity, row) {
  if (!identity || !row) return false;
  const category = canonicalKind(row.kind);
  return row.owner_oid === identity.oid
    || text(row.employee_upn || row.employee_email || '', '', 320).toLowerCase() === identity.upn?.toLowerCase()
    || (category === 'timesheets' && row.action === 'pay_month_correction' && row.owner_upn?.toLowerCase() === identity.upn?.toLowerCase());
}

function canEditRecord(identity, row, nowDate = new Date(), payPeriods = defaultPayPeriods()) {
  if (!identity || !row) return false;
  const taskDecision = managedTaskReadDecision(identity, row);
  if (taskDecision !== null) return taskDecision && canManageTask(identity, row);
  if (identity.isSubmissionAdmin === true) return true;
  const category = canonicalKind(row.kind);
  if (category === 'timesheets' || category === 'clock') {
    const owner = isOwnerRecord(identity, row);
    const currentPayMonth = recordPayMonthKey(row, payPeriods) === payCycleKeyForDate(londonDateKey(nowDate, 'Europe/London'), payPeriods);
    if (owner) return currentPayMonth;
    // Preserve the existing limited Accounts viewer path for other full admins.
    return identity.isAdmin === true && identity.isTimesheetViewer === true
      && isCurrentPayMonthRecord(row, 'Europe/London', nowDate, payPeriods);
  }
  return Boolean(isOwnerRecord(identity, row) || identity.isAdmin
    || (identity.isOperationsAdmin && category !== 'timesheets' && category !== 'clock')
    || (category === 'job-cards' && identity.isJobCardAdmin));
}

function canReadHistoryRecord(identity, row) {
  if (!identity || !row) return false;
  const taskDecision = managedTaskReadDecision(identity, row);
  if (taskDecision !== null) return taskDecision;
  if (identity.isSubmissionAdmin === true) return true;
  const category = canonicalKind(row.kind || row.action);
  const employeeUpn = text(row.employee_upn || row.employee_email || row.employeeEmail || row.owner_upn, '', 320).toLowerCase();
  const employeeName = text(row.employee_name || row.employeeName, '', 240).toLowerCase();
  const ownRecord = employeeUpn
    ? employeeUpn === identity.upn
    : Boolean(identity.name && employeeName && employeeName === identity.name.toLowerCase());
  if (category === 'timesheets' || category === 'clock') return identity.isTimesheetViewer === true || ownRecord;
  if (identity.isAdmin || identity.isOperationsAdmin) return true;
  if (category === 'job-cards' || (identity.isHrAdmin && category === 'calendar')) return true;
  return ownRecord;
}

function canViewRecord(identity, row) {
  const taskDecision = managedTaskReadDecision(identity, row);
  if (taskDecision !== null) return taskDecision;
  return Boolean(identity && row && (canAccessRecord(identity, row) || canViewAllRecords(identity, row.kind)));
}

async function authenticateToken(token, env) {
  if (!token) throw Object.assign(new Error('Authentication required'), { status: 401 });
  const pieces = token.split('.');
  if (pieces.length !== 3) throw Object.assign(new Error('Invalid authentication token'), { status: 401 });
  let header;
  let claims;
  try {
    header = decodeJsonPart(pieces[0]);
    claims = decodeJsonPart(pieces[1]);
  } catch (_) {
    throw Object.assign(new Error('Invalid authentication token'), { status: 401 });
  }
  if (header.alg !== 'RS256' || !header.kid) throw Object.assign(new Error('Unsupported authentication token'), { status: 401 });
  const key = await signingKey(env.ENTRA_TENANT_ID, header.kid);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64UrlDecode(pieces[2]), new TextEncoder().encode(`${pieces[0]}.${pieces[1]}`));
  if (!valid) throw Object.assign(new Error('Invalid authentication token'), { status: 401 });
  try {
    return tokenIdentity(claims, env);
  } catch (error) {
    throw Object.assign(new Error(error.message || 'Unauthorised'), { status: 401 });
  }
}

async function authenticate(request, env) {
  const identity = await authenticateToken(bearerToken(request), env);
  if (!env.DB) return identity;
  try {
    const result = await env.DB.prepare('SELECT role FROM portal_access_assignments WHERE owner_oid = ? AND owner_upn = ?').bind(identity.oid, identity.upn).all();
    const roles = new Set((result.results || []).map((row) => String(row.role || '')));
    identity.assignedRoles = Array.from(roles);
    identity.isHrAdmin = identity.isHrAdmin || roles.has('hr');
    identity.isXeroAdmin = identity.isXeroAdmin || roles.has('xero');
    identity.isOperationsAdmin = identity.isOperationsAdmin || roles.has('operations');
    identity.isJobCardAdmin = identity.isJobCardAdmin || roles.has('job-card');
  } catch (_) {
    // Missing migration or temporary D1 failure grants no additional roles.
    identity.assignedRoles = [];
  }
  return identity;
}

async function authenticateFlowToken(request, env, portalIdentity) {
  const token = bearerToken(request, 'X-GMT-Upstream-Authorization');
  if (!token) throw Object.assign(new Error('A signed-in employee Flow Service token is required'), { status: 401 });
  const pieces = token.split('.');
  if (pieces.length !== 3) throw Object.assign(new Error('Invalid Flow Service token'), { status: 401 });
  let header;
  let claims;
  try {
    header = decodeJsonPart(pieces[0]);
    claims = decodeJsonPart(pieces[1]);
  } catch (_) {
    throw Object.assign(new Error('Invalid Flow Service token'), { status: 401 });
  }
  if (header.alg !== 'RS256' || !header.kid) throw Object.assign(new Error('Unsupported Flow Service token'), { status: 401 });
  let validSignature = false;
  try {
    const key = await signingKey(env.ENTRA_TENANT_ID, header.kid);
    validSignature = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64UrlDecode(pieces[2]), new TextEncoder().encode(`${pieces[0]}.${pieces[1]}`));
  } catch (_) {
    validSignature = false;
  }
  if (!validSignature) throw Object.assign(new Error('Invalid Flow Service token'), { status: 401 });
  const tenantId = String(env.ENTRA_TENANT_ID || '').trim().toLowerCase();
  const tokenTenant = String(claims.tid || '').trim().toLowerCase();
  if (!tenantId || tokenTenant !== tenantId) throw Object.assign(new Error('Flow Service token is from the wrong tenant'), { status: 403 });
  if (String(claims.aud || '') !== 'https://service.flow.microsoft.com/') throw Object.assign(new Error('Flow Service token has the wrong audience'), { status: 403 });
  const expectedIssuers = new Set([
    `https://login.microsoftonline.com/${tenantId}/v2.0`,
    `https://sts.windows.net/${tenantId}/`
  ]);
  if (!expectedIssuers.has(String(claims.iss || '').toLowerCase())) throw Object.assign(new Error('Flow Service token issuer is not permitted'), { status: 403 });
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) < nowSeconds - 60 || (claims.nbf && Number(claims.nbf) > nowSeconds + 60)) {
    throw Object.assign(new Error('Flow Service token is not currently valid'), { status: 401 });
  }
  if (!claims.oid || String(claims.oid).toLowerCase() !== String(portalIdentity?.oid || '').toLowerCase()) {
    throw Object.assign(new Error('Flow Service token must belong to the signed-in portal user'), { status: 403 });
  }
  return token;
}

function text(value, fallback = '', max = MAX_TEXT) {
  const result = String(value == null ? fallback : value).trim();
  return result.slice(0, max);
}

function httpUrl(value, max = 2000) {
  const candidate = text(value, '', max);
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? candidate : '';
  } catch (_) {
    return '';
  }
}

function profileDisplayName(value, fallback = '') {
  const candidate = text(value, fallback, MAX_PROFILE_NAME);
  // A missing Entra display name can be returned as the sign-in address. It
  // is useful as an identity fallback, but it must not be saved as a full name.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? '' : candidate;
}

function profileNotificationEmail(value) {
  const candidate = text(value, '', MAX_PROFILE_EMAIL);
  if (!candidate) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
    throw Object.assign(new Error('Enter a valid personal email address.'), { status: 400 });
  }
  return candidate;
}

const PROFILE_PREFERENCE_KEYS = ['timesheetCopies', 'tasks', 'calendar', 'jobCards', 'estimates', 'enquiries', 'invoices', 'timesheetChanges'];
function profilePreferences(value) {
  let parsed = value;
  if (typeof value === 'string') { try { parsed = JSON.parse(value); } catch (_) { parsed = {}; } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
  return Object.fromEntries(PROFILE_PREFERENCE_KEYS.map(key => [key, parsed[key] !== false]));
}
function validateProfilePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !PROFILE_PREFERENCE_KEYS.includes(key) || typeof value[key] !== 'boolean')) {
    throw Object.assign(new Error('Invalid notification preferences.'), { status: 400 });
  }
  return value;
}

function profileView(identity, row = null) {
  return {
    name: row ? text(row.display_name, '', MAX_PROFILE_NAME) : profileDisplayName(identity.name),
    username: identity.upn,
    notificationEmail: row ? text(row.notification_email, '', MAX_PROFILE_EMAIL) : '',
    phone: row ? text(row.phone, '', 40) : '',
    notificationPreferences: profilePreferences(row?.notification_preferences),
    updatedAt: row ? text(row.updated_at, '', 80) : '',
    source: row ? 'portal-d1' : 'identity-default'
  };
}

async function getProfileSettings(env, identity) {
  const row = await env.DB.prepare(`SELECT display_name, notification_email, phone, notification_preferences, updated_at
    FROM profile_settings WHERE owner_oid = ?`).bind(identity.oid).first();
  return profileView(identity, row || null);
}

async function saveProfileSettings(env, identity, body) {
  const existing = await env.DB.prepare(`SELECT display_name, notification_email, phone, notification_preferences
    FROM profile_settings WHERE owner_oid = ?`).bind(identity.oid).first();
  const hasName = Object.prototype.hasOwnProperty.call(body || {}, 'name') || Object.prototype.hasOwnProperty.call(body || {}, 'displayName');
  const hasNotificationEmail = Object.prototype.hasOwnProperty.call(body || {}, 'notificationEmail') || Object.prototype.hasOwnProperty.call(body || {}, 'notification_email');
  const displayName = hasName
    ? profileDisplayName(body.name ?? body.displayName, '')
    : text(existing?.display_name, '', MAX_PROFILE_NAME);
  const notificationEmail = hasNotificationEmail
    ? profileNotificationEmail(body.notificationEmail ?? body.notification_email)
    : text(existing?.notification_email, '', MAX_PROFILE_EMAIL);
  const hasPhone = Object.prototype.hasOwnProperty.call(body || {}, 'phone');
  const hasPreferences = Object.prototype.hasOwnProperty.call(body || {}, 'notificationPreferences');
  const phone = hasPhone
    ? text(body.phone, '', 40) : text(existing?.phone, '', 40);
  if (phone && !/^[+0-9 ()-]{3,40}$/.test(phone)) throw Object.assign(new Error('Enter a valid phone number.'), { status: 400 });
  const existingPreferences = profilePreferences(existing?.notification_preferences);
  const notificationPreferences = hasPreferences
    ? { ...existingPreferences, ...validateProfilePreferences(body.notificationPreferences) }
    : existingPreferences;
  const updatedAt = now();
  await env.DB.prepare(`INSERT INTO profile_settings
      (owner_oid, owner_upn, display_name, notification_email, updated_at, phone, notification_preferences)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_oid) DO UPDATE SET owner_upn = excluded.owner_upn,
      display_name = CASE WHEN ? THEN excluded.display_name ELSE profile_settings.display_name END,
      notification_email = CASE WHEN ? THEN excluded.notification_email ELSE profile_settings.notification_email END,
      phone = CASE WHEN ? THEN excluded.phone ELSE profile_settings.phone END,
      notification_preferences = CASE WHEN ? THEN excluded.notification_preferences ELSE profile_settings.notification_preferences END,
      updated_at = excluded.updated_at`).bind(
    identity.oid,
    identity.upn,
    displayName,
    notificationEmail,
    updatedAt,
    phone,
    JSON.stringify(notificationPreferences),
    hasName ? 1 : 0,
    hasNotificationEmail ? 1 : 0,
    hasPhone ? 1 : 0,
    hasPreferences ? 1 : 0
  ).run();
  return getProfileSettings(env, identity);
}

const XERO_DEFAULT_AUTH_URL = 'https://login.xero.com/identity/connect/authorize';
const XERO_DEFAULT_TOKEN_URL = 'https://identity.xero.com/connect/token';
const XERO_DEFAULT_API_URL = 'https://api.xero.com';
const XERO_DEFAULT_RETURN_URL = 'https://gmt-services.co.uk/tools/invoices?xero=connected';
const XERO_DEFAULT_SCOPES = 'openid profile email offline_access accounting.invoices accounting.contacts accounting.settings accounting.payments.read';

function xeroSettings(env) {
  const clientId = text(env.XERO_CLIENT_ID, '', 240);
  const clientSecret = text(env.XERO_CLIENT_SECRET, '', 500);
  const redirectUri = text(env.XERO_REDIRECT_URI, '', 2000);
  const encryptionKey = text(env.XERO_TOKEN_ENCRYPTION_KEY, '', 1000);
  return {
    clientId,
    clientSecret,
    redirectUri,
    encryptionKey,
    authUrl: text(env.XERO_AUTH_URL, XERO_DEFAULT_AUTH_URL, 2000),
    tokenUrl: text(env.XERO_TOKEN_URL, XERO_DEFAULT_TOKEN_URL, 2000),
    apiUrl: text(env.XERO_API_URL, XERO_DEFAULT_API_URL, 2000).replace(/\/+$/, ''),
    scopes: text(env.XERO_SCOPES, XERO_DEFAULT_SCOPES, 1000),
    returnUrl: safeXeroReturnUrl(env.XERO_POST_CONNECT_REDIRECT, env),
    configured: Boolean(clientId && clientSecret && redirectUri && encryptionKey)
  };
}

function safeXeroReturnUrl(value, env) {
  const fallback = XERO_DEFAULT_RETURN_URL;
  const candidate = text(value, fallback, 2000);
  try {
    const parsed = new URL(candidate);
    const allowed = csvSet(env?.ALLOWED_ORIGINS);
    return allowed.has(parsed.origin.toLowerCase()) ? parsed.href : fallback;
  } catch (_) {
    return fallback;
  }
}

function decodeXeroKey(value) {
  const candidate = text(value, '', 1000);
  if (!candidate) return null;
  try {
    if (/^[0-9a-f]{64}$/i.test(candidate)) return Uint8Array.from(candidate.match(/.{2}/g).map((pair) => parseInt(pair, 16)));
    const decoded = base64UrlDecode(candidate);
    return decoded.length === 32 ? decoded : null;
  } catch (_) {
    return null;
  }
}

async function receivablesProofKey(settings) {
  const raw = decodeXeroKey(settings.encryptionKey);
  if (!raw || raw.length !== 32) throw Object.assign(new Error('Xero token encryption is not configured'),{status:503});
  const prefix = new TextEncoder().encode('gmt-receivables-cache-proof-v1:');
  const material = new Uint8Array(prefix.length + raw.length); material.set(prefix); material.set(raw,prefix.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-256',material));
}

async function xeroCryptoKey(settings, usages) {
  const bytes = decodeXeroKey(settings.encryptionKey);
  if (!bytes || bytes.length !== 32) throw Object.assign(new Error('Xero token encryption is not configured'), { status: 503 });
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, usages);
}

async function encryptXeroSecret(value, settings) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await xeroCryptoKey(settings, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(value || '')));
  return { iv: base64UrlEncode(iv), ciphertext: base64UrlEncode(new Uint8Array(ciphertext)) };
}

async function decryptXeroSecret(ciphertext, iv, settings) {
  try {
    const key = await xeroCryptoKey(settings, ['decrypt']);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64UrlDecode(iv) }, key, base64UrlDecode(ciphertext));
    return new TextDecoder().decode(plaintext);
  } catch (_) {
    throw Object.assign(new Error('Stored Xero token cannot be decrypted'), { status: 503 });
  }
}

function xeroCookieState(request) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(/(?:^|;\s*)gmt_xero_oauth_state=([^;]+)/);
  if (!match) return '';
  try { return decodeURIComponent(match[1]); } catch (_) { return ''; }
}

function xeroOAuthStateMatches(state, cookieState) {
  return Boolean(state) && (!cookieState || constantTimeEqual(state, cookieState));
}

function xeroStateCookie(value, maxAge = 600) {
  return `gmt_xero_oauth_state=${encodeURIComponent(value || '')}; Max-Age=${maxAge}; Path=/api/xero; HttpOnly; Secure; SameSite=None`;
}

function xeroBasicAuth(settings) {
  return `Basic ${btoa(`${settings.clientId}:${settings.clientSecret}`)}`;
}

function xeroApiHeaders(accessToken, tenantId = '') {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${accessToken}`
  };
  if (tenantId) headers['xero-tenant-id'] = tenantId;
  return headers;
}

function xeroErrorMessage(body, fallback) {
  if (!body) return fallback;
  if (typeof body === 'string') return text(body, fallback, 500);
  const message = body.Message || body.message || body.error_description || body.error;
  return text(message, fallback, 500);
}

function xeroInvoiceProjection(invoice) {
  const contact = invoice && invoice.Contact && typeof invoice.Contact === 'object' ? invoice.Contact : {};
  const total = Number(invoice?.Total);
  const amountDue = invoice?.AmountDue == null ? NaN : Number(invoice.AmountDue);
  const status = text(invoice?.Status, '', 80).toUpperCase();
  const sent = invoice?.SentToContact === true;
  const paid = status === 'PAID' || (Number.isFinite(amountDue) && amountDue <= 0 && Number(invoice?.AmountPaid) > 0);
  const deleted = status === 'DELETED';
  const displayStatus = deleted ? 'Deleted' : (status === 'DRAFT' ? 'Draft' : (status === 'VOIDED' ? 'Voided' : (paid ? 'Paid' : (sent ? 'Sent' : 'Unpaid'))));
  return {
    invoice_id: text(invoice?.InvoiceID, '', 100),
    invoice_number: text(invoice?.InvoiceNumber, '', 255),
    status,
    display_status: displayStatus,
    delivery_status: deleted ? 'Deleted' : (sent ? 'Sent' : 'Unsent'),
    payment_status: deleted || status === 'VOIDED' ? 'Not applicable' : (paid ? 'Paid' : (Number(invoice?.AmountPaid) > 0 ? 'Part-paid' : 'Unpaid')),
    sent_to_contact: sent,
    type: text(invoice?.Type, '', 40),
    contact_name: text(contact?.Name, '', 500),
    date: text(invoice?.DateString || invoice?.Date, '', 80),
    due_date: text(invoice?.DueDateString || invoice?.DueDate, '', 80),
    total: Number.isFinite(total) ? total : null,
    amount_due: Number.isFinite(amountDue) ? amountDue : null,
    amount_paid: invoice?.AmountPaid == null ? null : Number(invoice.AmountPaid),
    reference: text(invoice?.Reference, '', 500),
    currency: text(invoice?.CurrencyCode, '', 20),
    url: httpUrl(invoice?.Url, 2000)
  };
}

function xeroInvoiceDeliveryStatus(invoice) {
  return String(invoice?.Status || '').toUpperCase() === 'DELETED' ? 'Deleted' : (invoice?.SentToContact === true ? 'Sent' : 'Unsent');
}

function xeroInvoicePaymentStatus(invoice) {
  const status = String(invoice?.Status || '').toUpperCase();
  if (status === 'DELETED' || status === 'VOIDED') return 'Not applicable';
  if (status === 'PAID' || (Number(invoice?.AmountDue) <= 0 && Number(invoice?.AmountPaid) > 0)) return 'Paid';
  if (Number(invoice?.AmountPaid) > 0) return 'Part-paid';
  return 'Unpaid';
}

function xeroInvoiceMutationPolicy(invoice) {
  const status = String(invoice?.Status || '').toUpperCase();
  const amountPaid = Number(invoice?.AmountPaid) || 0;
  const eligible = amountPaid <= 0 && ['DRAFT', 'AUTHORISED'].includes(status);
  return {
    canEdit: status === 'DRAFT' && amountPaid <= 0,
    canSend: ['DRAFT', 'AUTHORISED'].includes(status) && invoice?.SentToContact !== true && amountPaid <= 0,
    canDelete: eligible,
    deleteAction: status === 'AUTHORISED' ? 'void' : 'delete'
  };
}

function xeroInvoicePayload(input, invoiceId = '') {
  const body = input && typeof input === 'object' ? input : {};
  const contactId = text(body.contactId || body.contact_id, '', 100);
  const date = text(body.date, '', 10);
  const dueDate = text(body.dueDate || body.due_date, '', 10);
  const invoiceNumber = text(body.invoiceNumber || body.invoice_number, '', 255);
  const reference = text(body.reference, '', 255);
  const lineAmountTypes = ['Exclusive', 'Inclusive', 'NoTax'].includes(body.lineAmountTypes) ? body.lineAmountTypes : 'Exclusive';
  const supplied = Array.isArray(body.lineItems) ? body.lineItems : (Array.isArray(body.line_items) ? body.line_items : []);
  if (!contactId) throw Object.assign(new Error('Choose a Xero customer before saving the invoice'), { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate))) throw Object.assign(new Error('Invoice and due dates must use YYYY-MM-DD'), { status: 400 });
  if (!supplied.length || supplied.length > 100) throw Object.assign(new Error('An invoice must have between 1 and 100 line items'), { status: 400 });
  const LineItems = supplied.map((item) => {
    const quantity = Number(item?.quantity);
    const unitAmount = Number(item?.unitAmount ?? item?.unit_amount);
    const description = text(item?.description, '', 4000);
    const accountCode = text(item?.accountCode || item?.account_code, '', 40);
    const taxType = text(item?.taxType || item?.tax_type, '', 80);
    if (!description || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitAmount) || unitAmount < 0 || !accountCode || !taxType) {
      throw Object.assign(new Error('Each invoice line needs a description, positive quantity, valid unit price, account code, and tax type'), { status: 400 });
    }
    return { Description: description, Quantity: quantity, UnitAmount: unitAmount, AccountCode: accountCode, TaxType: taxType };
  });
  const invoice = { Type: 'ACCREC', Contact: { ContactID: contactId }, Date: date, LineAmountTypes: lineAmountTypes, LineItems };
  if (dueDate) invoice.DueDate = dueDate;
  if (invoiceNumber) invoice.InvoiceNumber = invoiceNumber;
  if (reference) invoice.Reference = reference;
  if (invoiceId) invoice.InvoiceID = text(invoiceId, '', 100);
  else invoice.Status = 'DRAFT';
  return invoice;
}

function xeroTokenExpiry(expiresIn) {
  const seconds = Math.max(60, Number(expiresIn) || 1800);
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function base64ByteLength(value) {
  const candidate = String(value || '');
  if (!candidate || candidate.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(candidate)) return -1;
  const padding = candidate.endsWith('==') ? 2 : (candidate.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor(candidate.length * 3 / 4) - padding);
}

function safeAttachmentName(value) {
  const name = text(value, '', 220);
  if (!name || /[\\/\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..') return '';
  return name;
}

function attachmentType(fieldName, fileName, contentType) {
  if (!ATTACHMENT_FIELDS.has(fieldName)) return '';
  const extension = String(fileName || '').toLowerCase().split('.').pop();
  const allowed = {
    attachment_record: ['json'],
    attachment: ['xlsx'],
    attachment_csv: ['csv'],
    attachment_calendar_sync: ['json']
  };
  if (!allowed[fieldName]?.includes(extension)) return '';
  const expected = {
    json: 'application/json',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    csv: 'text/csv'
  }[extension];
  const supplied = text(contentType, '', 160).toLowerCase();
  return !supplied || supplied === expected || (extension === 'json' && supplied === 'text/json') ? expected : '';
}

function adminTestRecord(record, payload = null) {
  const body = payload || payloadObject(record || {});
  const candidates = [
    record?.employee_upn,
    record?.employee_email,
    record?.employeeEmail,
    body?.employee_upn,
    body?.employeeEmail,
    body?.employee_email,
    body?.employeeName,
    record?.employee_name,
    record?.title,
    record?.Title,
    body?.title,
    body?.Title
  ].map((value) => text(value, '', 320).toLowerCase());
  return candidates.some((value) => /\bacc\.gmtelect(?:@|$)/i.test(value) || /^(?:amanda|amanda\s+bb)$/i.test(value));
}

function syntheticRecord(record, payload = null) {
  const body = payload || payloadObject(record || {});
  const title = text(record?.title || record?.Title || body?.title || body?.Title, '', 500);
  return adminTestRecord(record, body) || (body && body.testMode === true) || /^TEST(?:[\s_-]|$)/i.test(text(record?.employee_name, '', 240)) || /^TEST(?:[\s_-]|$)/i.test(text(body?.employeeName, '', 240)) || /\b(?:flow\s+test|flow\s+validation|historical\s+backfill|archive\s+(?:backfill|real)|test\s+(?:route|external))\b/i.test(title);
}

function hours(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? (numeric / 60).toFixed(2) : '0.00';
}

function dispatchSettings(env) {
  const configuredHour = Number(env.DISPATCH_HOUR);
  return {
    enabled: /^(1|true|yes|on)$/i.test(String(env.DISPATCH_ENABLED || '')),
    weekday: text(env.DISPATCH_WEEKDAY, 'Friday', 20).toLowerCase(),
    hour: Number.isFinite(configuredHour) ? Math.max(0, Math.min(23, configuredHour)) : 18,
    timeZone: text(env.DISPATCH_TIMEZONE, 'Europe/London', 80)
  };
}

function localTimeParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'long',
    hour: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  return {
    weekday: String(parts.find((part) => part.type === 'weekday')?.value || '').toLowerCase(),
    hour: Number(parts.find((part) => part.type === 'hour')?.value || -1)
  };
}

function monthKeyInTimeZone(date = new Date(), timeZone = 'Europe/London') {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(date);
  const year = String(parts.find((part) => part.type === 'year')?.value || '');
  const month = String(parts.find((part) => part.type === 'month')?.value || '');
  return year && month ? `${year}-${month}` : '';
}

function recordMonthKey(value, timeZone = 'Europe/London') {
  const candidate = text(value, '', 80);
  if (!candidate) return '';
  const prefix = candidate.match(/^(\d{4})-(\d{2})/);
  if (prefix) return `${prefix[1]}-${prefix[2]}`;
  const parsed = new Date(candidate);
  return Number.isNaN(parsed.getTime()) ? '' : monthKeyInTimeZone(parsed, timeZone);
}

// GMT filing uses one employee workbook per YYYY-MM pay month. Keep the
// edit window tied to that workbook month, while history reads remain open
// for every authorised record.
function defaultPayPeriods() {
  return payPeriods;
}

async function loadPayPeriods(env) {
  const result = await env.DB.prepare('SELECT month_key AS monthKey, start_date AS startDate FROM pay_month_start_settings ORDER BY month_key').all();
  return defaultPayPeriods().createPayPeriods(result.results || []);
}

function londonDateKey(nowDate = new Date(), timeZone = 'Europe/London') {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(nowDate);
  const value = (kind) => String(parts.find((part) => part.type === kind)?.value || '');
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function payCycleKeyForDate(value, payPeriods = defaultPayPeriods()) {
  return payPeriods && typeof payPeriods.payMonthKeyForDate === 'function' ? payPeriods.payMonthKeyForDate(value) : '';
}

function payMonthForPayload(payload, fallbackDate, payPeriods = defaultPayPeriods()) {
  const dailyRows = [payload?.rows, payload?.dailyRows, payload?.daily_rows, payload?.gmtDailyRows].find(Array.isArray) || [];
  const firstDailyDate = dailyRows.map((row) => text(row?.date, '', 10)).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort()[0];
  return payCycleKeyForDate(firstDailyDate || fallbackDate, payPeriods);
}

function editablePayCycleKeys(nowDate = new Date(), timeZone = 'Europe/London', payPeriods = defaultPayPeriods()) {
  const today = londonDateKey(nowDate, timeZone);
  const current = payCycleKeyForDate(today, payPeriods);
  const previous = payPeriods && typeof payPeriods.previousPayMonthKey === 'function' ? payPeriods.previousPayMonthKey(current) : '';
  return [current, previous].filter(Boolean);
}

function currentPayCycleKeys(nowDate = new Date(), timeZone = 'Europe/London', payPeriods = defaultPayPeriods()) {
  const current = payCycleKeyForDate(londonDateKey(nowDate, timeZone), payPeriods);
  return current ? [current] : [];
}

function isCurrentPayMonthRecord(row, timeZone = 'Europe/London', nowDate = new Date(), payPeriods = defaultPayPeriods()) {
  if (!row) return false;
  const payload = payloadObject(row);
  const declared = text(payload.payMonth || payload.pay_month, '', 7);
  const dates = Array.isArray(payload.rows) ? payload.rows.map((entry) => text(entry?.date, '', 10)).filter(Boolean) : [];
  const dateMonth = payCycleKeyForDate(dates[0] || row.record_date || row.start_date || row.end_date, payPeriods);
  const month = row.action === 'pay_month_correction' && /^\d{4}-\d{2}$/.test(declared) ? declared : (dateMonth || declared);
  return editablePayCycleKeys(nowDate, timeZone, payPeriods).includes(month);
}

function validatePayMonthCorrection(body, nowDate = new Date(), payPeriods = defaultPayPeriods(), identity = null) {
  const payload = body?.payload && typeof body.payload === 'object' ? body.payload : {};
  const month = text(payload.payMonth, '', 7);
  const editableMonths = identity?.isSubmissionAdmin === true
    ? [month]
    : (identity?.isAdmin === true && identity?.isTimesheetViewer === true
      ? editablePayCycleKeys(nowDate, 'Europe/London', payPeriods)
      : currentPayCycleKeys(nowDate, 'Europe/London', payPeriods));
  if (!/^\d{4}-\d{2}$/.test(month) || !editableMonths.includes(month)) {
    throw Object.assign(new Error(identity?.isSubmissionAdmin === true ? 'Choose a valid pay month for the record being corrected.' : 'Only the current pay month can be edited.'), { status: 409 });
  }
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  const deletedDays = Array.isArray(payload.deletedDays) ? payload.deletedDays : [];
  if (rows.length > 80 || deletedDays.length > 80) throw Object.assign(new Error('Too many pay-month dates'), { status: 400 });
  const seen = new Set();
  [...rows.map((row) => row?.date), ...deletedDays].forEach((date) => {
    const key = text(date, '', 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || payCycleKeyForDate(key, payPeriods) !== month) {
      throw Object.assign(new Error('Every corrected date must belong to the selected pay month'), { status: 400 });
    }
    if (seen.has(key)) throw Object.assign(new Error('Each corrected date must be unique'), { status: 400 });
    seen.add(key);
  });
  validateNoFutureWork('timesheets', 'pay_month_correction', payload, nowDate);
  return month;
}

function validateNoFutureWork(kind, action, payload, nowDate = new Date()) {
  if (kind !== 'timesheets' && kind !== 'clock') return;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(nowDate);
  const value = (type) => String(parts.find((part) => part.type === type)?.value || '');
  const today = `${value('year')}-${value('month')}-${value('day')}`;
  const nowMinutes = Number(value('hour')) * 60 + Number(value('minute'));
  if (kind === 'clock') {
    const actionKey = String(action || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const dailyActions = new Set(['clock_in', 'lunch_start', 'lunch_end', 'clock_out', 'absent', 'full_day']);
    for (const [field, maxLength] of [['location', 240], ['note', 1000]]) {
      const fieldValue = payload[field];
      if (fieldValue !== undefined && fieldValue !== null && typeof fieldValue !== 'string') {
        throw Object.assign(new Error(`Clock ${field} must be text.`), { status: 400 });
      }
      if (String(fieldValue || '').length > maxLength) {
        throw Object.assign(new Error(`Clock ${field} must be ${maxLength} characters or fewer.`), { status: 400 });
      }
    }
    const eventDate = String(payload.date || payload.recordDate || '').slice(0, 10);
    if (dailyActions.has(actionKey)) {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(eventDate);
      const date = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
      if (!date || date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1 || date.getUTCDate() !== Number(match[3])) {
        throw Object.assign(new Error('A valid clock date is required.'), { status: 400 });
      }
    }
    if (eventDate > today && actionKey !== 'absent') {
      throw Object.assign(new Error('Future clock and worked-time entries are not permitted.'), { status: 400 });
    }
    if (actionKey === 'absent' || !dailyActions.has(actionKey)) return;

    const minutesFor = (input) => {
      const match = /^(\d{2}):(\d{2})$/.exec(String(input || ''));
      if (!match) return null;
      const hour = Number(match[1]);
      const minute = Number(match[2]);
      return hour <= 23 && minute <= 59 ? hour * 60 + minute : null;
    };
    const futureTime = (minutes) => eventDate === today && minutes > nowMinutes;
    if (actionKey === 'full_day') {
      const start = minutesFor(payload.dayStart);
      const finishValue = minutesFor(payload.dayFinish);
      const lunchStartValue = minutesFor(payload.lunchStart);
      const lunchEndValue = minutesFor(payload.lunchEnd);
      if (start === null || finishValue === null) {
        throw Object.assign(new Error('Enter valid start and finish times for the full day.'), { status: 400 });
      }
      if ((lunchStartValue === null) !== (lunchEndValue === null)) {
        throw Object.assign(new Error('Enter both valid lunch times, or leave both blank.'), { status: 400 });
      }
      const finish = finishValue <= start ? finishValue + 1440 : finishValue;
      if (lunchStartValue !== null && (lunchEndValue <= lunchStartValue || lunchStartValue < start || lunchEndValue > finish)) {
        throw Object.assign(new Error('Lunch must fall within the recorded working day.'), { status: 400 });
      }
      if (futureTime(finish)) {
        throw Object.assign(new Error('Future clock times are not permitted.'), { status: 400 });
      }
      return;
    }

    const eventMinutes = minutesFor(payload.time);
    if (eventMinutes === null) {
      throw Object.assign(new Error('Enter a valid clock time in 24-hour format.'), { status: 400 });
    }
    if (futureTime(eventMinutes)) {
      throw Object.assign(new Error('Future clock times are not permitted.'), { status: 400 });
    }
    return;
  }
  const rows = Array.isArray(payload.rows) ? payload.rows : Array.isArray(payload.dailyRows) ? payload.dailyRows : [];
  for (const row of rows) {
    const date = String(row?.date || '').slice(0, 10);
    const absence = String(row?.absenceStatus || row?.absenceReason || row?.absence || 'NA').trim().toLowerCase();
    if (date > today && !['sick', 'holiday', 'absent', 'un-paid'].includes(absence)) {
      throw Object.assign(new Error('Future dates can only be marked absent, sick, holiday or Un-Paid; worked time cannot be entered early.'), { status: 400 });
    }
  }
}

const isCurrentMonthRecord = isCurrentPayMonthRecord;

function shouldDispatchNow(date = new Date(), env = {}) {
  const settings = dispatchSettings(env);
  if (!settings.enabled) return false;
  const local = localTimeParts(date, settings.timeZone);
  return local.weekday === settings.weekday && local.hour === settings.hour;
}

function canonicalKind(value) {
  const normalized = text(value).toLowerCase().replace(/[_\s]+/g, '-');
  if (normalized === 'clock-in' || normalized === 'clock-out' || normalized === 'clock-event' || normalized === 'clock-record' || normalized === 'lunch-start' || normalized === 'lunch-end' || normalized === 'absence' || normalized === 'full-day') return 'clock';
  if (normalized === 'jobcard' || normalized === 'job-card') return 'job-cards';
  if (normalized === 'estimate' || normalized === 'quote') return 'estimates';
  if (normalized === 'calendar-request' || normalized === 'calendar-event') return 'calendar';
  if (normalized === 'task' || normalized === 'task-request') return 'tasks';
  if (normalized === 'enquiry' || normalized === 'inquiry' || normalized === 'customer-enquiry' || normalized === 'customer-inquiry' || normalized === 'contact') return 'enquiries';
  if (normalized === 'audit-submission') return 'audit';
  if (normalized === 'clock') return 'clock';
  if (normalized === 'timesheet' || normalized === 'timesheets' || !normalized) return 'timesheets';
  return normalized;
}

function isoOrBlank(value) {
  const candidate = text(value, '', 80);
  if (!candidate) return '';
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? candidate.slice(0, 80) : candidate;
}

function safePayloadValue(value, depth = 0) {
  if (depth > 4 || value === undefined) return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') return text(value, '', 3000);
  if (Array.isArray(value)) return value.slice(0, 80).map((item) => safePayloadValue(item, depth + 1)).filter((item) => item !== undefined);
  if (typeof value === 'object') {
    const result = {};
    Object.keys(value).slice(0, 100).forEach((key) => {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,80}$/.test(key) && !SAFE_PAYROLL_ROW_KEYS.has(key)) return;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
      const safeValue = safePayloadValue(value[key], depth + 1);
      if (safeValue !== undefined) result[key] = safeValue;
    });
    return result;
  }
  return undefined;
}

function parsePayload(body) {
  const payload = body && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : body;
  const safe = {};
  const keys = ['schemaVersion', 'employeeName', 'employeeEmail', 'employeeUpn', 'testMode', 'notificationEmail', 'weekStart', 'weekEnd', 'cycleStart', 'cycleEnd', 'payrollFriday', 'recordDate', 'date', 'time', 'action', 'actionLabel', 'status', 'absenceReason', 'startTime', 'finishTime', 'lunchStart', 'lunchEnd', 'dayStart', 'dayFinish', 'workedHours', 'basicHours', 'ot15Hours', 'ot20Hours', 'weightedHours', 'note', 'location', 'row', 'hours', 'number', 'dateOfEstimate', 'attention', 'company', 'email', 'validity', 'preparedBy', 'vatRate', 'reference', 'opening', 'terms', 'items', 'subtotal', 'vat', 'total', 'jobReference', 'client', 'site', 'engineer', 'plannedDate', 'description', 'cardType', 'jobStatus', 'jobRevision', 'previousRecordId', 'invoiceNumber', 'xeroReference', 'xeroInvoiceId', 'xeroInvoiceStatus', 'xeroInvoiceUrl', 'xeroInvoiceTotal', 'xeroInvoiceAmountDue', 'xeroInvoiceCurrency', 'xeroLastSyncedAt', 'jobEmailUrl', 'jobEmailMessageId', 'updateReason', 'accountNotes', 'title', 'taskBody', 'taskGroup', 'taskVisibility', 'assigneeUpn', 'taskProgress', 'taskProgressUpdatedAt', 'taskProgressUpdatedBy', 'taskAssignmentUpdatedAt', 'taskAssignmentUpdatedBy', 'sourceEnquiryId', 'assignee', 'due', 'priority', 'owner', 'type', 'requestCategory', 'notes', 'rows', 'dailyRows', 'daily_rows', 'gmtDailyRows', 'totals', 'weighted', 'absenceRanges', 'calendarSync', 'calendarSyncPayload', 'gmtCalendarSyncPayload', 'enquiryId', 'sourceMessageId', 'sourceAction', 'serviceTopic', 'preferredDate', 'preferredTime', 'duration', 'customerName', 'customerEmail', 'customerPhone', 'requestType', 'message', 'conversationUrl', 'conversationId', 'threadId', 'messages', 'replyTo', 'inboxStatus', 'mailbox', 'payMonth', 'deletedDays', 'editNote', 'editedBy', 'editedAt'];
  for (const key of keys) {
    if (key === 'taskBody' && typeof payload[key] === 'string') {
      if (payload[key].length > MAX_TASK_BODY_CHARS) throw Object.assign(new Error('Task body must be 202,000 characters or fewer'), { status: 413 });
      safe[key] = payload[key].trim();
    } else if (payload[key] !== undefined) safe[key] = safePayloadValue(payload[key]);
  }
  return safe;
}

// Older portal pages submit a free-text assignee and no audience. Preserve
// that workflow only when the assignee maps to one verified directory user.
function upgradeLegacyTaskCreation(body, identity, env) {
  if (canonicalKind(body?.kind || body?.type) !== 'tasks' || String(body?.action || '').toLowerCase() !== 'create_request') return body;
  const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {};
  if (Object.hasOwn(payload, 'taskVisibility')) return body;
  const suppliedUpn = typeof payload.assigneeUpn === 'string' ? payload.assigneeUpn.trim().toLowerCase() : '';
  const suppliedName = typeof payload.assignee === 'string' ? payload.assignee.trim().toLowerCase() : '';
  const roster = new Set(identity?.taskStaffUpns || []);
  const people = (identity?.taskDirectory || staffDirectory(env || {})).filter(person => roster.has(person.upn));
  const matches = suppliedUpn ? people.filter(person => person.upn === suppliedUpn) : suppliedName ? people.filter(person => person.upn === suppliedName || String(person.name || '').trim().toLowerCase() === suppliedName) : [];
  if ((suppliedUpn || suppliedName) && matches.length !== 1) throw Object.assign(new Error('Refresh Tasks and choose an assignee from the staff list'), {status:400});
  if (suppliedUpn && suppliedName && suppliedName !== suppliedUpn && suppliedName !== String(matches[0]?.name || '').trim().toLowerCase()) throw Object.assign(new Error('Refresh Tasks and choose an assignee from the staff list'), {status:400});
  return {...body,payload:{...payload,taskVisibility:'all_staff',assigneeUpn:matches[0]?.upn || '',assignee:matches[0]?.name || ''}};
}

function validatePortalRequestMutation(body, existing = null, identity = null) {
  const request = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const payload = request.payload && typeof request.payload === 'object' && !Array.isArray(request.payload) ? request.payload : {};
  const kind = canonicalKind(request.kind || request.type || existing?.kind || '');
  const existingKind = existing ? canonicalKind(existing.kind) : '';
  const requestKind = ['calendar', 'tasks'].includes(kind) || ['calendar', 'tasks'].includes(existingKind);
  const managedTask = kind === 'tasks' && (Object.hasOwn(payload, 'taskVisibility') || (existing && Object.hasOwn(payloadObject(existing), 'taskVisibility')));
  if (!requestKind) return;
  if (existing && existingKind !== kind) {
    throw Object.assign(new Error('A request cannot change category'), { status: 409 });
  }

  if (kind === 'tasks') {
    if (!existing && payload.taskVisibility !== 'all_staff') throw Object.assign(new Error('New tasks are visible to all staff'), { status: 400 });
    if (['taskProgress', 'taskProgressUpdatedAt', 'taskProgressUpdatedBy', 'taskAssignmentUpdatedAt', 'taskAssignmentUpdatedBy'].some(key => Object.hasOwn(payload, key))) throw Object.assign(new Error('Task progress must be changed through the progress control'), { status: 400 });
    const previous = existing ? payloadObject(existing) : {};
    const managed = Object.hasOwn(previous, 'taskVisibility') || Object.hasOwn(payload, 'taskVisibility');
    if (managed) {
      if ((!existing || Object.hasOwn(payload,'title')) && (typeof payload.title !== 'string' || !payload.title.trim() || payload.title.trim().length > 500)) throw Object.assign(new Error('A task title of at most 500 characters is required'), { status: 400 });
      if (Object.hasOwn(payload,'priority') && !['Low','Normal','High','Urgent'].includes(payload.priority)) throw Object.assign(new Error('Choose a valid task priority'), { status: 400 });
      const candidate = {
        taskVisibility: Object.hasOwn(payload, 'taskVisibility') ? payload.taskVisibility : previous.taskVisibility,
        assigneeUpn: Object.hasOwn(payload, 'assigneeUpn') ? payload.assigneeUpn : previous.assigneeUpn
      };
      try { validateTaskAudience(candidate, identity?.taskStaffUpns); }
      catch (error) { throw Object.assign(new Error(error.message), { status: 400 }); }
      const assignmentChanged = existing && Object.hasOwn(previous, 'taskVisibility') && (
        (Object.hasOwn(payload, 'assigneeUpn') && String(payload.assigneeUpn || '').trim().toLowerCase() !== String(previous.assigneeUpn || '').trim().toLowerCase()) ||
        (Object.hasOwn(payload, 'assignee') && String(payload.assignee || '').trim() !== String(previous.assignee || '').trim())
      );
      if (assignmentChanged) throw Object.assign(new Error('Use the task assignment control to change the assignee'), { status: 400 });
      const audienceChanged = existing && (
        (Object.hasOwn(payload, 'taskVisibility') && payload.taskVisibility !== previous.taskVisibility) ||
        (Object.hasOwn(payload, 'assigneeUpn') && String(payload.assigneeUpn).trim().toLowerCase() !== String(previous.assigneeUpn || '').trim().toLowerCase())
      );
      if (audienceChanged && !canManageTask(identity, existing)) throw Object.assign(new Error('Task audience changes are restricted to the creator, assignee or an administrator'), { status: 403 });
      if (Object.hasOwn(payload, 'taskVisibility') && payload.taskVisibility !== 'all_staff') throw Object.assign(new Error('Tasks are visible to all staff'), { status: 400 });
    } else if (Object.hasOwn(payload, 'assigneeUpn')) {
      throw Object.assign(new Error('Task visibility is required for an assigned identity'), { status: 400 });
    }
  }

  const action = text(request.action || request.gmtAction || '', '', 100).toLowerCase();
  const expectedAction = existing ? 'update_request' : 'create_request';
  if (action !== expectedAction) {
    throw Object.assign(new Error('Portal request action is not permitted'), { status: 400 });
  }

  const hasRequestedStatus = Object.hasOwn(request, 'status') || Object.hasOwn(payload, 'status');
  const requestedStatus = text(request.status ?? payload.status ?? '', '', 100).toLowerCase();
  if (kind === 'tasks') {
    // Cached clients still submit the former initial status. New tasks are
    // normalised to Active below; updates cannot change operational status.
    const currentStatus = text(existing?.status, '', 100).toLowerCase();
    const acceptedStatus = existing ? currentStatus : 'active';
    if (hasRequestedStatus && requestedStatus !== acceptedStatus && !(!existing && requestedStatus === 'pending approval')) {
      throw Object.assign(new Error('Task status changes are not supported here'), { status: 403 });
    }
    if (existing && (managedTask ? currentStatus === 'deleted' : !['active', 'pending approval', 'submitted', 'saved'].includes(currentStatus))) {
      throw Object.assign(new Error('This task cannot be edited here'), { status: 409 });
    }
    return;
  }
  if (hasRequestedStatus) {
    const cancellationAllowed = Boolean(existing)
      && kind === 'calendar'
      && requestedStatus === 'cancelled'
      && ['pending approval', 'submitted', 'saved'].includes(text(existing.status, '', 100).toLowerCase())
      && Boolean(identity?.oid)
      && identity.oid === existing.owner_oid;
    const allowed = requestedStatus === 'pending approval' || (managedTask && requestedStatus === 'active') || cancellationAllowed;
    if (!allowed) throw Object.assign(new Error('Request status is controlled by Microsoft 365'), { status: 403 });
  }

  if (existing) {
    const currentStatus = text(existing.status, '', 100).toLowerCase();
    if (managedTask ? currentStatus === 'deleted' : !['pending approval', 'submitted', 'saved'].includes(currentStatus)) {
      throw Object.assign(new Error(managedTask ? 'Deleted tasks cannot be edited' : 'Only pending requests can be edited or cancelled'), { status: 409 });
    }
  }
}

function validatePortalRequestDeletion(existing, identity = null) {
  if (canonicalKind(existing?.kind) === 'tasks' && Object.hasOwn(payloadObject(existing), 'taskVisibility')) {
    if (!canManageTask(identity, existing)) throw Object.assign(new Error('Only the creator, assignee or an administrator can delete this task'), { status: 403 });
    return;
  }
  if (['calendar', 'tasks'].includes(canonicalKind(existing?.kind))) {
    throw Object.assign(new Error('Calendar and task requests cannot be deleted through the portal'), { status: 409 });
  }
}

function normaliseUnpaidTimesheetPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const rowKeys = ['rows', 'dailyRows', 'daily_rows', 'gmtDailyRows'];
  const summaryRowsKey = rowKeys.find((key) => Array.isArray(payload[key]));
  const reported = { worked: 0, basic: 0, ot15: 0, ot20: 0, weighted: 0, count: 0 };
  const numeric = (row, keys) => {
    for (const key of keys) {
      const value = Number(row?.[key]);
      if (row?.[key] !== undefined && row?.[key] !== null && row?.[key] !== '' && Number.isFinite(value)) return value;
    }
    return null;
  };
  const zeroRow = (source, collectSummary) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return source;
    const absence = String(source.absenceStatus || source.absence_status || source.absenceReason || source.absence_reason || source.absence || source['Absence reason'] || '').trim();
    if (!/^un-paid$/i.test(absence)) return source;
    const row = { ...source };
    const workedMinutes = numeric(source, ['workedActual', 'workedMinutes', 'worked_minutes', 'totalMinutes', 'total_minutes', 'Total minutes', 'Worked minutes']);
    const workedHours = numeric(source, ['workedHours', 'worked_hours', 'hours', 'totalHours', 'total_hours', 'Total hours', 'Worked hours']);
    if (row.reportedWorkedMinutes === undefined && (workedMinutes !== null || workedHours !== null)) row.reportedWorkedMinutes = workedMinutes !== null ? workedMinutes : workedHours * 60;
    if (row.reportedWorkedHours === undefined && (workedHours !== null || workedMinutes !== null)) row.reportedWorkedHours = workedHours !== null ? workedHours : workedMinutes / 60;
    const basicMinutes = numeric(source, ['appliedBasic', 'applied_basic', 'basic', 'basicMinutes', 'basic_minutes', 'Basic minutes']);
    const basicHours = numeric(source, ['basicHours', 'basic_hours', 'Basic hours']);
    const ot15Minutes = numeric(source, ['appliedOt15', 'applied_ot15', 'ot15', 'ot15Minutes', 'ot15_minutes', 'OT x1.5 minutes']);
    const ot15Hours = numeric(source, ['ot15Hours', 'ot15_hours', 'overtime15Hours']);
    const ot20Minutes = numeric(source, ['appliedOt20', 'applied_ot20', 'ot20', 'ot20Minutes', 'ot20_minutes', 'OT x2.0 minutes']);
    const ot20Hours = numeric(source, ['ot20Hours', 'ot20_hours', 'overtime20Hours']);
    const rowWeighted = numeric(source, ['weightedHours', 'weighted_hours', 'Weighted hours']);
    if (collectSummary) {
      reported.worked += workedMinutes !== null ? workedMinutes : workedHours !== null ? workedHours * 60 : 0;
      reported.basic += basicMinutes !== null ? basicMinutes : (basicHours || 0) * 60;
      reported.ot15 += ot15Minutes !== null ? ot15Minutes : (ot15Hours || 0) * 60;
      reported.ot20 += ot20Minutes !== null ? ot20Minutes : (ot20Hours || 0) * 60;
      reported.weighted += rowWeighted !== null ? rowWeighted : (basicHours !== null ? basicHours : (basicMinutes || 0) / 60) + 1.5 * (ot15Hours !== null ? ot15Hours : (ot15Minutes || 0) / 60) + 2 * (ot20Hours !== null ? ot20Hours : (ot20Minutes || 0) / 60);
      reported.count += 1;
    }
    if (row.reportedWorkedMinutes === undefined) row.reportedWorkedMinutes = row.reportedWorkedMinutes ?? (workedMinutes !== null ? workedMinutes : workedHours !== null ? workedHours * 60 : null);
    if (row.reportedWorkedHours === undefined) row.reportedWorkedHours = row.reportedWorkedHours ?? (workedHours !== null ? workedHours : workedMinutes !== null ? workedMinutes / 60 : null);
    Object.assign(row, {
      workedMinutes: 0, worked_minutes: 0, workedHours: 0, worked_hours: 0, workedActual: 0,
      total: 0, totalMinutes: 0, total_minutes: 0, totalHours: 0, total_hours: 0,
      basic: 0, basicMinutes: 0, basic_minutes: 0, basicHours: 0, basic_hours: 0, appliedBasic: 0, applied_basic: 0,
      ot15: 0, ot15Minutes: 0, ot15_minutes: 0, ot15Hours: 0, ot15_hours: 0, appliedOt15: 0, applied_ot15: 0,
      ot20: 0, ot20Minutes: 0, ot20_minutes: 0, ot20Hours: 0, ot20_hours: 0, appliedOt20: 0, applied_ot20: 0,
      appliedTotal: 0, weighted_hours: 0,
      weightedHours: 0, calculationSource: 'unpaid absence'
    });
    ['worked_minutes', 'worked_hours', 'total_minutes', 'total_hours', 'basic_minutes', 'basic_hours', 'ot15_minutes', 'ot15_hours', 'ot20_minutes', 'ot20_hours', 'weighted_hours', 'applied_basic', 'applied_ot15', 'applied_ot20', 'totalMinutes', 'Worked minutes', 'Worked hours', 'Total minutes', 'Total hours', 'Basic minutes', 'Basic hours', 'OT x1.5 minutes', 'OT x1.5 hours', 'OT x2.0 minutes', 'OT x2.0 hours', 'Weighted hours'].forEach((key) => {
      if (Object.hasOwn(source, key)) row[key] = 0;
    });
    return row;
  };
  rowKeys.forEach((key) => { if (Array.isArray(payload[key])) payload[key] = payload[key].map((row) => zeroRow(row, key === summaryRowsKey)); });
  if (!reported.count) return payload;
  const subtract = (object, key, amount) => {
    if (Object.hasOwn(object, key) && Number.isFinite(Number(object[key]))) object[key] = Math.max(0, Number(object[key]) - amount);
  };
  const subtractGroup = (object, keys, amount) => keys.forEach((key) => subtract(object, key, amount));
  if (payload.totals && typeof payload.totals === 'object') {
    subtractGroup(payload.totals, ['workedActual', 'total', 'workedMinutes', 'worked_minutes', 'totalMinutes', 'total_minutes'], reported.worked);
    subtractGroup(payload.totals, ['basic', 'basicMinutes', 'basic_minutes', 'appliedBasic', 'applied_basic'], reported.basic);
    subtractGroup(payload.totals, ['ot15', 'ot15Minutes', 'ot15_minutes', 'appliedOt15', 'applied_ot15'], reported.ot15);
    subtractGroup(payload.totals, ['ot20', 'ot20Minutes', 'ot20_minutes', 'appliedOt20', 'applied_ot20'], reported.ot20);
    subtractGroup(payload.totals, ['workedHours', 'worked_hours', 'totalHours', 'total_hours', 'Worked hours', 'Total hours'], reported.worked / 60);
    subtractGroup(payload.totals, ['basicHours', 'basic_hours', 'Basic hours'], reported.basic / 60);
    subtractGroup(payload.totals, ['ot15Hours', 'ot15_hours', 'OT x1.5 hours'], reported.ot15 / 60);
    subtractGroup(payload.totals, ['ot20Hours', 'ot20_hours', 'OT x2.0 hours'], reported.ot20 / 60);
    subtract(payload.totals, 'weightedHours', reported.weighted);
    subtract(payload.totals, 'weighted_hours', reported.weighted);
    payload.totals.absent = Math.max(Number(payload.totals.absent) || 0, reported.count);
    payload.totals.unpaid = Math.max(Number(payload.totals.unpaid) || 0, reported.count);
  }
  if (Object.hasOwn(payload, 'weightedHours') && Number.isFinite(Number(payload.weightedHours))) payload.weightedHours = Math.max(0, Number(payload.weightedHours) - reported.weighted);
  [['workedHours', 'worked_hours'], ['basicHours', 'basic_hours'], ['ot15Hours', 'ot15_hours'], ['ot20Hours', 'ot20_hours']]
    .forEach((keys, index) => keys.forEach((key) => subtract(payload, key, [reported.worked, reported.basic, reported.ot15, reported.ot20][index] / 60)));
  const events = payload.calendarSync && Array.isArray(payload.calendarSync.events) ? payload.calendarSync.events : [];
  events.forEach((event) => {
    if (!event || typeof event !== 'object' || !/timesheet/i.test(String(event.type || event.title || ''))) return;
    subtract(event, 'workedHours', reported.worked / 60);
    subtract(event, 'basicHours', reported.basic / 60);
    subtract(event, 'ot15Hours', reported.ot15 / 60);
    subtract(event, 'ot20Hours', reported.ot20 / 60);
  });
  return payload;
}

function normaliseInput(body, identity, existing = null, env = null, payPeriods = defaultPayPeriods()) {
  const payload = parsePayload(body);
  const kind = canonicalKind(body.kind || body.type || payload.kind || existing?.kind);
  // Preserve an enquiry's full message for the durable intake queue. Generic
  // portal payload strings are bounded to 3,000 characters, so rejecting an
  // oversized source is safer than acknowledging a silently truncated one.
  if (kind === 'enquiries') {
    const raw = body && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : body;
    const previous = existing ? payloadObject(existing) : {};
    if (existing) Object.assign(payload, {...parsePayload({payload:previous}), ...payload});
    const message = Object.hasOwn(raw || {}, 'message') ? raw.message : previous.message;
    if (typeof message === 'string') {
      if (message.length > MAX_ENQUIRY_MESSAGE_CHARS) throw Object.assign(new Error('Enquiry message must be 200,000 characters or fewer'), { status: 413 });
      payload.message = message;
    }
  }
  if (!ALLOWED_KINDS.has(kind)) throw Object.assign(new Error('Record category is not supported'), { status: 400 });
  if (kind === 'tasks') {
    if (payload.taskGroup !== undefined && !['general','engineer','admin'].includes(payload.taskGroup)) throw Object.assign(new Error('Choose a valid task group'),{status:400});
    const previous = existing ? payloadObject(existing) : {};
    if (Object.hasOwn(previous, 'taskVisibility') || Object.hasOwn(payload, 'taskVisibility')) {
      const audience = validateTaskAudience({
        taskVisibility: Object.hasOwn(payload, 'taskVisibility') ? payload.taskVisibility : previous.taskVisibility,
        assigneeUpn: Object.hasOwn(payload, 'assigneeUpn') ? payload.assigneeUpn : previous.assigneeUpn
      }, identity?.taskStaffUpns);
      if (existing) {
        const retained = parsePayload({ payload: previous });
        delete retained.status;
        Object.assign(payload, { ...retained, ...payload });
      }
      Object.assign(payload, audience);
      if (!existing) {
        const person = (identity.taskDirectory || staffDirectory(env || {})).find(entry => entry.upn === audience.assigneeUpn);
        payload.assignee = audience.assigneeUpn ? (person?.name || audience.assigneeUpn) : '';
      }
    }
  }
  if (kind === 'calendar') {
    const existingCategory = existing ? payloadObject(existing).requestCategory : '';
    if (existingCategory && payload.requestCategory && existingCategory !== payload.requestCategory) throw Object.assign(new Error('A calendar request cannot change category'), { status: 409 });
    if (existingCategory && !payload.requestCategory) payload.requestCategory = existingCategory;
    if (payload.requestCategory && !['time_off', 'calendar_event'].includes(payload.requestCategory)) throw Object.assign(new Error('Calendar request category is invalid'), { status: 400 });
  }
  const recordId = text(body.recordId || body.sourceRecordId || body.source_record_id || body.gmt_record_id, '', MAX_RECORD_ID);
  if (!recordId) throw Object.assign(new Error('A stable record ID is required'), { status: 400 });
  if (!/^[A-Za-z0-9][A-Za-z0-9._|:/-]*$/.test(recordId)) throw Object.assign(new Error('Record ID contains unsupported characters'), { status: 400 });
  const submittedAt = kind === 'tasks' && existing ? existing.submitted_at : (isoOrBlank(body.submittedAt || body.submitted_at || payload.submittedAt) || (existing && existing.submitted_at) || now());
  const updatedAt = isoOrBlank(body.updatedAt || body.updated_at || payload.updatedAt) || now();
  const requestedEmployeeName = text(body.employeeName || body.employee_name || payload.employeeName, '', 240);
  const requestedTestMode = body.testMode === true || payload.testMode === true || /^(true|1|yes)$/i.test(String(body.testMode || payload.testMode || '').trim());
  // Synthetic verification runs may use a TEST-prefixed label so their
  // outgoing files and current protected projection never contain a real
  // employee name. Normal submissions remain mapped to the signed-in Entra
  // identity and cannot spoof another employee by editing this field.
  const syntheticTestName = /^TEST(?:[\s_-]|$)/i.test(requestedEmployeeName);
  const action = text(body.action || body.gmtAction || payload.action || (kind === 'clock' ? 'clock_event' : 'submission'), 'submission', 100);
  validateNoFutureWork(kind, action, payload);
  if (kind === 'timesheets') normaliseUnpaidTimesheetPayload(payload);
  if (kind === 'timesheets' && action !== 'pay_month_correction') {
    const computedPayMonth = payMonthForPayload(payload, payload.weekStart || body.weekStart || body.startDate || body.start_date, payPeriods);
    if (computedPayMonth) payload.payMonth = computedPayMonth;
  }
  const correctionOnBehalf = kind === 'timesheets' && action === 'pay_month_correction' && body.editMode === true && (identity.isAdmin || identity.isSubmissionAdmin) && !existing;
  const requestedUpn = text(body.employeeEmail || body.employee_upn, '', 320).toLowerCase();
  const rosterTarget = correctionOnBehalf ? directoryEntryFor(staffDirectory(env || {}), requestedEmployeeName, requestedUpn) : null;
  // Accounts can also correct a real historical sheet whose employee is not
  // on today's scheduled roster (for example the Accounts or Lidia aliases).
  // Keep those targets inside the GMT tenant and require a named employee.
  const historicalTarget = correctionOnBehalf && !rosterTarget && requestedEmployeeName && /@(gmt-services\.co\.uk|gmtelectservsltd\.onmicrosoft\.com)$/i.test(requestedUpn)
    ? { name: requestedEmployeeName, upn: requestedUpn } : null;
  const target = rosterTarget || historicalTarget;
  if (correctionOnBehalf && (!target || !target.upn)) throw Object.assign(new Error('Employee must have a verified GMT address or match the approved staff roster'), { status: 400 });
  const employeeName = (existing?.action === 'pay_month_correction' || kind === 'tasks') && existing?.employee_name
    ? existing.employee_name
    : syntheticTestName
    ? requestedEmployeeName
    : (target?.name || identity.name || requestedEmployeeName || identity.upn);
  if (kind === 'tasks' && !existing && Object.hasOwn(payload, 'status')) payload.status = 'Active';
  const status = kind === 'tasks' && !existing ? 'Active' : text(body.status || payload.status || existing?.status || (kind === 'calendar' ? 'Pending approval' : 'Submitted'), 'Submitted', 100);
  const startDate = isoOrBlank(body.startDate || body.start_date || payload.weekStart || body.weekStart);
  const endDate = isoOrBlank(body.endDate || body.end_date || payload.weekEnd || body.weekEnd);
  const suppliedPayload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {};
  const explicitRecordDate = ['recordDate', 'record_date', 'date'].some((key) => Object.hasOwn(body, key) || Object.hasOwn(suppliedPayload, key));
  const recordDate = kind === 'tasks' && existing && !explicitRecordDate
    ? (existing.record_date || '')
    : isoOrBlank(body.recordDate || body.record_date || payload.recordDate || payload.date || body.date);
  const privilegedEdit = Boolean(existing && (kind === 'tasks' || identity.isAdmin || identity.isSubmissionAdmin || (identity.isOperationsAdmin && existing.kind !== 'timesheets' && existing.kind !== 'clock') || (existing.kind === 'job-cards' && identity.isJobCardAdmin)));
  return {
    recordId,
    ownerOid: privilegedEdit || existing?.action === 'pay_month_correction' ? existing.owner_oid : identity.oid,
    ownerUpn: privilegedEdit || existing?.action === 'pay_month_correction' ? existing.owner_upn : (target?.upn || identity.upn),
    employeeName,
    kind,
    action,
    status,
    startDate,
    endDate,
    recordDate,
    submittedAt,
    updatedAt,
    issue: text(body.issue || payload.issue, '', 1000),
    payloadJson: JSON.stringify(payload)
  };
}

function payloadObject(row) {
  try {
    const parsed = JSON.parse(row.payload_json || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function estimateIndexStore(env) {
  if (!env.DB) throw Object.assign(new Error('Protected storage is not configured'), { status: 503 });
  return createEstimateIndexStore(env.DB);
}

async function upsertEstimateIndex(env, identity, input) {
  requireXeroAdmin(identity);
  return estimateIndexStore(env).upsert(input);
}

async function listEstimateIndex(env, identity, query = {}) {
  if (!identity) throw Object.assign(new Error('Authentication required'), { status: 401 });
  return estimateIndexStore(env).list(query.limit || 500);
}

async function estimateIndexUpsertEndpoint(request, env, identity, origin) {
  const body = await readJson(request);
  const row = await upsertEstimateIndex(env, identity, body);
  return json({ ok: true, estimate: row }, 200, origin || '');
}

async function estimateIndexListEndpoint(request, env, identity, origin) {
  const url = new URL(request.url);
  const estimates = await listEstimateIndex(env, identity, { limit: url.searchParams.get('limit') || 500 });
  const projected = await Promise.all(estimates.map(async (estimate) => {
    const sourceRecordId = estimate.source === 'email'
      ? await emailEstimatePortalRecordId(estimate.canonical_id)
      : estimate.canonical_id;
    const { sharepoint_url: _sharepointUrl, attachment_url: _attachmentUrl, ...safe } = estimate;
    return { ...safe, source_record_id: sourceRecordId };
  }));
  return json({ estimates: projected }, 200, origin || '');
}

export async function emailEstimatePortalRecordId(canonicalId) {
  const key = text(canonicalId, '', 2000);
  if (!key) throw new Error('Archived estimate identity is missing');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  const suffix = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `email-estimate:${suffix}`;
}

async function upsertEmailEstimatePortalRecord(env, archive, input) {
  if (!archive?.canonical_id) throw Object.assign(new Error('Archived estimate identity is missing'), { status: 500 });
  const recordId = await emailEstimatePortalRecordId(archive.canonical_id);
  const sentAt = text(input.sent_at || input.sentAt || input.received_at || input.receivedAt, '', 80);
  const date = sentAt.slice(0, 10);
  const number = text(input.estimate_number || input.estimateNumber, '', 160);
  const company = text(input.client || input.customer || input.company, '', 500);
  const customerEmail = text(input.client_email || input.customer_email || input.customerEmail, '', 320).toLowerCase();
  const payload = {
    number, estimateNumber: number, date, company, clientCompany: company,
    email: customerEmail, clientEmail: customerEmail,
    attention: text(input.attention, '', 240), reference: text(input.reference, '', 300),
    subject: text(input.subject, '', 500), archiveMessageId: archive.id,
    archiveSource: 'email'
  };
  const timestamp = now();
  const existing = await env.DB.prepare('SELECT record_id FROM records WHERE record_id = ?').bind(recordId).first();
  const result = await env.DB.prepare(`INSERT INTO records
    (record_id, owner_oid, owner_upn, employee_name, kind, action, status, start_date, end_date,
     record_date, submitted_at, updated_at, issue, payload_json, source_message_key)
    VALUES (?, 'shared-estimate-archive', ?, 'GMT Estimate Archive', 'estimates', 'email_archive', 'Submitted', ?, ?, ?, ?, ?, '', ?, ?)
    ON CONFLICT(record_id) DO UPDATE SET owner_upn=excluded.owner_upn, employee_name=excluded.employee_name,
      status=excluded.status, record_date=excluded.record_date, submitted_at=excluded.submitted_at,
      updated_at=excluded.updated_at, payload_json=excluded.payload_json, source_message_key=excluded.source_message_key`)
    .bind(recordId, text(input.mailbox, '', 320).toLowerCase(), date || null, date || null, date || null,
      sentAt || timestamp, timestamp, JSON.stringify(payload), archive.canonical_id).run();
  await upsertEstimateAssociation(env, archive.id, {
    target_kind: 'estimate', target_id: recordId, target_reference: number,
    relationship: 'represents-estimate', confidence: 1, state: 'confirmed',
    provenance_kind: 'app-link', evidence: { field: 'portal_record.archiveMessageId', record_id: recordId }
  });
  return { record_id: recordId, created: !existing, updated: Boolean(existing && result?.success !== false) };
}

async function estimateArchiveIngestEndpoint(request, env, origin) {
  const configuredKey = text(env.ESTIMATE_MAIL_INGEST_KEY, '', 1000);
  if (!configuredKey) throw Object.assign(new Error('Estimate archive ingestion is not configured'), { status: 503 });
  const suppliedKey = request.headers.get('X-GMT-Archive-Key') || '';
  if (!constantTimeEqual(suppliedKey, configuredKey)) throw Object.assign(new Error('Estimate archive key is invalid'), { status: 401 });
  const body = await readJson(request);
  const mailbox = text(body.mailbox || body.source_mailbox, '', 320).toLowerCase();
  const allowedMailboxes = new Set(['info@gmt-services.co.uk', 'accounts@gmt-services.co.uk']);
  if (!allowedMailboxes.has(mailbox)) throw Object.assign(new Error('Estimate mail archive is restricted to approved GMT mailboxes'), { status: 403 });
  const outlookMessageId = text(body.outlook_message_id || body.outlookMessageId, '', 2000);
  if (!outlookMessageId) throw Object.assign(new Error('outlook_message_id is required'), { status: 400 });
  // Graph's InternetMessageId is shared by copies of the same message in different
  // mailboxes, so prefer it for cross-mailbox duplicate detection. Fall back to the
  // mailbox-local message ID when the connector does not provide it.
  const internetMessageId = text(body.internet_message_id || body.internetMessageId, '', 1000);
  const canonicalId = internetMessageId ? `email:${internetMessageId}` : `email:${mailbox}:${outlookMessageId}`;
  const emlItemId = text(body.sharepoint_eml_item_id || body.sharepointEmlItemId, '', 500);
  if (!emlItemId) throw Object.assign(new Error('sharepoint_eml_item_id is required before an email can be indexed'), { status: 400 });
  const attachmentRows = Array.isArray(body.attachments) ? body.attachments : [];
  if (attachmentRows.length > 50) throw Object.assign(new Error('Estimate archive contains too many attachments'), { status: 413 });
  let totalAttachmentBytes = 0;
  const attachments = attachmentRows.map((attachment) => {
    const sourceAttachmentId = text(attachment?.source_attachment_id || attachment?.sourceAttachmentId || attachment?.id, '', 1000);
    const itemId = text(attachment?.sharepoint_item_id || attachment?.sharepointItemId, '', 500);
    const fileName = archiveFilename(attachment?.file_name || attachment?.fileName);
    const sizeBytes = Math.max(0, Number.parseInt(attachment?.size_bytes || attachment?.sizeBytes, 10) || 0);
    if (!sourceAttachmentId || !itemId) throw Object.assign(new Error('Each archived attachment requires source and SharePoint identifiers'), { status: 400 });
    totalAttachmentBytes += sizeBytes;
    if (sizeBytes > 20 * 1024 * 1024 || totalAttachmentBytes > 100 * 1024 * 1024) throw Object.assign(new Error('Estimate archive attachments exceed the supported size'), { status: 413 });
    return { sourceAttachmentId, itemId, fileName, sizeBytes, mimeType: text(attachment?.mime_type || attachment?.mimeType, 'application/octet-stream', 120), sha256: text(attachment?.sha256, '', 128) };
  });
  const associationRows = Array.isArray(body.associations) ? body.associations : [];
  if (associationRows.length > 100) throw Object.assign(new Error('Estimate archive contains too many associations'), { status: 413 });
  // Validate every relationship before writing the estimate index or archive row.
  for (const association of associationRows) {
    if (!association || typeof association !== 'object' || Array.isArray(association)) throw Object.assign(new Error('association is invalid'), { status: 400 });
    const targetKind = text(association.target_kind || association.targetKind, '', 32);
    const targetId = text(association.target_id || association.targetId, '', 300);
    const confidence = Number(association.confidence);
    const provenanceKind = text(association.provenance_kind || association.provenanceKind, '', 40);
    const state = text(association.state, 'candidate', 24);
    if (!['estimate', 'job-card', 'invoice'].includes(targetKind) || !targetId || !['candidate', 'confirmed', 'needs-review', 'rejected'].includes(state) || !['exact-reference', 'conversation-id', 'shared-customer-date', 'manual-review', 'app-link'].includes(provenanceKind) || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      throw Object.assign(new Error('association is invalid'), { status: 400 });
    }
  }
  const archiveInput = normalizeEstimateArchiveRecord({
    ...body, id: undefined, canonical_id: canonicalId,
    source_kind: 'email', source_message_id: outlookMessageId, internet_message_id: internetMessageId,
    mailbox, classification_state: body.classification_state || body.classificationState || 'candidate',
    sender_email: body.sender_email || body.senderEmail || mailbox,
    recipient_emails: body.recipient_emails || body.recipientEmails || [],
    customer: body.client || body.customer || '', estimate_number: body.estimate_number || body.estimateNumber || '',
    sharepoint_eml_item_id: emlItemId,
    sharepoint_manifest_item_id: body.sharepoint_manifest_item_id || body.sharepointManifestItemId || '',
    provenance: body.provenance || { source: 'power-automate-estimate-index', mailbox, source_message_id: outlookMessageId }
  });
  const estimate = await estimateIndexStore(env).upsert({
    ...body,
    canonical_id: canonicalId,
    mailbox,
    internet_message_id: internetMessageId,
    mailbox_message_id: outlookMessageId,
    // Message IDs are mailbox-local. Keep source IDs in estimate_mail_sources,
    // where they are uniquely scoped to their mailbox.
    outlook_message_id: '',
    sharepoint_url: '',
    attachment_url: '',
    source: 'email'
  });
  const archive = await upsertEstimateArchive(env, { ...archiveInput, provenance: JSON.parse(archiveInput.provenance_json) });
  const savedAssociations = await deriveArchiveAssociations(env, archive.id, {
    estimateNumber: archiveInput.estimate_number, reference: archiveInput.reference,
    invoiceNumber: text(body.invoice_number || body.invoiceNumber, '', 500)
  });
  for (const association of associationRows) savedAssociations.push(await upsertEstimateAssociation(env, archive.id, association));
  for (const attachment of attachments) {
    await env.DB.prepare(`INSERT INTO archive_attachments
      (id, message_id, source_attachment_id, file_name, mime_type, size_bytes, sha256, sharepoint_item_id, provenance_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(message_id, source_attachment_id) DO UPDATE SET
        file_name=excluded.file_name, mime_type=excluded.mime_type, size_bytes=excluded.size_bytes,
        sha256=excluded.sha256, sharepoint_item_id=excluded.sharepoint_item_id, provenance_json=excluded.provenance_json`)
      .bind(crypto.randomUUID(), archive.id, attachment.sourceAttachmentId,
        attachment.fileName, attachment.mimeType,
        attachment.sizeBytes, attachment.sha256, attachment.itemId,
        JSON.stringify({ source: 'power-automate-estimate-index', mailbox })).run();
  }
  const portalRecord = body.portal_record === true && archiveInput.classification_state === 'confirmed'
    ? await upsertEmailEstimatePortalRecord(env, { ...archive, canonical_id: canonicalId }, { ...body, mailbox })
    : null;
  return json({ ok: true, estimate, archive, portal_record: portalRecord, associations: publicArchiveAssociations(savedAssociations) }, 200, origin || '');
}

async function sendClientEstimateEndpoint(request, env, identity, origin) {
  if (!identity?.isAdmin) throw Object.assign(new Error('Client estimate delivery is restricted to portal administrators'), { status: 403 });
  const flowToken = await authenticateFlowToken(request, env, identity);
  const flowUrl = text(env.ESTIMATE_SEND_FLOW_URL, '', 3000);
  if (!flowUrl) throw Object.assign(new Error('The approved Accounts estimate-send flow is not configured'), { status: 503 });
  let parsedUrl;
  try { parsedUrl = new URL(flowUrl); } catch (_) { throw Object.assign(new Error('The approved Accounts estimate-send flow is not configured'), { status: 503 }); }
  if (parsedUrl.protocol !== 'https:' || !/(?:\.environment\.api\.powerplatform\.com|\.logic\.azure\.com)$/i.test(parsedUrl.hostname)) {
    throw Object.assign(new Error('The approved Accounts estimate-send flow has an invalid destination'), { status: 503 });
  }
  const body = await readJson(request);
  const recordId = text(body.recordId || body.record_id, '', MAX_RECORD_ID);
  const recipient = text(body.to || body.recipient, '', 320).toLowerCase();
  if (!recordId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw Object.assign(new Error('Estimate record and client email are required'), { status: 400 });
  const existing = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
  if (!existing || existing.kind !== 'estimates' || existing.owner_oid !== identity.oid) throw Object.assign(new Error('Estimate record not found'), { status: 404 });
  const currentStatus = String(existing.status || '').toLowerCase();
  if (['sent to client', 'sending to client', 'delivery status needs review'].includes(currentStatus)) throw Object.assign(new Error('This estimate is already sending, sent, or awaiting Accounts review'), { status: 409 });
  const archive = await env.DB.prepare(`SELECT id FROM archive_messages WHERE source_kind='app'
    AND json_extract(provenance_json, '$.source_record_id') = ? LIMIT 1`).bind(recordId).first();
  if (!archive) throw Object.assign(new Error('Archive the estimate in the shared folder before sending'), { status: 409 });
  const estimate = body.estimate && typeof body.estimate === 'object' && !Array.isArray(body.estimate) ? body.estimate : {};
  const contentBase64 = String(body.contentBase64 || body.content_base64 || '');
  if (!contentBase64 || contentBase64.length > 1_450_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(contentBase64)) throw Object.assign(new Error('Estimate attachment is missing or too large'), { status: 400 });
  const fileName = archiveFilename(body.fileName || body.file_name || `${estimate.number || 'GMT-estimate'}.doc`);
  const contentType = text(body.contentType || body.content_type, 'application/msword', 120).replace(/[\r\n;]/g, '');
  const submittedAt = now();
  const sendPayload = {
    idempotencyKey: recordId,
    recordId,
    to: recipient,
    bcc: 'accounts@gmt-services.co.uk',
    subject: `[GMT] Estimate ${text(estimate.number, '', 160)} | ${text(estimate.company, '', 500)}`,
    message: `Please find attached estimate ${text(estimate.number, '', 160)}.`,
    number: text(estimate.number, '', 160), date: text(estimate.date, '', 80),
    company: text(estimate.company, '', 500), attention: text(estimate.attention, '', 500),
    reference: text(estimate.reference, '', 500), total: Number(estimate.total) || 0,
    fileName, contentType, contentBase64,
    requestedAt: submittedAt
  };
  await env.DB.prepare(`INSERT INTO record_versions (record_id, owner_oid, payload_json, changed_at, changed_by_oid)
    VALUES (?, ?, ?, ?, ?)`)
    .bind(existing.record_id, existing.owner_oid, JSON.stringify({
      employee_name: existing.employee_name, kind: existing.kind, action: existing.action,
      status: existing.status, start_date: existing.start_date, end_date: existing.end_date,
      record_date: existing.record_date, submitted_at: existing.submitted_at,
      updated_at: existing.updated_at, issue: existing.issue, payload: payloadObject(existing)
    }), submittedAt, identity.oid).run();
  const claim = await env.DB.prepare(`UPDATE records SET status='Sending to client', issue='', updated_at=?
    WHERE record_id=? AND owner_oid=? AND lower(status) NOT IN ('sent to client','sending to client','delivery status needs review')`)
    .bind(submittedAt, recordId, identity.oid).run();
  if (!(claim.meta?.changes > 0)) throw Object.assign(new Error('This estimate is already sending, sent, or awaiting Accounts review'), { status: 409 });
  let response;
  try {
    response = await fetch(flowUrl, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(90000),
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${flowToken}` },
      body: JSON.stringify(sendPayload)
    });
  } catch (_) {
    await env.DB.prepare(`UPDATE records SET status='Delivery status needs review', issue=?, updated_at=? WHERE record_id=? AND owner_oid=?`)
      .bind('The Accounts send flow did not return a delivery result; check its run history before retrying.', now(), recordId, identity.oid).run();
    throw Object.assign(new Error('The Accounts send flow did not return a delivery result. Check its run history before retrying.'), { status: 502 });
  }
  if (response.status >= 300 && response.status < 400) {
    await env.DB.prepare(`UPDATE records SET status='Delivery status needs review', issue=?, updated_at=? WHERE record_id=? AND owner_oid=?`)
      .bind('The Accounts send flow returned an unexpected redirect; verify delivery in run history.', now(), recordId, identity.oid).run();
    throw Object.assign(new Error('The Accounts send flow returned an unexpected redirect. Check its run history before retrying.'), { status: 502 });
  }
  const responseText = await response.text();
  let result = null;
  try { result = responseText ? JSON.parse(responseText) : null; } catch (_) {}
  if (!response.ok || result?.success !== true) {
    const message = text(result?.message, 'The Accounts send flow did not confirm delivery. Check its run history before retrying.', 500);
    await env.DB.prepare(`UPDATE records SET status='Delivery status needs review', issue=?, updated_at=? WHERE record_id=? AND owner_oid=?`)
      .bind(message, now(), recordId, identity.oid).run();
    throw Object.assign(new Error(message), { status: 502 });
  }
  const sentAt = text(result.sentAt || result.sent_at, now(), 80);
  const claimedRecord = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
  const next = normaliseInput({
    recordId, kind: 'estimates', action: claimedRecord.action || 'client_send',
    status: 'Sent to client', issue: '', submittedAt: existing.submitted_at,
    updatedAt: sentAt, recordDate: existing.record_date, payload: payloadObject(claimedRecord)
  }, identity, claimedRecord, env);
  await saveRecord(env, next, identity, claimedRecord);
  try {
    await estimateIndexStore(env).upsert({
      canonical_id: recordId, estimate_number: text(estimate.number, '', 500),
      client: text(estimate.company, '', 1000), client_email: recipient,
      reference: text(estimate.reference, '', 500), estimate_date: text(estimate.date, '', 80),
      source: 'app', correlation_status: 'ready'
    });
  } catch (_) { /* the protected record and shared archive remain authoritative */ }
  return json({ ok: true, status: 'Sent to client', sent_at: sentAt, archive_id: archive.id }, 200, origin || '');
}

function correlationToken(value) {
  return text(value, '', 500).trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function publicArchiveAssociations(associations) {
  return associations.map((association) => association.target_kind === 'invoice'
    ? (({ target_id: _privateTargetId, ...safe }) => safe)(association)
    : association);
}

async function deriveArchiveAssociations(env, archiveId, { estimateNumber = '', reference = '', invoiceNumber = '', sourceRecordId = '' } = {}) {
  const parsedById = new Map();
  const loadExact = async (kind, value, fields) => {
    const token = correlationToken(value);
    if (!token) return [];
    const jsonMatches = fields.map((field) => `lower(trim(CASE WHEN json_valid(payload_json) THEN COALESCE(json_extract(payload_json, '$.${field}'), '') ELSE '' END)) = ?`);
    const sql = `SELECT record_id, kind, record_date, payload_json FROM records
      WHERE kind = ? AND status <> 'Deleted' AND (lower(trim(record_id)) = ? OR ${jsonMatches.join(' OR ')})`;
    const result = await env.DB.prepare(sql).bind(kind, token, ...fields.map(() => token)).all();
    return result.results || [];
  };
  try {
    if (sourceRecordId) {
      const source = await env.DB.prepare(`SELECT record_id, kind, record_date, payload_json FROM records
        WHERE record_id = ? AND kind = 'estimates' AND status <> 'Deleted'`).bind(sourceRecordId).first();
      if (source) parsedById.set(source.record_id, source);
    }
    for (const row of await loadExact('job-cards', reference, ['jobReference', 'job_reference', 'reference'])) parsedById.set(row.record_id, row);
    for (const row of await loadExact('estimates', estimateNumber, ['estimateNumber', 'number'])) parsedById.set(row.record_id, row);
    for (const row of await loadExact('job-cards', invoiceNumber, ['invoiceNumber', 'xeroInvoiceNumber', 'xeroReference'])) parsedById.set(row.record_id, row);
  } catch (_) { return []; }
  const parsed = [...parsedById.values()].map((row) => {
    let payload = {};
    try { payload = JSON.parse(row.payload_json || '{}'); } catch (_) {}
    return { ...row, payload };
  });
  const saved = [];
  if (sourceRecordId) {
    const source = parsed.find((row) => row.record_id === sourceRecordId && row.kind === 'estimates');
    if (source) saved.push(await upsertEstimateAssociation(env, archiveId, {
      target_kind: 'estimate', target_id: source.record_id,
      target_reference: text(source.payload.estimateNumber || source.payload.number || estimateNumber, '', 500),
      relationship: 'created-from', confidence: 1, state: 'confirmed', provenance_kind: 'app-link',
      evidence: { field: 'source_record_id', record_id: source.record_id }
    }));
  }
  const exactReference = correlationToken(reference);
  if (exactReference) {
    const matches = parsed.filter((row) => row.kind === 'job-cards' && [row.record_id, row.payload.jobReference, row.payload.job_reference, row.payload.reference]
      .some((value) => correlationToken(value) === exactReference));
    for (const row of matches) saved.push(await upsertEstimateAssociation(env, archiveId, {
      target_kind: 'job-card', target_id: row.record_id,
      target_reference: text(row.payload.jobReference || row.payload.reference || row.record_id, '', 500),
      relationship: 'supports', confidence: matches.length === 1 ? 1 : 0.5,
      state: matches.length === 1 ? 'confirmed' : 'needs-review',
      provenance_kind: 'exact-reference', evidence: { field: 'reference', value: text(reference, '', 500) }
    }));
  }
  const estimateToken = correlationToken(estimateNumber);
  if (estimateToken) {
    const matches = parsed.filter((row) => row.kind === 'estimates' && [row.record_id, row.payload.estimateNumber, row.payload.number]
      .some((value) => correlationToken(value) === estimateToken));
    for (const row of matches) saved.push(await upsertEstimateAssociation(env, archiveId, {
      target_kind: 'estimate', target_id: row.record_id,
      target_reference: text(row.payload.estimateNumber || row.payload.number || row.record_id, '', 500),
      relationship: 'same-estimate', confidence: matches.length === 1 ? 1 : 0.5,
      state: matches.length === 1 ? 'confirmed' : 'needs-review',
      provenance_kind: 'exact-reference', evidence: { field: 'estimate_number', value: text(estimateNumber, '', 500) }
    }));
  }
  const invoiceToken = correlationToken(invoiceNumber);
  if (invoiceToken) {
    const matches = parsed.filter((row) => row.kind === 'job-cards' && row.payload.xeroInvoiceId &&
      [row.payload.invoiceNumber, row.payload.xeroInvoiceNumber, row.payload.xeroReference]
        .some((value) => correlationToken(value) === invoiceToken));
    for (const row of matches) saved.push(await upsertEstimateAssociation(env, archiveId, {
      target_kind: 'invoice', target_id: text(row.payload.xeroInvoiceId, '', 300),
      target_reference: text(row.payload.invoiceNumber || row.payload.xeroInvoiceNumber || row.payload.xeroReference, '', 500),
      relationship: 'billed-as', confidence: matches.length === 1 ? 1 : 0.5,
      state: matches.length === 1 ? 'confirmed' : 'needs-review',
      provenance_kind: 'exact-reference', evidence: { field: 'invoice_number', value: text(invoiceNumber, '', 500) }
    }));
  }
  return saved;
}

function archiveFilename(value) {
  return text(value, 'estimate-file', 180).replace(/[\\/\r\n"<>:|?*\u0000-\u001f]/g, '_').replace(/^\.+$/, 'file') || 'estimate-file';
}

async function sharePointGraphToken(env) {
  const tenant = text(env.ENTRA_TENANT_ID, '', 120);
  const clientId = text(env.SHAREPOINT_GRAPH_CLIENT_ID, '', 120);
  const clientSecret = text(env.SHAREPOINT_GRAPH_CLIENT_SECRET, '', 4000);
  if (!tenant || !clientId || !clientSecret || !text(env.SHAREPOINT_SITE_ID) || !text(env.SHAREPOINT_DRIVE_ID)) {
    throw Object.assign(new Error('Shared archive content access is not configured'), { status: 503 });
  }
  const cacheKey = `${tenant}:${clientId}`;
  const cached = SHAREPOINT_TOKEN_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' })
  });
  if (!response.ok) throw Object.assign(new Error('Shared archive content authentication failed'), { status: 503 });
  const token = await response.json();
  if (!token.access_token) throw Object.assign(new Error('Shared archive content authentication failed'), { status: 503 });
  const lifetime = Math.max(120, Number(token.expires_in) || 3600);
  SHAREPOINT_TOKEN_CACHE.set(cacheKey, { token: token.access_token, expiresAt: Date.now() + lifetime * 1000 });
  return token.access_token;
}

async function graphSharePointRequest(env, path, init = {}) {
  const token = await sharePointGraphToken(env);
  const response = await fetch(`https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(text(env.SHAREPOINT_SITE_ID, '', 500))}/drives/${encodeURIComponent(text(env.SHAREPOINT_DRIVE_ID, '', 500))}${path}`, {
    ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers || {}) }
  });
  return response;
}

function requireJobCardArchiveAdmin(identity) {
  if (!identity?.isAdmin && !identity?.isJobCardAdmin) throw Object.assign(new Error('Scanned job-card archive changes are restricted to Accounts'), { status: 403 });
}

function encodeDrivePath(path) {
  return String(path).split('/').map((part) => encodeURIComponent(part)).join('/');
}

async function ensureSharePointFolder(env, folderPath) {
  const siteId = text(env.SHAREPOINT_SITE_ID, '', 500);
  const driveId = text(env.SHAREPOINT_DRIVE_ID, '', 500);
  let current = '';
  for (const segment of String(folderPath).split('/').filter(Boolean)) {
    current = current ? `${current}/${segment}` : segment;
    const cacheKey = `${siteId}:${driveId}:${current}`;
    if (SHAREPOINT_FOLDER_CACHE.has(cacheKey)) continue;
    const path = `/root:/${encodeDrivePath(current)}`;
    let response = await graphSharePointRequest(env, path);
    if (response.status === 404) {
      const parent = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
      const childrenPath = parent ? `/root:/${encodeDrivePath(parent)}:/children` : '/root/children';
      response = await graphSharePointRequest(env, childrenPath, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: segment, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' })
      });
      if (response.status === 409) response = await graphSharePointRequest(env, path);
    }
    if (!response.ok) throw Object.assign(new Error('SharePoint job-card archive folders could not be prepared'), { status: 503 });
    let item;
    try { item = await response.json(); } catch (_) { item = null; }
    if (!item?.id || !item.folder) throw Object.assign(new Error('SharePoint job-card archive folder could not be verified'), { status: 503 });
    SHAREPOINT_FOLDER_CACHE.add(cacheKey);
  }
}

function jobCardSessionId(value) {
  const id = text(value, '', 80);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw Object.assign(new Error('Job-card upload session was not found'), { status: 404 });
  return id;
}

async function jobCardBatchStartEndpoint(request, env, identity, origin) {
  requireJobCardArchiveAdmin(identity);
  const body = await readJson(request);
  const result = await startJobCardBatch(env, body, identity);
  await ensureSharePointFolder(env, `JobCards/Source Batches/${result.batchId}`);
  await ensureSharePointFolder(env, 'JobCards/Records');
  return json({ ok: true, ...result }, result.duplicate ? 200 : 201, origin || '');
}

async function jobCardBatchStatusEndpoint(env, identity, batchId, origin) {
  requireJobCardArchiveAdmin(identity);
  return json(await jobCardBatchStatus(env, batchId), 200, origin || '');
}

async function jobCardUploadSessionEndpoint(request, env, identity, origin) {
  requireJobCardArchiveAdmin(identity);
  const body = await readJson(request);
  const purpose = text(body.purpose, '', 32);
  if (!['source-batch', 'job-card-page'].includes(purpose)) throw Object.assign(new Error('Upload purpose is invalid'), { status: 400 });
  const batch = await getJobCardBatch(env, body.batchId);
  let sourceFile = '';
  let recordId = null;
  let pageCount = 0;
  let sizeBytes = 0;
  let sha256 = '';
  let quickXorHash = '';
  let expectedPath = '';
  let manifestEntry = null;

  if (purpose === 'source-batch') {
    sourceFile = text(body.fileName, '', 180);
    const expected = batch.sources.find((source) => source.fileName === sourceFile);
    const candidate = {
      fileName: sourceFile, pageCount: Number(body.pageCount), sizeBytes: Number(body.sizeBytes),
      sha256: text(body.sha256, '', 64).toLowerCase(), quickXorHash: text(body.quickXorHash, '', 80)
    };
    if (!expected || JSON.stringify(candidate) !== JSON.stringify(expected)) throw Object.assign(new Error('Source PDF does not match the registered batch inventory'), { status: 409 });
    const existing = await env.DB.prepare('SELECT sharepoint_item_id FROM job_card_source_files WHERE batch_id=? AND source_file=?').bind(batch.batch_id, sourceFile).first();
    if (batch.status !== 'uploading' && !existing) throw Object.assign(new Error('The source batch is already complete'), { status: 409 });
    sizeBytes = candidate.sizeBytes;
    sha256 = candidate.sha256;
    quickXorHash = candidate.quickXorHash;
    pageCount = candidate.pageCount;
    expectedPath = `JobCards/Source Batches/${batch.batch_id}/${sourceFile}`;
  } else {
    if (!['source-complete', 'pages-complete'].includes(batch.status)) throw Object.assign(new Error('Upload all original source PDFs before adding page records'), { status: 409 });
    manifestEntry = await normalizeJobCardEntry({ ...body.manifestEntry, batchId: batch.batch_id });
    const source = batch.sources.find((item) => item.fileName === manifestEntry.sourceFile);
    const uploadedSource = await env.DB.prepare('SELECT sha256, quick_xor_hash FROM job_card_source_files WHERE batch_id=? AND source_file=?').bind(batch.batch_id, manifestEntry.sourceFile).first();
    if (!source || !uploadedSource || source.sha256 !== manifestEntry.sourceSha256 || source.quickXorHash !== manifestEntry.sourceQuickXorHash || manifestEntry.sourcePage > source.pageCount) {
      throw Object.assign(new Error('Job-card page does not match a completed source PDF'), { status: 409 });
    }
    recordId = manifestEntry.recordId;
    sourceFile = manifestEntry.sourceFile;
    sizeBytes = manifestEntry.sizeBytes;
    sha256 = manifestEntry.sha256;
    quickXorHash = manifestEntry.quickXorHash;
    pageCount = manifestEntry.sourcePage;
    expectedPath = `JobCards/Records/${recordId}.pdf`;
  }

  const graphPath = `/root:/${encodeDrivePath(expectedPath)}:/createUploadSession`;
  const graphResponse = await graphSharePointRequest(env, graphPath, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } })
  });
  if (!graphResponse.ok) throw Object.assign(new Error('SharePoint could not create the job-card upload session'), { status: 503 });
  const graphSession = await graphResponse.json();
  const uploadUrl = text(graphSession.uploadUrl, '', 5000);
  const expirationDateTime = text(graphSession.expirationDateTime, '', 80);
  if (!uploadUrl || !/^https:\/\//i.test(uploadUrl) || !Number.isFinite(Date.parse(expirationDateTime))) {
    throw Object.assign(new Error('SharePoint returned an invalid upload session'), { status: 503 });
  }
  const sessionId = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO job_card_upload_sessions
    (session_id, purpose, batch_id, record_id, source_file, size_bytes, expected_sha256,
     expected_quick_xor_hash, expected_path, page_count, manifest_entry_json, actor_oid, actor_upn, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(sessionId, purpose, batch.batch_id, recordId, sourceFile, sizeBytes, sha256, quickXorHash, expectedPath,
      pageCount, manifestEntry ? JSON.stringify(manifestEntry) : null, identity.oid, identity.upn, expirationDateTime).run();
  // Graph's preauthenticated URL is returned to this Accounts request only.
  // It is never persisted, logged, or included in subsequent responses.
  return json({ sessionId, uploadUrl, expirationDateTime }, 201, origin || '');
}

async function jobCardSessionForCompletion(env, sessionId) {
  const row = await env.DB.prepare('SELECT * FROM job_card_upload_sessions WHERE session_id=?').bind(sessionId).first();
  if (!row) throw Object.assign(new Error('Job-card upload session was not found'), { status: 404 });
  if (row.status === 'complete') return row;
  if (row.status === 'expired' || Date.parse(row.expires_at) <= Date.now()) {
    await env.DB.prepare(`UPDATE job_card_upload_sessions SET status='expired', expected_path=NULL,
      manifest_entry_json=NULL, completed_at=? WHERE session_id=?`)
      .bind(new Date().toISOString(), sessionId).run();
    throw Object.assign(new Error('Job-card upload session expired; create a new session to retry'), { status: 410 });
  }
  if (!row.expected_path || !row.expected_sha256 || !row.expected_quick_xor_hash) throw Object.assign(new Error('Job-card upload session is incomplete'), { status: 409 });
  return row;
}

async function graphCompletedJobCardFile(env, session) {
  const response = await graphSharePointRequest(env, `/root:/${encodeDrivePath(session.expected_path)}`);
  if (!response.ok) throw Object.assign(new Error(response.status === 404 ? 'SharePoint upload has not completed' : 'SharePoint upload could not be verified'), { status: response.status === 404 ? 409 : 503 });
  const item = await response.json();
  if (!item.id || Number(item.size) !== Number(session.size_bytes) || item.file?.hashes?.quickXorHash !== session.expected_quick_xor_hash) {
    throw Object.assign(new Error('SharePoint file size or QuickXorHash does not match the local manifest'), { status: 409 });
  }
  return item;
}

async function clearJobCardUploadSession(env, sessionId) {
  await env.DB.prepare(`UPDATE job_card_upload_sessions SET status='complete', expected_path=NULL,
    manifest_entry_json=NULL, completed_at=? WHERE session_id=?`)
    .bind(new Date().toISOString(), sessionId).run();
}

async function jobCardBatchCompleteEndpoint(request, env, identity, origin) {
  requireJobCardArchiveAdmin(identity);
  const body = await readJson(request);
  const sessionId = jobCardSessionId(body.sessionId);
  const session = await jobCardSessionForCompletion(env, sessionId);
  if (session.purpose !== 'source-batch') throw Object.assign(new Error('Upload session is not an original source PDF'), { status: 400 });
  const batch = await getJobCardBatch(env, session.batch_id);
  if (session.status !== 'complete') {
    const item = await graphCompletedJobCardFile(env, session);
    if (item.name && item.name !== session.source_file) throw Object.assign(new Error('SharePoint file name does not match the source inventory'), { status: 409 });
    const source = batch.sources.find((entry) => entry.fileName === session.source_file);
    if (!source) throw Object.assign(new Error('Original source is not part of the registered batch'), { status: 409 });
    await upsertJobCardSourceFile(env, batch.batch_id, source, item, identity);
    await clearJobCardUploadSession(env, sessionId);
  }
  const latest = await getJobCardBatch(env, session.batch_id);
  const sourceCount = Number((await env.DB.prepare('SELECT COUNT(*) AS count FROM job_card_source_files WHERE batch_id=?').bind(batch.batch_id).first())?.count) || 0;
  return json({ ok: true, batchId: latest.batch_id, status: latest.status, uploadedSourceCount: sourceCount }, 200, origin || '');
}

async function jobCardImportEndpoint(request, env, identity, origin) {
  requireJobCardArchiveAdmin(identity);
  const body = await readJson(request);
  const sessionId = jobCardSessionId(body.sessionId);
  const session = await jobCardSessionForCompletion(env, sessionId);
  if (session.purpose !== 'job-card-page') throw Object.assign(new Error('Upload session is not a job-card page'), { status: 400 });
  if (session.status === 'complete') {
    const existing = await getJobCardArchiveRecord(env, session.record_id);
    return json({ ok: true, recordId: existing.record_id, reviewState: existing.review_state, duplicate: true }, 200, origin || '');
  }
  const item = await graphCompletedJobCardFile(env, session);
  if (item.name && item.name !== `${session.record_id}.pdf`) throw Object.assign(new Error('SharePoint filename does not match the job-card record ID'), { status: 409 });
  let manifestEntry;
  try { manifestEntry = JSON.parse(session.manifest_entry_json || '{}'); } catch (_) { throw Object.assign(new Error('Job-card upload session manifest is invalid'), { status: 500 }); }
  const before = await env.DB.prepare('SELECT record_id FROM job_card_archive WHERE record_id=?').bind(session.record_id).first();
  const saved = await upsertJobCardArchive(env, {
    manifestEntry,
    sharepointItemId: item.id,
    sharepointPath: session.expected_path
  }, identity);
  const batch = await getJobCardBatch(env, session.batch_id);
  const importedCount = Number((await env.DB.prepare('SELECT COUNT(*) AS count FROM job_card_archive WHERE batch_id=?').bind(session.batch_id).first())?.count) || 0;
  if (importedCount >= batch.page_count) {
    await env.DB.prepare("UPDATE job_card_import_batches SET status='pages-complete', updated_at=CURRENT_TIMESTAMP WHERE batch_id=?").bind(session.batch_id).run();
  }
  await clearJobCardUploadSession(env, sessionId);
  return json({ ok: true, recordId: saved.recordId, reviewState: saved.reviewState, duplicate: Boolean(before) }, before ? 200 : 201, origin || '');
}

function projectJobCardArchive(row) {
  let candidates = {};
  let confirmedFields = {};
  try { candidates = JSON.parse(row.candidates_json || '{}'); } catch (_) {}
  try { confirmedFields = JSON.parse(row.confirmed_json || '{}'); } catch (_) {}
  return {
    record_id: row.record_id, batch_id: row.batch_id, source_file: row.source_file,
    source_page: row.source_page, card_type: row.card_type, ocr_text: row.ocr_text,
    mean_ocr_confidence: row.mean_ocr_confidence, candidates, confirmed_fields: confirmedFields,
    review_state: row.review_state, review_note: row.review_note || '', reviewed_at: row.reviewed_at || null
  };
}

async function listJobCardArchiveEndpoint(request, env, identity, origin) {
  const url = new URL(request.url);
  const result = await queryJobCardArchive(env, {
    q: url.searchParams.get('q'), cardType: url.searchParams.get('cardType'),
    from: url.searchParams.get('from'), to: url.searchParams.get('to'),
    cursor: url.searchParams.get('cursor'), limit: url.searchParams.get('limit')
  });
  return json(result, 200, origin || '');
}

async function jobCardArchiveDetailEndpoint(env, identity, recordId, origin) {
  const row = await getJobCardArchiveRecord(env, recordId);
  return json({ record: projectJobCardArchive(row) }, 200, origin || '');
}

async function jobCardArchiveReviewEndpoint(request, env, identity, recordId, origin) {
  const body = await readJson(request);
  const result = await reviewJobCardArchive(env, recordId, body, identity);
  return json({ ok: true, ...result }, 200, origin || '');
}

async function jobCardArchiveInvoiceLinkEndpoint(request, env, identity, origin, recordId, lookup = lookupXeroInvoice) {
  requireXeroAdmin(identity);
  const body = await readJson(request);
  const result = await linkArchivedJobCardInvoice(env, recordId, body.invoiceNumber, identity, (number) => lookup(env, body.tenantId || '', number));
  return json(result, 200, origin || '');
}

async function jobCardArchiveContentEndpoint(env, identity, recordId, origin) {
  const row = await getJobCardArchiveRecord(env, recordId);
  const response = await graphSharePointRequest(env, `/items/${encodeURIComponent(row.sharepoint_item_id)}/content`);
  if (!response.ok) throw Object.assign(new Error('Archived job-card content could not be retrieved'), { status: response.status === 404 ? 404 : 503 });
  return new Response(response.body, { status: 200, headers: {
    'content-type': 'application/pdf', 'content-length': String(row.size_bytes),
    'content-disposition': `inline; filename="${row.record_id}.pdf"`, 'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
    'x-frame-options': 'SAMEORIGIN', ...(origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' } : {})
  } });
}

async function jobCardRecordForAttachment(env, identity, recordId, { write = false } = {}) {
  const row = await env.DB.prepare('SELECT * FROM records WHERE record_id=?').bind(recordId).first();
  if (!row) throw Object.assign(new Error('Record not found'), { status: 404 });
  if (row.kind !== 'job-cards') throw Object.assign(new Error('Attachments are only available for job cards'), { status: 400 });
  if (row.status === 'Deleted') throw Object.assign(new Error('Record has been deleted'), { status: 410 });
  if (write && row.action === 'archive_import') throw Object.assign(new Error('Scanned job-card records are managed through Accounts review'), { status: 409 });
  const permitted = write ? canAccessRecord(identity, row) : canReadHistoryRecord(identity, row);
  if (!permitted) throw Object.assign(new Error('Record access is not permitted'), { status: 403 });
  return row;
}

async function jobCardAttachmentStartEndpoint(request, env, identity, recordId, origin) {
  const record = await jobCardRecordForAttachment(env, identity, recordId, { write: true });
  const metadata = normalizeJobCardAttachmentMetadata(await readJson(request));
  const existing = await findCompletedJobCardAttachment(env, record.record_id, metadata);
  if (existing) {
    await cleanupDuplicateJobCardAttachmentObjectsForTarget(env, existing.attachment_id);
    return json({ attachment: (await listJobCardAttachments(env, record.record_id)).find((item) => item.attachment_id === existing.attachment_id), duplicate: true }, 200, origin || '');
  }
  const attachmentId = crypto.randomUUID();
  const safeRecordFolder = /^[A-Za-z0-9_-]{1,180}$/.test(record.record_id) ? record.record_id : `record-${await sha256Base64Url(record.record_id)}`;
  const expectedPath = `JobCards/Attachments/${safeRecordFolder}/${attachmentId}-${metadata.fileName}`;
  const expirationDateTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const reserved = await reserveJobCardAttachmentUploadSession(env, {
    attachmentId, recordId: record.record_id, metadata, expectedPath,
    expiresAt: expirationDateTime, actor: identity
  });
  if (!reserved) throw Object.assign(new Error('A job-card revision can have at most 10 attachments and 100 MiB total'), { status: 413 });
  return json({ attachmentId, expirationDateTime }, 201, origin || '');
}

async function uploadJobCardAttachmentToSharePoint(env, session, bytes) {
  const expectedName = `${session.attachment_id}-${session.file_name}`;
  const path = `/root:/${encodeDrivePath(session.expected_path)}`;
  const existingResponse = await graphSharePointRequest(env, path);
  if (existingResponse.ok) {
    let existing;
    try { existing = await existingResponse.json(); } catch (_) { existing = null; }
    if (!existing?.id || !existing.file || existing.name !== expectedName) {
      throw Object.assign(new Error('SharePoint attachment path is occupied by an unexpected item'), { status: 409 });
    }
    // Never adopt a prior object based on provider metadata alone. Replace it
    // with the request bytes already checked against the reserved SHA-256.
    const cleanup = await graphSharePointRequest(env, `/items/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
    if (!cleanup.ok && cleanup.status !== 404) throw Object.assign(new Error('SharePoint could not clear a prior incomplete attachment'), { status: 503 });
  } else if (existingResponse.status !== 404) {
    throw Object.assign(new Error('SharePoint could not verify the attachment destination'), { status: 503 });
  }

  const createResponse = await graphSharePointRequest(env, `${path}:/createUploadSession`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ item: { name: expectedName, '@microsoft.graph.conflictBehavior': 'fail' } })
  });
  if (!createResponse.ok) throw Object.assign(new Error('SharePoint could not create the job-card attachment upload session'), { status: 503 });
  let graphSession;
  try { graphSession = await createResponse.json(); } catch (_) { graphSession = null; }
  const uploadUrl = text(graphSession?.uploadUrl, '', 5000);
  const expiresAt = text(graphSession?.expirationDateTime, '', 80);
  if (!uploadUrl || !/^https:\/\//i.test(uploadUrl) || !Number.isFinite(Date.parse(expiresAt))) {
    throw Object.assign(new Error('SharePoint returned an invalid attachment upload session'), { status: 503 });
  }

  try {
    const chunkBytes = 10 * 1024 * 1024;
    let item = null;
    for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
      const end = Math.min(offset + chunkBytes, bytes.byteLength);
      const chunk = bytes.slice(offset, end);
      const response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(chunk.byteLength),
          'Content-Range': `bytes ${offset}-${end - 1}/${bytes.byteLength}`,
          'Content-Type': 'application/octet-stream'
        },
        body: chunk
      });
      if (!response.ok) throw Object.assign(new Error('SharePoint could not store the job-card attachment'), { status: 503 });
      if (end === bytes.byteLength) {
        try { item = await response.json(); } catch (_) { item = null; }
      }
    }
    if (!item?.id) throw Object.assign(new Error('SharePoint did not confirm the uploaded attachment'), { status: 503 });
    return item;
  } catch (error) {
    try { await fetch(uploadUrl, { method: 'DELETE' }); } catch (_) {}
    throw error;
  }
}

async function deleteGraphSharePointItem(env, itemId) {
  const response = await graphSharePointRequest(env, `/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
  return response.ok || response.status === 404;
}

async function cleanupDuplicateJobCardAttachmentObject(env, session) {
  const itemId = text(session?.orphan_item_id, '', 500);
  if (!itemId) return;
  if (!await deleteGraphSharePointItem(env, itemId)) {
    throw Object.assign(new Error('SharePoint could not remove the duplicate attachment object'), { status: 503 });
  }
  await env.DB.prepare(`UPDATE job_card_attachment_upload_sessions SET orphan_item_id=NULL
    WHERE attachment_id=? AND status='duplicate' AND orphan_item_id=?`).bind(session.attachment_id, itemId).run();
}

async function cleanupDuplicateJobCardAttachmentObjectsForTarget(env, targetAttachmentId) {
  const result = await env.DB.prepare(`SELECT attachment_id, orphan_item_id FROM job_card_attachment_upload_sessions
    WHERE duplicate_of=? AND status='duplicate' AND orphan_item_id IS NOT NULL`).bind(targetAttachmentId).all();
  for (const session of result.results || []) await cleanupDuplicateJobCardAttachmentObject(env, session);
}

async function jobCardAttachmentUploadEndpoint(request, env, identity, recordId, attachmentId, origin) {
  const record = await jobCardRecordForAttachment(env, identity, recordId, { write: true });
  const session = await getJobCardAttachmentUploadSession(env, record.record_id, attachmentId);
  if (session.status === 'complete' || session.status === 'duplicate') {
    if (session.status === 'duplicate') await cleanupDuplicateJobCardAttachmentObject(env, session);
    const completed = await completeJobCardAttachmentUpload(env, session, null);
    const attachment = (await listJobCardAttachments(env, record.record_id)).find((item) => item.attachment_id === completed.attachment.attachment_id);
    return json({ ok: true, attachment, duplicate: completed.duplicate }, 200, origin || '');
  }
  if (session.status !== 'uploading') throw Object.assign(new Error('Attachment upload session is no longer active'), { status: 410 });
  if (Date.parse(session.expires_at) <= Date.now()) {
    await expireJobCardAttachmentUploadSession(env, session.attachment_id);
    throw Object.assign(new Error('Attachment upload session expired; select the file again to retry'), { status: 410 });
  }
  if (!session.expected_path) throw Object.assign(new Error('Attachment upload session is incomplete'), { status: 409 });

  const bytes = await readJobCardAttachmentBytes(request, session);
  const folderPath = session.expected_path.split('/').slice(0, -1).join('/');
  await ensureSharePointFolder(env, folderPath);
  const item = await uploadJobCardAttachmentToSharePoint(env, session, bytes);

  let result;
  try {
    result = await completeJobCardAttachmentUpload(env, session, item);
  } catch (error) {
    if (Number(error?.status) === 409 && item?.id) {
      if (await deleteGraphSharePointItem(env, item.id)) await expireJobCardAttachmentUploadSession(env, session.attachment_id);
    }
    throw error;
  }
  if (result.duplicate) {
    const duplicateSession = await getJobCardAttachmentUploadSession(env, record.record_id, session.attachment_id);
    await cleanupDuplicateJobCardAttachmentObject(env, duplicateSession);
  }
  const attachment = (await listJobCardAttachments(env, record.record_id)).find((entry) => entry.attachment_id === result.attachment.attachment_id);
  return json({ ok: true, attachment, duplicate: result.duplicate }, 200, origin || '');
}

async function jobCardAttachmentCompleteEndpoint(env, identity, recordId, attachmentId, origin) {
  const record = await jobCardRecordForAttachment(env, identity, recordId, { write: true });
  const session = await getJobCardAttachmentUploadSession(env, record.record_id, attachmentId);
  if (session.status === 'complete' || session.status === 'duplicate') {
    if (session.status === 'duplicate') await cleanupDuplicateJobCardAttachmentObject(env, session);
    const completed = await completeJobCardAttachmentUpload(env, session, null);
    return json({ ok: true, attachment: (await listJobCardAttachments(env, record.record_id)).find((item) => item.attachment_id === completed.attachment.attachment_id), duplicate: completed.duplicate }, 200, origin || '');
  }
  if (session.status === 'uploading' && Date.parse(session.expires_at) <= Date.now()) {
    await expireJobCardAttachmentUploadSession(env, session.attachment_id);
    throw Object.assign(new Error('Attachment upload session expired; select the file again to retry'), { status: 410 });
  }
  if (session.status === 'uploading') {
    throw Object.assign(new Error('Upload the file through the authenticated content route before completing the attachment'), { status: 409 });
  }
  throw Object.assign(new Error('Attachment upload session is no longer active'), { status: 410 });
}

async function jobCardAttachmentContentEndpoint(env, identity, recordId, attachmentId, origin) {
  const record = await jobCardRecordForAttachment(env, identity, recordId);
  const attachment = await getJobCardAttachment(env, record.record_id, attachmentId);
  const response = await graphSharePointRequest(env, `/items/${encodeURIComponent(attachment.sharepoint_item_id)}/content`);
  if (!response.ok) throw Object.assign(new Error('Job-card attachment could not be retrieved'), { status: response.status === 404 ? 404 : 503 });
  const filename = encodeURIComponent(attachment.file_name).replace(/[!'()*]/g, (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase());
  return new Response(response.body, { status: 200, headers: {
    'content-type': attachment.content_type,
    'content-length': String(attachment.size_bytes),
    'content-disposition': `inline; filename*=UTF-8''${filename}`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'x-frame-options': 'SAMEORIGIN',
    ...(origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' } : {})
  } });
}

async function graphFileBytes(response, limit = 20 * 1024 * 1024) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > limit) throw Object.assign(new Error('Archived file is too large to retrieve'), { status: 413 });
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > limit) { await reader.cancel(); throw Object.assign(new Error('Archived file is too large to retrieve'), { status: 413 }); }
    chunks.push(part.value);
  }
  const output = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}

async function listEstimateArchiveEndpoint(request, env, origin) {
  const url = new URL(request.url);
  const result = await queryEstimateArchive(env, {
    q: url.searchParams.get('q'), estimateNumber: url.searchParams.get('estimateNumber'),
    customer: url.searchParams.get('customer'), email: url.searchParams.get('email'),
    reference: url.searchParams.get('reference'), from: url.searchParams.get('from'),
    to: url.searchParams.get('to'), state: url.searchParams.get('state'),
    relatedJobId: url.searchParams.get('relatedJobId'), relatedInvoice: url.searchParams.get('relatedInvoice'),
    cursor: url.searchParams.get('cursor'), limit: url.searchParams.get('limit')
  });
  return json(result, 200, origin || '');
}

async function estimateArchiveDetailEndpoint(env, origin, archiveId) {
  const row = await env.DB.prepare(`SELECT id, canonical_id, source_kind, classification_state, message_direction,
    mailbox, sender_email, recipient_emails,
    subject, customer_display AS customer, customer_email, estimate_number, reference, sent_at,
    received_at
    FROM archive_messages WHERE id = ?`).bind(archiveId).first();
  if (!row) throw Object.assign(new Error('Archive message not found'), { status: 404 });
  const conversationId = await env.DB.prepare('SELECT conversation_id FROM archive_messages WHERE id = ?').bind(archiveId).first();
  const attachments = await env.DB.prepare(`SELECT id, source_attachment_id, file_name, mime_type,
    size_bytes, sha256 FROM archive_attachments WHERE message_id = ? ORDER BY created_at, id`).bind(archiveId).all();
  const associations = await env.DB.prepare(`SELECT id, target_kind, target_id, target_reference,
    relationship, confidence, state, provenance_kind, evidence_json, created_by, created_at, updated_at
    FROM archive_associations WHERE message_id = ? ORDER BY created_at, id`).bind(archiveId).all();
  let recipients = [];
  try { recipients = JSON.parse(row.recipient_emails || '[]'); } catch (_) {}
  let sourceCopies = [];
  try {
    const sources = await env.DB.prepare(`SELECT DISTINCT mailbox FROM estimate_mail_sources WHERE canonical_id = ? ORDER BY mailbox`).bind(row.canonical_id).all();
    sourceCopies = (sources.results || []).map((source) => ({ mailbox: source.mailbox }));
  } catch (_) { sourceCopies = []; }
  let conversation = [];
  if (conversationId?.conversation_id) {
    const result = await env.DB.prepare(`SELECT id, source_kind, classification_state, message_direction,
      mailbox, subject, sender_email, sent_at, received_at FROM archive_messages WHERE conversation_id = ?
      ORDER BY COALESCE(NULLIF(sent_at, ''), received_at), id LIMIT 500`).bind(conversationId.conversation_id).all();
    conversation = result.results || [];
  }
  // Exact, confirmed job/estimate associations make distinct mail threads for
  // the same work discoverable from one archive detail view.
  const relatedThreads = await env.DB.prepare(`SELECT DISTINCT m.id, m.source_kind, m.classification_state, m.message_direction,
      m.mailbox, m.subject, m.sender_email, m.sent_at, m.received_at
    FROM archive_associations base
    JOIN archive_associations related ON related.target_kind=base.target_kind AND related.target_id=base.target_id
    JOIN archive_messages m ON m.id=related.message_id
    WHERE base.message_id=? AND base.state='confirmed' AND base.target_kind IN ('job-card','estimate')
      AND related.state='confirmed' AND m.id<>?
    ORDER BY COALESCE(NULLIF(m.sent_at,''),m.received_at),m.id LIMIT 500`).bind(archiveId, archiveId).all();
  if (relatedThreads.results?.length) {
    const seen = new Set(conversation.map((item) => item.id));
    for (const item of relatedThreads.results) if (!seen.has(item.id)) { conversation.push(item); seen.add(item.id); }
    conversation.sort((a, b) => String(a.sent_at || a.received_at).localeCompare(String(b.sent_at || b.received_at)) || a.id.localeCompare(b.id));
  }
  if (conversation.length) {
    const placeholders = conversation.map(() => '?').join(',');
    const threadFiles = await env.DB.prepare(`SELECT id, message_id, file_name, mime_type, size_bytes FROM archive_attachments WHERE message_id IN (${placeholders}) ORDER BY created_at, id`).bind(...conversation.map((item) => item.id)).all();
    const filesByMessage = new Map();
    for (const item of threadFiles.results || []) {
      const values = filesByMessage.get(item.message_id) || [];
      values.push({ id: item.id, file_name: item.file_name, mime_type: item.mime_type, size_bytes: item.size_bytes });
      filesByMessage.set(item.message_id, values);
    }
    conversation = conversation.map((item) => ({ ...item, attachments: filesByMessage.get(item.id) || [] }));
  }
  const safeAttachments = (attachments.results || []).map(({ id, file_name, mime_type, size_bytes }) => ({ id, file_name, mime_type, size_bytes }));
  const safeAssociations = (associations.results || []).map(({ target_kind, target_id, target_reference, relationship, confidence, state }) => ({
    target_kind, target_reference, relationship, confidence, state,
    ...(target_kind === 'job-card' || target_kind === 'estimate' ? { target_id } : {})
  }));
  const { canonical_id: _canonicalId, ...safeMessage } = row;
  return json({ message: { ...safeMessage, recipient_emails: Array.isArray(recipients) ? recipients : [] }, sourceCopies, attachments: safeAttachments, associations: safeAssociations, conversation }, 200, origin || '');
}

async function estimateArchiveContentEndpoint(env, archiveId, contentId, origin = '') {
  let file;
  if (contentId === 'eml') {
    const row = await env.DB.prepare(`SELECT sharepoint_eml_item_id AS item_id, 'message.eml' AS file_name,
      'message/rfc822' AS mime_type FROM archive_messages WHERE id = ?`).bind(archiveId).first();
    if (!row || !row.item_id) throw Object.assign(new Error('Archived message content is not available'), { status: 404 });
    file = row;
  } else {
    file = await env.DB.prepare(`SELECT a.sharepoint_item_id AS item_id, a.file_name, a.mime_type
      FROM archive_attachments a WHERE a.id = ? AND a.message_id = ?`).bind(contentId, archiveId).first();
    if (!file || !file.item_id) throw Object.assign(new Error('Archived attachment is not available'), { status: 404 });
  }
  const response = await graphSharePointRequest(env, `/items/${encodeURIComponent(file.item_id)}/content`);
  if (!response.ok) throw Object.assign(new Error('Archived content could not be retrieved'), { status: response.status === 404 ? 404 : 503 });
  const bytes = await graphFileBytes(response);
  const name = archiveFilename(file.file_name);
  // EML is always downloaded as an attachment; HTML and other active content
  // are never rendered inline inside the portal origin.
  const mime = contentId === 'eml' || /(?:text\/html|application\/xhtml)/i.test(file.mime_type || '')
    ? (contentId === 'eml' ? 'message/rfc822' : 'application/octet-stream')
    : text(file.mime_type, 'application/octet-stream', 120).replace(/[\r\n;]/g, '');
  return new Response(bytes, { status: 200, headers: {
    'content-type': mime, 'content-length': String(bytes.byteLength),
    'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
    'x-frame-options': 'DENY', ...(origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' } : {})
  } });
}

async function createAppEstimateEndpoint(request, env, identity, origin) {
  const body = await readJson(request);
  const fileName = archiveFilename(body.fileName || body.file_name);
  const contentType = text(body.contentType || body.content_type, 'application/pdf', 120).replace(/[\r\n;]/g, '');
  const base64 = String(body.contentBase64 || body.content_base64 || '');
  if (!base64 || base64.length > 1_450_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw Object.assign(new Error('Estimate document is missing or too large'), { status: 400 });
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  if (!bytes.byteLength || bytes.byteLength > 1_000_000) throw Object.assign(new Error('Estimate document is missing or too large'), { status: 400 });
  const sourceRecordId = text(body.source_record_id || body.sourceRecordId, '', 240);
  if (!sourceRecordId) throw Object.assign(new Error('source_record_id is required for idempotent estimate filing'), { status: 400 });
  const sourceRecord = await env.DB.prepare('SELECT record_id, owner_oid, kind FROM records WHERE record_id = ?').bind(sourceRecordId).first();
  if (!sourceRecord || sourceRecord.kind !== 'estimates' || sourceRecord.owner_oid !== identity.oid) {
    throw Object.assign(new Error('Estimate record not found'), { status: 404 });
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const contentHash = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const identityBytes = new TextEncoder().encode(`${sourceRecordId}\0${contentHash}`);
  const recipients = body.recipient_emails || body.recipientEmails || body.to || [];
  const metadataFingerprint = JSON.stringify({
    estimate_number: text(body.estimate_number || body.estimateNumber, '', 500),
    customer: text(body.customer || body.client || body.client_company, '', 1000),
    customer_email: text(body.customer_email || body.customerEmail || body.client_email, '', 320).toLowerCase(),
    reference: text(body.reference || body.job_reference, '', 500),
    subject: text(body.subject, '', 1000),
    mailbox: text(body.mailbox || body.source_mailbox, '', 320).toLowerCase(),
    recipient_emails: (Array.isArray(recipients) ? recipients : String(recipients).split(/[;,\s]+/))
      .map((value) => text(value, '', 320).toLowerCase()).filter(Boolean).sort(),
    message_direction: text(body.message_direction || body.direction, '', 16),
    conversation_id: text(body.conversation_id || body.conversationId, '', 1000),
    sent_at: text(body.sent_at || body.sentAt, '', 80),
    received_at: text(body.received_at || body.receivedAt, '', 80)
  });
  const identityDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${new TextDecoder().decode(identityBytes)}\0${metadataFingerprint}`)));
  const documentId = [...identityDigest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const canonicalId = `app:${documentId}`;
  const existing = await env.DB.prepare(`SELECT m.id, a.id AS attachment_id FROM archive_messages m
    LEFT JOIN archive_attachments a ON a.message_id=m.id AND a.source_attachment_id=?
    WHERE m.canonical_id=? LIMIT 1`).bind(documentId, canonicalId).first();
  if (existing?.id && existing?.attachment_id) return json({ ok: true, id: existing.id, attachment_id: existing.attachment_id, duplicate: true }, 200, origin || '');
  const archiveInput = normalizeEstimateArchiveRecord({
    ...body, id: documentId, canonical_id: canonicalId, source_kind: 'app',
    source_message_id: documentId, classification_state: 'confirmed', sender_email: identity.upn,
    sent_at: text(body.sent_at || body.sentAt, now(), 80), received_at: text(body.received_at || body.receivedAt, now(), 80),
    content_sha256: contentHash,
    provenance: { source: 'portal-app', source_record_id: sourceRecordId, created_by_oid: identity.oid, created_by_upn: identity.upn }
  });
  const extension = fileName.match(/\.[A-Za-z0-9]{1,12}$/)?.[0] || '';
  // Portal-generated client estimates have their own SharePoint folder. The
  // authenticated email-ingestion flow continues to use Estimates/Incoming.
  const path = `/root:/Estimates/Sent%20from%20Portal/${contentHash}${encodeURIComponent(extension)}:/content`;
  const uploaded = await graphSharePointRequest(env, path, { method: 'PUT', headers: { 'content-type': contentType }, body: bytes });
  if (!uploaded.ok) throw Object.assign(new Error('Estimate document could not be archived'), { status: 503 });
  const item = await uploaded.json();
  const saved = await upsertEstimateArchive(env, { ...archiveInput, sharepoint_manifest_item_id: text(item.id, '', 500), provenance: JSON.parse(archiveInput.provenance_json) });
  const savedAssociations = await deriveArchiveAssociations(env, saved.id, {
    sourceRecordId, estimateNumber: archiveInput.estimate_number, reference: archiveInput.reference,
    invoiceNumber: text(body.invoice_number || body.invoiceNumber, '', 500)
  });
  const attachmentId = existing?.attachment_id || crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO archive_attachments
    (id, message_id, source_attachment_id, file_name, mime_type, size_bytes, sha256, sharepoint_item_id, provenance_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(message_id, source_attachment_id) DO UPDATE SET
      file_name=excluded.file_name, mime_type=excluded.mime_type, size_bytes=excluded.size_bytes,
      sha256=excluded.sha256, sharepoint_item_id=excluded.sharepoint_item_id, provenance_json=excluded.provenance_json`)
    .bind(attachmentId, saved.id, documentId, fileName, contentType, bytes.byteLength, contentHash, text(item.id, '', 500), JSON.stringify({ source: 'portal-app', source_record_id: sourceRecordId, created_by_oid: identity.oid })).run();
  return json({ ok: true, id: saved.id, attachment_id: attachmentId, associations: publicArchiveAssociations(savedAssociations) }, 201, origin || '');
}

function estimateProjection(row, payload) {
  const items = Array.isArray(payload.items) ? payload.items.slice(0, 80).map((item) => ({
    description: text(item && item.description, '', 500),
    quantity: Number(item && item.quantity) || 0,
    unit: Number(item && (item.unit ?? item.unitPrice)) || 0
  })).filter((item) => item.description) : [];
  return {
    estimate_number: text(payload.number || payload.estimateNumber || row.record_id, '', 160),
    estimate_date: text(payload.date || payload.dateOfEstimate || row.record_date, '', 80),
    client_company: text(payload.company || payload.clientCompany, '', 500),
    client_contact: text(payload.attention || payload.clientContact, '', 500),
    client_email: text(payload.email || payload.clientEmail, '', 500),
    validity: text(payload.validity, '30', 80),
    prepared_by: text(payload.preparedBy, '', 240),
    vat_rate: Number(payload.vatRate) || 0,
    reference: text(payload.reference, '', 500),
    opening: text(payload.opening, '', 3000),
    terms: text(payload.terms, '', 3000),
    items,
    subtotal: Number(payload.subtotal) || 0,
    vat: Number(payload.vat) || 0,
    total: Number(payload.total) || 0
  };
}

function jobProjection(row, payload) {
  return {
    job_ref: text(payload.jobReference || payload.ref || row.record_id, '', 180),
    client: text(payload.client || payload.company, '', 500),
    site: text(payload.site || payload.siteAddress, '', 1000),
    engineer: text(payload.engineer || payload.assignedEngineer, '', 240),
    planned_date: text(payload.plannedDate || payload.date || row.record_date, '', 80),
    description: text(payload.description, '', 3000),
    card_type: text(payload.cardType, 'EC', 20).toUpperCase() === 'MTA' ? 'MTA' : 'EC',
    job_status: text(payload.jobStatus || payload.status, row.status || 'Received', 100),
    job_revision: Math.max(1, Number(payload.jobRevision || payload.revision || 1) || 1),
    previous_record_id: text(payload.previousRecordId, '', MAX_RECORD_ID),
    invoice_number: text(payload.invoiceNumber, '', 180),
    xero_reference: text(payload.xeroReference, '', 240),
    xero_invoice_id: text(payload.xeroInvoiceId, '', 100),
    xero_invoice_status: text(payload.xeroInvoiceStatus, '', 80),
    xero_invoice_url: httpUrl(payload.xeroInvoiceUrl),
    xero_invoice_total: Number.isFinite(Number(payload.xeroInvoiceTotal)) ? Number(payload.xeroInvoiceTotal) : null,
    xero_invoice_amount_due: Number.isFinite(Number(payload.xeroInvoiceAmountDue)) ? Number(payload.xeroInvoiceAmountDue) : null,
    xero_invoice_currency: text(payload.xeroInvoiceCurrency, '', 20),
    xero_last_synced_at: text(payload.xeroLastSyncedAt, '', 80),
    job_email_url: httpUrl(payload.jobEmailUrl),
    job_email_message_id: text(payload.jobEmailMessageId, '', 500),
    update_reason: text(payload.updateReason, '', 1000),
    account_notes: text(payload.accountNotes, '', 2000)
  };
}

function taskProjection(row, payload) {
  return {
    task_title: text(payload.title, '', 500),
    task_body: text(payload.taskBody, '', TASK_BODY_PREVIEW_CHARS),
    task_group: ['general','engineer','admin'].includes(payload.taskGroup) ? payload.taskGroup : 'general',
    task_visibility: ['private', 'all_staff'].includes(payload.taskVisibility) ? 'all_staff' : text(payload.taskVisibility, '', 40),
    task_progress: text(payload.taskProgress, payload.taskVisibility ? 'to_do' : '', 40),
    assignee_upn: text(payload.assigneeUpn, '', 320),
    job_reference: text(payload.jobReference, '', 180),
    assignee: text(payload.assignee, '', 240),
    due_date: text(payload.due, '', 80),
    priority: text(payload.priority, 'Normal', 40)
  };
}

function calendarProjection(row, payload) {
  return {
    event_title: text(payload.title, '', 500),
    event_date: text(payload.date || row.record_date, '', 80),
    event_type: text(payload.type, 'General', 80),
    request_category: text(payload.requestCategory, '', 40),
    owner: text(payload.owner, '', 240),
    notes: text(payload.notes, '', 3000)
  };
}

function enquiryMessages(payload) {
  const raw = Array.isArray(payload.messages) ? payload.messages : [];
  return raw.slice(-100).map((message) => {
    const item = message && typeof message === 'object' ? message : { body: message };
    return {
      id: text(item.id || item.messageId, '', 180),
      direction: text(item.direction, 'inbound', 40).toLowerCase() === 'outbound' ? 'outbound' : 'inbound',
      author: text(item.author || item.from || item.sender, '', 240),
      body: text(item.body || item.message || item.text, '', 3000),
      at: text(item.at || item.sentAt || item.receivedAt || item.timestamp, '', 100),
      subject: text(item.subject, '', 500)
    };
  }).filter((message) => message.body || message.subject);
}

function enquiryProjection(row, payload) {
  return {
    enquiry_id: text(payload.enquiryId || payload.enquiry_id || row.record_id, '', MAX_RECORD_ID),
    customer_name: text(payload.customerName || payload.name, '', 500),
    customer_email: text(payload.customerEmail || payload.email, '', 500),
    customer_phone: text(payload.customerPhone || payload.phone, '', 120),
    request_type: text(payload.requestType || payload.request_type, 'General enquiry', 120),
    message: text(payload.message, '', 30000),
    conversation_url: httpUrl(payload.conversationUrl || payload.emailThreadUrl || payload.jobEmailUrl),
    conversation_id: text(payload.conversationId || payload.threadId || payload.emailMessageId, '', 500),
    thread_id: text(payload.threadId || payload.conversationId, '', 500),
    inbox_status: text(payload.inboxStatus || payload.mailboxStatus, 'Awaiting inbox synchronisation', 120),
    mailbox: text(payload.mailbox, 'GMT enquiries inbox', 240),
    reply_to: text(payload.replyTo || payload.customerEmail || payload.email, '', 500),
    messages: enquiryMessages(payload)
  };
}

function projectRow(row, includeDetails = true, env = null, payPeriods = defaultPayPeriods()) {
  const rawPayload = payloadObject(row);
  const payload = rawPayload && typeof rawPayload === 'object' ? { ...rawPayload } : {};
  const result = {
    kind: row.kind,
    employee_name: row.employee_name,
    employee_upn: row.owner_upn,
    start_date: row.start_date || '',
    end_date: row.end_date || '',
    record_date: row.record_date || '',
    action: row.action,
    status: row.status,
    submitted_at: row.submitted_at,
    updated_at: row.updated_at,
    issue: row.issue || '',
    source_record_id: row.record_id,
    can_edit: row.kind === 'timesheets' && isCurrentPayMonthRecord(row, 'Europe/London', new Date(), payPeriods),
    source: 'portal-d1',
    synthetic: syntheticRecord(row, payload)
  };
  const sourceAttachmentIds = (() => {
    try {
      const parsed = JSON.parse(row.source_attachment_ids || '[]');
      return Array.isArray(parsed) ? parsed.slice(0, 200).map((value) => text(value, '', 160)).filter(Boolean) : [];
    } catch (_) {
      return [];
    }
  })();
  if (row.reconciliation_key || row.source_message_key || row.source_variant_status || sourceAttachmentIds.length) {
    result.reconciliation = {
      key: text(row.reconciliation_key, '', 500),
      source_message_key: text(row.source_message_key, '', 500),
      source_attachment_ids: sourceAttachmentIds,
      variant_status: text(row.source_variant_status, '', 80),
      reconciled_at: text(row.reconciled_at, '', 100)
    };
  }
  const directory = env ? staffDirectory(env) : [];
  const directoryEntry = directoryEntryFor(directory, row.employee_name, row.owner_upn)
    || directoryEntryFor(historicalEmployeeAliases(env), row.employee_name, row.owner_upn);
  // Current roster members and verified historical aliases can appear in
  // timesheet history. Keep other administrative/legacy rows in the explicit
  // synthetic audit view; other document categories are unaffected.
  if (directory.length && ['timesheets', 'clock'].includes(row.kind) && !directoryEntry) result.synthetic = true;
  const scheduleWeekdays = Array.isArray(payload.scheduleWeekdays)
    ? payload.scheduleWeekdays.map((day) => Number(day)).filter((day) => day >= 1 && day <= 7)
    : (directoryEntry?.workdays || []);
  if (scheduleWeekdays.length) {
    result.schedule_weekdays = scheduleWeekdays;
    result.schedule_label = scheduleWeekdays.map((day) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day % 7]).join(', ');
  }
  if (row.dispatch_status) {
    result.dispatch = {
      status: row.dispatch_status,
      attempts: Number(row.dispatch_attempts || 0),
      queued_at: row.dispatch_queued_at || '',
      sent_at: row.dispatch_last_sent_at || '',
      error: row.dispatch_last_error || ''
    };
  }
  if (!includeDetails) return result;
  // Timesheet rows are needed by the calendar and spreadsheet preview. The
  // original D1 projection only exposed the header, which made Accounts
  // completion counts disagree with the day-level view. Keep the bounded
  // payload on the protected projection. Historical imports may have shifted
  // explicit Date values into their declared week; restore the retained
  // source Date for reporting without rewriting the stored audit record.
  if (row.kind === 'timesheets' || row.kind === 'clock') {
    const rawRows = Array.isArray(payload.rows)
      ? payload.rows
      : Array.isArray(payload.dailyRows)
        ? payload.dailyRows
        : Array.isArray(payload.daily_rows)
          ? payload.daily_rows
          : [];
    const aligned = rawRows.length ? preserveOriginalDailyDates(rawRows) : { rows: rawRows, issue: '' };
    // A deletion-only pay-month correction still needs its tombstones in the
    // protected projection; otherwise the source rows reappear after reload.
    if (row.action === 'pay_month_correction' && !rawRows.length) result.payload = payload;
    if (rawRows.length) {
      payload.rows = safePayloadValue(aligned.rows);
      result.payload = payload;
      result.daily_rows_count = aligned.rows.length;
      result.daily_dates = aligned.rows.map((item) => upstreamDateKey(item?.date)).filter(Boolean).filter((date, index, values) => values.indexOf(date) === index);
    }
    if (aligned.issue) {
      result.date_correction_issue = aligned.issue;
      result.issue = [result.issue, aligned.issue].filter(Boolean).join(' · ');
    }
  }
  if (row.kind === 'estimates') Object.assign(result, estimateProjection(row, payload));
  if (row.kind === 'job-cards') Object.assign(result, jobProjection(row, payload));
  if (row.kind === 'tasks') Object.assign(result, taskProjection(row, payload));
  if (row.kind === 'calendar') Object.assign(result, calendarProjection(row, payload));
  if (row.kind === 'enquiries') Object.assign(result, enquiryProjection(row, payload));
  return result;
}

function staffDirectory(env) {
  const raw = text(env.STAFF_DIRECTORY_JSON, '', 30000);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    return parsed.map((entry) => {
      if (typeof entry === 'string') return { name: text(entry, '', 240), upn: '', workdays: [] };
      const rawWorkdays = entry?.workdays || entry?.scheduledWeekdays || entry?.scheduled_weekdays || [];
      const workdays = Array.isArray(rawWorkdays)
        ? rawWorkdays.map((day) => {
          if (typeof day === 'number' || /^\d+$/.test(String(day))) return Number(day);
          const names = { sun: 7, sunday: 7, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
          return names[String(day || '').trim().toLowerCase()] || 0;
        }).filter((day, index, values) => day >= 1 && day <= 7 && values.indexOf(day) === index)
        : [];
      return {
        name: text(entry?.name || entry?.displayName || entry?.employee_name, '', 240),
        upn: text(entry?.upn || entry?.email || entry?.employee_upn, '', 320).toLowerCase(),
        workdays
      };
    }).filter((entry) => {
      const key = entry.upn || entry.name.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } catch (_) {
    return [];
  }
}

// Task assignment can include office staff without altering the attendance
// roster or its scheduled-workday and payroll reporting semantics.
function taskStaffDirectory(env) {
  const roster = staffDirectory(env);
  const additions = staffDirectory({ STAFF_DIRECTORY_JSON: env?.TASK_STAFF_DIRECTORY_EXTRA_JSON });
  const seen = new Set(roster.map(person => person.upn).filter(Boolean));
  for (const person of additions) {
    if (!person.upn || seen.has(person.upn)) continue;
    seen.add(person.upn);
    roster.push(person);
  }
  return roster;
}

// Historical identities have verified mailboxes but are not part of the
// current attendance roster or its missing-day completion report.
function historicalEmployeeAliases(env) {
  return staffDirectory({ STAFF_DIRECTORY_JSON: env?.HISTORICAL_EMPLOYEE_ALIASES_JSON });
}

function upstreamValue(row, keys) {
  for (const key of keys) {
    if (row && row[key] !== undefined && row[key] !== null && String(row[key]).trim()) return upstreamScalar(row[key]);
  }
  return '';
}

// SharePoint choice/person/date fields can arrive as `{Value: ...}`, while
// the same flow may return a plain scalar on another run. Unwrap the common
// envelopes at the Worker boundary so an employee is still matched to the
// configured roster and a date is still usable by the calendar.
function upstreamScalar(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  for (const key of ['value', 'Value', 'displayValue', 'DisplayValue', 'displayName', 'DisplayName', 'email', 'Email', 'name', 'Name']) {
    if (value[key] !== undefined && value[key] !== null && String(value[key]).trim()) return value[key];
  }
  return value;
}

// The history flow has returned a few different shapes over its lifetime:
// some runs expose a JSON object, some expose the record attachment as a
// string in Issue, and older runs expose the daily object itself. Keep the
// normalisation at this boundary so the portal can render the same useful
// day-level view for every source shape.
function parseUpstreamCsv(value) {
  const lines = String(value || '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2 || !/^status\s*,/i.test(lines[0])) return null;
  function cells(line) {
    const output = []; let current = ''; let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const character = line[index];
      if (character === '"') {
        if (quoted && line[index + 1] === '"') { current += '"'; index += 1; }
        else quoted = !quoted;
      } else if (character === ',' && !quoted) { output.push(current.trim()); current = ''; }
      else current += character;
    }
    output.push(current.trim()); return output;
  }
  const headers = cells(lines[0]).map((heading) => heading.toLowerCase().replace(/[^a-z0-9]+/g, ''));
  return lines.slice(1, 81).map((line) => {
    const values = cells(line); const fields = {};
    headers.forEach((heading, index) => { fields[heading] = values[index] || ''; });
    return {
      date: fields.date || '', start: fields.start || '', finish: fields.finish || '',
      break: fields.break || '', absenceReason: fields.absencereason || '',
      workedHours: fields.workedhours || '', basicHours: fields.basichours || '',
      ot15Hours: fields.ot15hours || '', ot20Hours: fields.ot20hours || '',
      status: fields.status || '', category: fields.category || '',
      weekStart: fields.weekstart || '', weekEnd: fields.weekend || '',
      payMonth: fields.paymonth || '', note: fields.note || ''
    };
  }).filter((row) => row.date || row.start || row.finish || row.absenceReason);
}

function parseUpstreamJson(value) {
  if (value && typeof value === 'object') return value;
  const raw = text(value, '', 120000).trim();
  if (!raw) return null;
  const csvRows = parseUpstreamCsv(raw);
  if (csvRows) return csvRows;
  if (/^[\[{]/.test(raw)) {
    try {
      return JSON.parse(raw);
    } catch (_) {
      // Fall through to the base64 decoder. A malformed JSON attachment must
      // never be treated as a human-readable issue value.
    }
  }
  // Power Automate can expose file content as base64 when an attachment is
  // passed through a legacy SharePoint action. Decode only plausible base64
  // text and accept it when the decoded value is JSON.
  const compact = raw.replace(/\s+/g, '');
  if (compact.length < 8 || compact.length % 4 === 1 || !/^[A-Za-z0-9+/_=-]+$/.test(compact)) return null;
  try {
    const decoded = atob(compact.replace(/-/g, '+').replace(/_/g, '/'));
    const trimmed = decoded.trim();
    if (!/^[\[{]/.test(trimmed)) return null;
    return JSON.parse(trimmed);
  } catch (_) {
    return null;
  }
}

function upstreamObjectValue(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const actualKeys = Object.keys(value);
  for (const wanted of keys.map((key) => String(key).toLowerCase())) {
    const actual = actualKeys.find((key) => key.toLowerCase() === wanted);
    if (actual) return upstreamScalar(value[actual]);
  }
  return undefined;
}

const UPSTREAM_DAILY_ROW_KEYS = [
  'rows', 'daily_rows', 'dailyRows', 'records', 'values', 'data', 'items', 'entries', 'dayRows', 'daily',
  'timesheet', 'timesheets', 'attachments', 'files', 'file', 'attachment',
  'attachment_content', 'attachmentContent', 'attachment_contents', 'attachmentContents',
  'file_content', 'fileContent', 'file_contents', 'fileContents', 'calendarSync', 'calendar_sync',
  'calendarSyncPayload', 'calendar_sync_payload'
];
const UPSTREAM_DAILY_ENVELOPE_KEYS = [
  'payload', 'body', 'result', 'response', 'content', 'value', 'item', 'fields', 'properties',
  'contentBytes', 'contentBase64', 'base64', 'attachmentContent'
];
const UPSTREAM_DAILY_VALUE_KEYS = [
  'date', 'record_date', 'recordDate', 'workDate', 'day', 'startTime', 'start', 'clockIn', 'clock_in',
  'finishTime', 'finish', 'clockOut', 'clock_out', 'absenceReason', 'absenceStatus', 'workedMinutes',
  'worked_minutes', 'workedHours', 'worked_hours', 'hours', 'totalHours', 'basicHours', 'basic_hours',
  'ot15Hours', 'ot15_hours', 'ot20Hours', 'ot20_hours', 'lunchMinutes', 'lunch_minutes', 'breakMinutes',
  'break_minutes', 'break', 'action', 'clockAction', 'clock_action', 'time', 'timestamp'
];

function upstreamLooksLikeDailyRow(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return UPSTREAM_DAILY_VALUE_KEYS.some((key) => {
    const item = upstreamObjectValue(value, [key]);
    return item !== '' && item !== null && item !== undefined;
  });
}

function collectUpstreamDailyRows(value, depth = 0, seen = new Set()) {
  if (depth > 8) return [];
  const parsed = parseUpstreamJson(value);
  if (!parsed) return [];
  if (Array.isArray(parsed)) {
    const rows = [];
    parsed.forEach((item) => {
      const nested = collectUpstreamDailyRows(item, depth + 1, seen);
      if (nested.length) rows.push(...nested);
      else if (upstreamLooksLikeDailyRow(item)) rows.push(item);
    });
    return rows.slice(0, 80);
  }
  if (typeof parsed !== 'object') return [];
  if (seen.has(parsed)) return [];
  seen.add(parsed);
  // Prefer known row containers before treating a wrapper with a summary
  // date as the row itself. This keeps every day from nested flow responses.
  for (const key of UPSTREAM_DAILY_ROW_KEYS) {
    const nestedValue = upstreamObjectValue(parsed, [key]);
    if (nestedValue === '' || nestedValue === null || nestedValue === undefined) continue;
    const rows = collectUpstreamDailyRows(nestedValue, depth + 1, seen);
    if (rows.length) return rows.slice(0, 80);
  }
  if (upstreamLooksLikeDailyRow(parsed)) return [parsed];
  for (const key of UPSTREAM_DAILY_ENVELOPE_KEYS) {
    const nestedValue = upstreamObjectValue(parsed, [key]);
    if (nestedValue === '' || nestedValue === null || nestedValue === undefined) continue;
    const rows = collectUpstreamDailyRows(nestedValue, depth + 1, seen);
    if (rows.length) return rows.slice(0, 80);
  }
  return [];
}

function upstreamDailyRows(value) {
  const rows = collectUpstreamDailyRows(value);
  const seen = new Set();
  return rows.filter((row) => {
    // Weekly submissions commonly carry the same day rows in both the XLSX
    // and CSV attachments. Collapse those byte-for-byte logical duplicates,
    // while retaining separate source records when an ID, note or timestamp
    // distinguishes them.
    const signature = [
      upstreamObjectValue(row, ['recordId', 'record_id', 'sourceRecordId', 'source_record_id']),
      upstreamObjectValue(row, ['submissionId', 'submission_id']),
      upstreamObjectValue(row, ['date', 'record_date', 'recordDate', 'Date', 'workDate']),
      upstreamObjectValue(row, ['start', 'startTime', 'start_time', 'clockIn', 'clock_in']),
      upstreamObjectValue(row, ['finish', 'finishTime', 'finish_time', 'clockOut', 'clock_out']),
      upstreamObjectValue(row, ['lunchMinutes', 'lunch_minutes', 'breakMinutes', 'break_minutes', 'break']),
      upstreamObjectValue(row, ['absenceStatus', 'absence_status', 'absenceReason', 'absence_reason', 'absence']),
      upstreamObjectValue(row, ['workedMinutes', 'worked_minutes', 'workedHours', 'worked_hours', 'hours', 'totalHours']),
      upstreamObjectValue(row, ['note', 'notes', 'description', 'Note']),
      upstreamObjectValue(row, ['submittedAt', 'submitted_at', 'Submitted At'])
    ].map((item) => text(item, '', 500)).join('|');
    if (!signature || seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

function preserveOriginalDailyDates(rows) {
  const sourceRows = Array.isArray(rows) ? rows : [];
  let restored = 0;
  const dated = sourceRows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    const date = upstreamDateKey(upstreamObjectValue(row, ['date', 'record_date', 'recordDate', 'Date', 'workDate']));
    const sourceDate = upstreamDateKey(upstreamObjectValue(row, ['sourceDate', 'source_date', 'originalDate', 'original_date']));
    if (!sourceDate || sourceDate === date) return row;
    restored += 1;
    return { ...row, date: sourceDate, legacyAlignedDate: date || undefined };
  });
  return {
    rows: dated,
    issue: restored
      ? `${restored} daily Date value(s) restored from the original source; previous week-aligned dates are retained for audit.`
      : ''
  };
}

function upstreamPayloadAndRows(row) {
  const candidates = [
    'payload', 'payload_json', 'payloadJson', 'record_json', 'recordJson', 'Record JSON',
    'attachment_record', 'attachmentRecord', 'record_attachment', 'recordAttachment',
    'attachment_content', 'attachmentContent', 'attachment_contents', 'attachmentContents',
    'file_content', 'fileContent', 'file_contents', 'fileContents',
    'daily_rows', 'dailyRows', 'rows', 'Rows', 'record', 'Record', 'issue', 'Issue',
    'body_json', 'bodyJson', 'json_content', 'jsonContent', 'gmt_payload', 'gmt_daily_rows',
    'daily_rows_json', 'dailyRowsJson', 'gmt_calendar_sync_payload', 'calendarSyncPayload',
    'calendar_sync_payload', 'calendarSync', 'calendar_sync'
  ];
  for (const key of candidates) {
    const value = upstreamObjectValue(row, [key]);
    if (value === '' || value === null || value === undefined) continue;
    const parsed = parseUpstreamJson(value);
    const rows = upstreamDailyRows(parsed);
    if (rows.length) return { payload: parsed, rows };
  }
  const directRows = upstreamDailyRows(row);
  return directRows.length ? { payload: row, rows: directRows } : { payload: null, rows: [] };
}

function numericUpstreamValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function upstreamWeekday(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return 0;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  if (Number.isNaN(date.getTime())) return 0;
  const day = date.getUTCDay();
  return day === 0 ? 7 : day;
}

function upstreamDateKey(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

function upstreamDailyWindow(startDate, endDate, rows) {
  const dates = (Array.isArray(rows) ? rows : [])
    .map((row) => upstreamDateKey(row?.date))
    .filter(Boolean)
    .sort();
  if (!dates.length) return null;
  const declaredStart = upstreamDateKey(startDate);
  const declaredEnd = upstreamDateKey(endDate);
  if (!declaredStart || !declaredEnd) return null;
  const insideDeclaredWindow = dates.filter((date) => date >= declaredStart && date <= declaredEnd).length;
  if (insideDeclaredWindow || dates[dates.length - 1] > datePlusDays(dates[0], 6)) return null;
  // A forwarded/legacy SharePoint row can carry the following week's email
  // header while its attached daily rows belong to the preceding week. When
  // every daily date is coherent but outside that header, use the daily window
  // for reporting and retain the header below as an audit issue.
  const first = dates[0];
  const weekday = upstreamWeekday(first);
  const effectiveStart = datePlusDays(first, -(weekday ? weekday - 1 : 0));
  return effectiveStart ? {
    start: effectiveStart,
    end: datePlusDays(effectiveStart, 6),
    first,
    last: dates[dates.length - 1]
  } : null;
}

function upstreamBreakMinutes(value) {
  const number = numericUpstreamValue(value);
  if (number !== null) return number;
  const raw = text(value, '', 80).trim().toLowerCase();
  if (!raw) return null;
  if (/^(?:no\s*break|none|not[- ]?taken|no)$/.test(raw)) return 0;
  const hours = raw.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/);
  const minutes = raw.match(/(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b/);
  if (!hours && !minutes) return null;
  return (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0);
}

// Timesheet sources use the same compact clock values as the portal form, but
// older SharePoint rows sometimes contain an ISO timestamp.  Keep this parser
// deliberately timezone-neutral: a timesheet's entered clock values are local
// workday times, so the duration must not shift when the record is viewed in a
// different browser timezone.
function upstreamTimeMinutes(value) {
  if (value === null || value === undefined || value === '') return null;
  const raw = String(value).trim().toLowerCase();
  const iso = raw.match(/(?:t|\s)(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?$/i);
  const match = iso || raw.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute > 59) return null;
  if (!iso && match[3]) {
    if (hour < 1 || hour > 12) return null;
    if (match[3] === 'pm' && hour < 12) hour += 12;
    if (match[3] === 'am' && hour === 12) hour = 0;
  }
  return hour >= 0 && hour <= 23 ? hour * 60 + minute : null;
}

function breakMinutesFromNote(value) {
  const raw = text(value, '', 3000);
  const match = raw.match(/\bbreak\s*:\s*(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  return /hours?|hrs?|h/i.test(match[2]) ? amount * 60 : amount;
}

function booleanUpstreamValue(value) {
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined || value === '') return null;
  if (/^(true|yes|y|1|taken|added)$/i.test(String(value).trim())) return true;
  if (/^(false|no|no\s*break|n|0|none|not[- ]?taken|na)$/i.test(String(value).trim())) return false;
  return null;
}

function normaliseUpstreamDailyRow(row, defaults = {}) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const explicitDate = upstreamObjectValue(row, ['date', 'record_date', 'recordDate', 'Date', 'workDate', 'day']);
  const date = text(explicitDate || (defaults.allowRecordDate ? defaults.date : ''), '', 80);
  const sourceDate = text(upstreamObjectValue(row, ['sourceDate', 'source_date', 'originalDate', 'original_date']), '', 80);
  const legacyAlignedDate = text(upstreamObjectValue(row, ['legacyAlignedDate']), '', 80);
  const start = text(upstreamObjectValue(row, ['start', 'startTime', 'start_time', 'clockIn', 'clock_in', 'dayStart', 'day_start', 'Start']), '', 40);
  const finish = text(upstreamObjectValue(row, ['finish', 'finishTime', 'finish_time', 'clockOut', 'clock_out', 'dayFinish', 'day_finish', 'Finish']), '', 40);
  const lunchStart = text(upstreamObjectValue(row, ['lunchStart', 'lunch_start', 'breakStart', 'break_start', 'Lunch start']), '', 40);
  const lunchEnd = text(upstreamObjectValue(row, ['lunchEnd', 'lunch_end', 'breakEnd', 'break_end', 'Lunch end']), '', 40);
  const note = text(upstreamObjectValue(row, ['description', 'note', 'notes', 'Note']), '', 3000);
  const rawLunch = upstreamObjectValue(row, ['lunchMinutes', 'lunch_minutes', 'breakMinutes', 'break_minutes', 'break', 'Break']);
  const lunchMinutes = upstreamBreakMinutes(rawLunch)
    ?? breakMinutesFromNote(note)
    ?? (upstreamTimeMinutes(lunchStart) !== null && upstreamTimeMinutes(lunchEnd) !== null
      ? Math.max(0, upstreamTimeMinutes(lunchEnd) - upstreamTimeMinutes(lunchStart))
      : null);
  const lunchHad = booleanUpstreamValue(upstreamObjectValue(row, ['lunchHad', 'lunch_had', 'breakTaken', 'break_taken', 'hadBreak']));
  const absenceStatus = text(upstreamObjectValue(row, ['absenceStatus', 'absence_status', 'absenceReason', 'absence_reason', 'absence', 'Absence reason']), 'NA', 160);
  const unpaidAbsence = /^un-paid$/i.test(absenceStatus.trim());
  const status = text(upstreamObjectValue(row, ['status', 'Status']), defaults.status || 'Recorded', 120);
  const rowSubmittedAt = text(upstreamObjectValue(row, ['submittedAt', 'submitted_at', 'Submitted At']), defaults.submittedAt || '', 100);
  const sourceRecordId = text(upstreamObjectValue(row, ['recordId', 'record_id', 'sourceRecordId', 'source_record_id']), '', MAX_RECORD_ID);
  let breakStatus = text(upstreamObjectValue(row, ['breakStatus', 'break_status', 'Break']), '', 80);
  if (/^(?:no\s*break|none|not[- ]?taken|no|0)$/i.test(breakStatus)) breakStatus = 'not-taken';
  else if (/^(?:yes|taken|added)$/i.test(breakStatus) || /\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m)\b/i.test(breakStatus)) breakStatus = 'added';
  breakStatus = breakStatus
    || (lunchHad === false ? 'not-taken' : '')
    || (lunchHad === true ? 'added' : '')
    || (lunchMinutes !== null && lunchMinutes > 0 ? 'added' : '')
    || (/break:\s*(?:no break|none|not taken)/i.test(note) ? 'not-taken' : '');
  const reportedWorkedHours = numericUpstreamValue(upstreamObjectValue(row, ['workedHours', 'worked_hours', 'hours', 'totalHours', 'Worked hours']));
  const basicHours = numericUpstreamValue(upstreamObjectValue(row, ['basicHours', 'basic_hours', 'Basic hours']));
  const ot15Hours = numericUpstreamValue(upstreamObjectValue(row, ['ot15Hours', 'ot15_hours', 'overtime15Hours', 'OT x1.5 hours']));
  const ot20Hours = numericUpstreamValue(upstreamObjectValue(row, ['ot20Hours', 'ot20_hours', 'overtime20Hours', 'OT x2.0 hours']));
  const reportedWorkedMinutes = numericUpstreamValue(upstreamObjectValue(row, ['workedMinutes', 'worked_minutes', 'Worked minutes']))
    ?? (reportedWorkedHours !== null ? reportedWorkedHours * 60 : null);
  const startMinutes = upstreamTimeMinutes(start);
  const finishMinutes = upstreamTimeMinutes(finish);
  let workedMinutes = null;
  let calculationSource = 'unavailable';
  const validationIssues = [];
  if (!date) validationIssues.push('Date missing');
  if (unpaidAbsence) {
    workedMinutes = 0;
    calculationSource = 'unpaid absence';
  } else if (!/^(?:na|n\/a|none|no absence|not applicable)$/i.test(absenceStatus.trim())) {
    workedMinutes = reportedWorkedMinutes === null ? 0 : reportedWorkedMinutes;
    calculationSource = reportedWorkedMinutes === null ? 'absence' : 'reported absence total';
  } else if (startMinutes !== null && finishMinutes !== null) {
    if (finishMinutes > startMinutes) {
      workedMinutes = Math.max(0, finishMinutes - startMinutes - (lunchMinutes || 0));
      calculationSource = 'clock interval';
    } else if (finishMinutes === startMinutes) {
      validationIssues.push('Clock in and clock out are the same time');
      calculationSource = 'invalid clock interval';
    } else {
      validationIssues.push('Finish is earlier than clock in');
      calculationSource = 'invalid clock interval';
    }
  } else {
    if (startMinutes === null) validationIssues.push('Clock in missing');
    if (finishMinutes === null) validationIssues.push('Clock out missing');
  }
  const result = {
    recordId: sourceRecordId || (defaults.sourceRecordId && date ? `${defaults.sourceRecordId}|${date}` : defaults.sourceRecordId || ''),
    submissionId: text(upstreamObjectValue(row, ['submissionId', 'submission_id']), defaults.sourceRecordId || '', MAX_RECORD_ID),
    date,
    sourceDate: sourceDate && sourceDate !== date ? sourceDate : '',
    legacyAlignedDate,
    action: text(upstreamObjectValue(row, ['action', 'Action']), defaults.action || 'submission', 100),
    status,
    absenceStatus,
    start,
    finish,
    lunchStart,
    lunchEnd,
    lunchMinutes,
    lunchHad,
    breakStatus,
    workedMinutes,
    workedHours: workedMinutes !== null ? workedMinutes / 60 : null,
    reportedWorkedHours,
    reportedWorkedMinutes,
    calculationSource,
    basicHours: unpaidAbsence ? 0 : basicHours,
    ot15Hours: unpaidAbsence ? 0 : ot15Hours,
    ot20Hours: unpaidAbsence ? 0 : ot20Hours,
    weightedHours: unpaidAbsence ? 0 : numericUpstreamValue(upstreamObjectValue(row, ['weightedHours', 'weighted_hours'])),
    location: text(upstreamObjectValue(row, ['location', 'site', 'Location / site']), '', 500),
    note,
    submittedAt: rowSubmittedAt,
    source: 'microsoft-365',
    validationIssues
  };
  const scheduledWeekdays = Array.isArray(defaults.scheduleWeekdays)
    ? defaults.scheduleWeekdays.map((day) => Number(day)).filter((day) => day >= 1 && day <= 7)
    : [];
  if (scheduledWeekdays.length && date) {
    const weekday = upstreamWeekday(date);
    result.scheduled = scheduledWeekdays.includes(weekday);
    if (!result.scheduled) result.scheduleIssue = 'Outside configured work schedule';
  }
  return safePayloadValue(result);
}

function datePlusDays(value, days) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + Number(days || 0), 12));
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

function historyTitleDetails(value) {
  let title = text(value, '', 600);
  if (!title) return { name: '', weekStart: '' };
  title = title.replace(/^\s*(?:fw|fwd|re):\s*/i, '');
  title = title.replace(/^.*?\[GMT\]\[TIMESHEET\]\[SUBMISSION\]\s*/i, '');
  const week = title.match(/\bWeek\s+(\d{4}-\d{2}-\d{2})\b/i);
  const name = title
    .split(/\s*\|\s*Week\b/i)[0]
    .split(/\s*\|\s*/)[0]
    .replace(/^\s*[:|-]\s*/, '')
    .trim();
  return { name: text(name, '', 240), weekStart: week ? week[1] : '' };
}

function directoryEntryFor(directory, name, upn) {
  const candidateUpn = text(upn, '', 320).toLowerCase();
  const candidateName = text(name, '', 240).trim().toLowerCase();
  const compactName = candidateName.replace(/[^a-z0-9]+/g, '');
  if (candidateUpn) {
    const exact = directory.find((entry) => entry.upn && candidateUpn === entry.upn);
    // An explicit address that is not on the roster must not be rescued by a
    // similar display name (for example Michelle Reid vs Michelle).
    if (exact || directory.some((entry) => entry.upn)) return exact || null;
  }
  return directory.find((entry) => {
    if (!candidateName || !entry.name) return false;
    const directoryName = entry.name.trim().toLowerCase();
    const compactDirectoryName = directoryName.replace(/[^a-z0-9]+/g, '');
    return candidateName === directoryName || compactName === compactDirectoryName;
  }) || null;
}

// Read the list with the portal's own service identity. Never forward a
// browser's Flow token or trust a continuation URL outside this exact list.
async function readSharePointHistory(env, identity, options = {}) {
  const site = text(env.SHAREPOINT_SITE_ID, '', 500);
  const list = text(env.SHAREPOINT_TIMESHEET_LIST_ID, '', 120);
  if (!site || !/^[a-z0-9-]+$/i.test(list)) throw new Error('SharePoint history is not configured');
  const itemId = options.itemId || '';
  if (itemId && !/^[1-9]\d{0,19}$/.test(itemId)) throw Object.assign(new Error('Invalid SharePoint item'), {status:400});
  const expectedPath = `/v1.0/sites/${encodeURIComponent(site)}/lists/${encodeURIComponent(list)}/items${itemId ? `/${itemId}` : ''}`;
  let historyStage = 'authentication';
  try {
    const token = await (options.tokenPromise || sharePointGraphToken(env));
    let url = options.continuationUrl || `https://graph.microsoft.com${expectedPath}?$expand=fields${itemId ? '' : `&$top=${options.singlePage ? 10 : 100}`}`;
    const visited = new Set();
    const records = [];
    const mayViewAll = identity?.isSubmissionAdmin === true || identity?.isTimesheetViewer === true;
    for (let page = 0; url; page += 1) {
      historyStage = 'continuation';
      if (page >= (options.maxPages || 100) || visited.has(url)) throw new Error('SharePoint history pagination is incomplete');
      let parsed;
      try { parsed = new URL(url); } catch (_) { throw new Error('Invalid SharePoint history continuation'); }
      if (parsed.protocol !== 'https:' || parsed.host !== 'graph.microsoft.com' || parsed.username || parsed.password || parsed.hash || decodeURIComponent(parsed.pathname) !== decodeURIComponent(expectedPath)) {
        throw new Error('Invalid SharePoint history continuation');
      }
      visited.add(url);
      historyStage = 'request';
      const response = await fetch(url, { redirect: 'manual', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
      if (itemId && response.status === 404) return {records:[],pages:visited.size};
      if (!response.ok) throw Object.assign(new Error(`SharePoint history is unavailable (HTTP ${response.status})`), { status: 503, publicMessage: `SharePoint history is unavailable (HTTP ${response.status})` });
      historyStage = 'response';
      const body = await response.json();
      const items = itemId ? (body && typeof body === 'object' && !Array.isArray(body) && String(body.id) === itemId ? [body] : null) : body?.value;
      if (!Array.isArray(items) || (itemId && items.length !== 1)) throw new Error('Invalid SharePoint history response');
      if (options.singlePage && items.length > 10) throw new Error('Invalid SharePoint history page size');
      historyStage = 'mapping';
      for (const item of items) {
        const fields = item?.fields;
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
        let owner = text(fields.Employee_x0020_Email || fields.EmployeeEmail || fields.employee_email, '', 320).toLowerCase();
        if (!mayViewAll) {
          const name = text(fields.EmployeeName || fields.employee_name, '', 240).toLowerCase();
          if (!owner && name) {
            // Older records can lack an email. Resolve only an exact name
            // with one known mailbox; ambiguous names fail closed.
            const matches = [...staffDirectory(env), ...historicalEmployeeAliases(env)]
              .filter((entry) => entry.name.toLowerCase() === name && entry.upn)
              .map((entry) => entry.upn);
            const unique = [...new Set(matches)];
            if (unique.length === 1) owner = unique[0];
          }
          if (!owner || owner !== text(identity?.upn, '', 320).toLowerCase()) continue;
          const source = upstreamPayloadAndRows(fields);
          const embedded = source.payload && typeof source.payload === 'object' && !Array.isArray(source.payload) ? source.payload : {};
          const ownerValues = [embedded.employeeEmail, embedded.employee_email, ...(source.rows || []).flatMap((row) => [row?.employeeEmail, row?.employee_email])].filter(Boolean);
          if (ownerValues.some((value) => text(value, '', 320).toLowerCase() !== owner)) continue;
          const nameValues = [embedded.employeeName, embedded.employee_name, ...(source.rows || []).flatMap((row) => [row?.employeeName, row?.employee_name])].filter(Boolean);
          if (name && nameValues.some((value) => text(value, '', 240).toLowerCase() !== name)) continue;
        }
        const sharePointId = String(item.id || fields.Id || fields.ID || '');
        const mapped = normaliseUpstreamRecord({...fields, ...(sharePointId && !fields.Id && !fields.ID ? {Id:sharePointId} : {})}, identity, env);
        if (!mapped || mapped.synthetic || !canReadHistoryRecord(identity, mapped)) continue;
        // The Graph list item ID, not a customer-supplied submission ID, is
        // unique across employees in this list and remains stable on edits.
        if (/^[1-9]\d{0,19}$/.test(String(item.id || ''))) mapped.task_source_id = `sharepoint-item-${item.id}`;
        if (!mayViewAll && mapped.payload) mapped.payload = { rows: mapped.payload.rows || [] };
        records.push(mapped);
      }
      const next = body['@odata.nextLink'];
      if (next !== undefined && next !== null && typeof next !== 'string') throw new Error('Invalid SharePoint history continuation');
      if (itemId && next) throw new Error('Invalid SharePoint history continuation');
      if (options.singlePage) {
        if (next) {
          if (next.length > 6000) throw new Error('Invalid SharePoint history continuation');
          let parsedNext;
          try { parsedNext=new URL(next); } catch (_) { throw new Error('Invalid SharePoint history continuation'); }
          if (parsedNext.protocol !== 'https:' || parsedNext.host !== 'graph.microsoft.com' || parsedNext.username || parsedNext.password || parsedNext.hash || decodeURIComponent(parsedNext.pathname) !== decodeURIComponent(expectedPath)) throw new Error('Invalid SharePoint history continuation');
        }
        return {records,pages:visited.size,nextUrl:next || ''};
      }
      url = next || '';
    }
    return { records, pages: visited.size };
  } catch (error) {
    if (error && typeof error === 'object') error.historyStage = historyStage;
    throw error;
  }
}

function normaliseUpstreamRecord(row, identity, env) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  // SharePoint Get items sometimes wraps the actual columns in `fields` (and
  // a few older flow versions used `item`/`properties`). Flatten those
  // envelopes before looking for the canonical column names. Keep top-level
  // values authoritative when both shapes are present.
  const layers = [row, ...['fields', 'Fields', 'item', 'Item', 'properties', 'Properties']
    .map((key) => row[key])
    .filter((value) => value && typeof value === 'object' && !Array.isArray(value))];
  const typeKeys = new Set(['kind','category','record_type','recordtype','gmt_type']);
  const declaredTypes = layers.flatMap(source => Object.entries(source)
    .filter(([key]) => typeKeys.has(key.toLowerCase()))
    .map(([,value]) => upstreamScalar(value))
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.trim().toLowerCase()));
  if (declaredTypes.some(value => /^tasks?$/.test(value)) && declaredTypes.some(value => !/^tasks?$/.test(value))) return null;
  const nested = layers.slice(1).reduce((merged, value) => Object.assign(merged, value), {});
  row = Object.keys(nested).length ? { ...nested, ...row } : row;
  const declaredKind = upstreamValue(row, ['kind', 'category', 'record_type', 'recordType', 'action', 'gmt_type']);
  const taskId = upstreamValue(row, ['taskId', 'task_id', 'Task ID', 'Task_x0020_ID']);
  const declaredType = upstreamValue(row, ['kind', 'category', 'record_type', 'recordType', 'gmt_type']);
  // A provider row carrying an explicit task privacy marker must not evade
  // task policy by declaring itself as a different record category.
  const taskVisibilityKeys = new Set(['taskvisibility', 'task_visibility', 'gmt_task_visibility', 'task visibility', 'task_x0020_visibility']);
  const embeddedPolicies = layers.flatMap(source => Object.entries(source)
    .filter(([key]) => ['payload','payload_json','payloadjson','gmt_payload'].includes(key.toLowerCase()))
    .map(([,value]) => parseUpstreamJson(value))
    .filter(value => value && typeof value === 'object' && !Array.isArray(value)));
  const hasTaskVisibility = [...layers, ...embeddedPolicies].some(source => Object.keys(source).some(key => taskVisibilityKeys.has(key.toLowerCase())));
  const hasGenericVisibility = [...layers, ...embeddedPolicies].some(source => Object.keys(source).some(key => key.toLowerCase() === 'visibility'));
  if ((hasTaskVisibility || (taskId && hasGenericVisibility)) && declaredType && !/^tasks?$/i.test(String(declaredType).trim())) return null;
  // An action such as create_request is not a record type. A stable task ID
  // identifies the task when no explicit type was supplied by the source.
  const isTask = /^tasks?$/i.test(String(declaredType || declaredKind || '').trim()) || (!declaredType && !!taskId);
  const title = upstreamValue(row, isTask ? ['title', 'Title', 'subject', 'Subject', 'Task Title', 'Task_x0020_Title'] : ['title', 'Title', 'subject', 'Subject']);
  const titleDetails = historyTitleDetails(title);
  const directory = staffDirectory(env);
  const explicitName = upstreamValue(row, ['employee_name', 'employeeName', 'EmployeeName', 'Employee Name', 'employee', 'Employee', 'gmt_employee'])
    || (isTask ? upstreamValue(row, ['Requested By', 'Requested_x0020_By']) : '');
  const explicitEmail = upstreamValue(row, ['employee_upn', 'employeeUpn', 'employeeEmail', 'employee_email', 'EmployeeEmail', 'Employee Email', 'Employee_x0020_Email', 'email', 'Email', 'gmt_employee_upn'])
    || (isTask ? upstreamValue(row, ['Requested By UPN', 'Requested_x0020_By_x0020_UPN']) : '');
  const initialName = text(explicitName || titleDetails.name, '', 240);
  const initialEmail = text(explicitEmail, '', 320).toLowerCase();
  const directoryEntry = directoryEntryFor(directory, initialName, initialEmail)
    || directoryEntryFor(historicalEmployeeAliases(env), initialName, initialEmail);
  const viewerHasImplicitIdentity = identity.isAdmin || identity.isTimesheetViewer || identity.isSubmissionAdmin;
  const employeeName = text(directoryEntry?.name || initialName || (viewerHasImplicitIdentity ? '' : identity.name || identity.upn), '', 240);
  const employeeUpn = text(directoryEntry?.upn || initialEmail || (viewerHasImplicitIdentity ? '' : identity.upn), '', 320).toLowerCase();
  if (!employeeName && !employeeUpn) return null;
  const titleKind = /\[(?:CLOCK|DAY)\]/i.test(String(title || '')) ? 'clock' : '';
  const rawKind = text((isTask ? 'tasks' : declaredKind) || titleKind || 'timesheets', 'timesheets', 120).toLowerCase().replace(/[\s_]+/g, '-');
  const kind = rawKind === 'submission' || rawKind === 'weekly-submission' || rawKind === 'timesheet' ? 'timesheets' : canonicalKind(rawKind);
  const sourceData = kind === 'timesheets' || kind === 'clock' ? upstreamPayloadAndRows(row) : { payload: null, rows: [] };
  const firstDailyRow = sourceData.rows[0] || null;
  const embeddedSourceRecordId = text(
    upstreamObjectValue(sourceData.payload, ['submissionId', 'submission_id', 'sourceRecordId', 'source_record_id', 'recordId', 'record_id'])
      || upstreamObjectValue(firstDailyRow, ['submissionId', 'submission_id', 'sourceRecordId', 'source_record_id', 'recordId', 'record_id']),
    '',
    MAX_RECORD_ID
  );
  const firstDailyDate = text(upstreamObjectValue(firstDailyRow, ['date', 'record_date', 'recordDate', 'Date', 'workDate', 'day']), '', 80);
  let startDate = text(upstreamValue(row, ['start_date', 'startDate', 'weekStart', 'WeekStart', 'Week Start', 'Week_x0020_Start', 'gmt_week_start']) || titleDetails.weekStart || firstDailyDate, '', 80);
  let endDate = text(upstreamValue(row, ['end_date', 'endDate', 'weekEnd', 'WeekEnd', 'Week End', 'Week_x0020_End', 'gmt_week_end']) || (kind === 'clock' ? startDate : datePlusDays(startDate, 6)), '', 80);
  let recordDate = text(upstreamValue(row, ['record_date', 'recordDate', 'date', 'Date', 'gmt_record_date']) || firstDailyDate || startDate, '', 80);
  const declaredStartDate = startDate;
  const declaredEndDate = endDate;
  const declaredRecordDate = recordDate;
  const embeddedSubmittedAt = upstreamObjectValue(sourceData.payload, ['submittedAt', 'submitted_at', 'Submitted At', 'Submitted_x0020_At', 'gmt_submitted_at'])
    || upstreamObjectValue(firstDailyRow, ['submittedAt', 'submitted_at', 'Submitted At', 'Submitted_x0020_At', 'gmt_submitted_at']);
  const submittedAt = text(upstreamValue(row, ['submitted_at', 'submittedAt', 'Submitted At', 'Submitted_x0020_At', 'gmt_submitted_at']) || embeddedSubmittedAt || upstreamValue(row, ['Created', 'created', 'Modified', 'modified']), '', 100);
  const updatedAt = text(upstreamValue(row, ['updated_at', 'updatedAt', 'Modified', 'modified']) || submittedAt, '', 100);
  const action = text(upstreamValue(row, ['action', 'Action', 'category', 'record_type', 'gmt_action']) || (kind === 'timesheets' ? 'submission' : kind === 'clock' ? 'clock' : 'Timesheet'), 'Timesheet', 100);
  const status = text(upstreamValue(row, ['status', 'Status', 'Status Value', 'gmt_status']) || 'Submitted', 'Submitted', 100);
  // A few of the legacy history rows do not carry the SharePoint item ID or
  // the stable GMT record ID. Keep those rows addressable in the portal by
  // deriving a deterministic fallback from the employee, period and source
  // title. This is a portal identifier only; it does not overwrite the source
  // email/list ID when one is present.
  const stableSourceRecordValue = upstreamValue(row, ['source_record_id', 'sourceRecordId', 'gmt_record_id', 'Source Record ID', 'Source_x0020_Record_x0020_ID'])
    || (kind === 'tasks' ? upstreamValue(row, ['taskId', 'task_id', 'Task ID', 'Task_x0020_ID']) : '')
    || embeddedSourceRecordId;
  const sourceRecordValue = stableSourceRecordValue
    || (row.Id || row.ID || row.GUID ? `sharepoint-timesheet-${row.Id || row.ID || row.GUID}` : '');
  const fallbackRecordSeed = [kind, employeeUpn || employeeName, recordDate || startDate || title, endDate, title, updatedAt].filter(Boolean).join('|');
  const fallbackRecordId = fallbackRecordSeed
    ? `history-${fallbackRecordSeed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_RECORD_ID - 8)}`
    : '';
  const sourceRecordId = text(sourceRecordValue || fallbackRecordId, '', MAX_RECORD_ID);
  const alignedSource = preserveOriginalDailyDates(sourceData.rows);
  if (alignedSource.issue) {
    const alignedFirstDate = upstreamDateKey(alignedSource.rows[0]?.date);
    if (alignedFirstDate) recordDate = alignedFirstDate;
  }
  const rows = alignedSource.rows.map((item) => normaliseUpstreamDailyRow(item, {
    date: recordDate || startDate,
    allowRecordDate: kind === 'clock',
    status: kind === 'clock' ? 'Recorded' : status,
    action,
    submittedAt,
    sourceRecordId,
    scheduleWeekdays: directoryEntry?.workdays || []
  })).filter(Boolean);
  const dailyWindow = kind === 'timesheets' ? upstreamDailyWindow(startDate, endDate, rows) : null;
  const periodIssue = dailyWindow
    ? `Source week ${declaredStartDate || 'not dated'} to ${declaredEndDate || 'not dated'} differs from daily rows ${dailyWindow.first} to ${dailyWindow.last}; reporting uses the daily dates.`
    : '';
  const dailyDetailIssue = kind === 'timesheets' && !rows.length
    ? 'Daily rows were not returned by the Microsoft 365 history source; times, breaks and totals are unavailable.'
    : '';
  if (dailyWindow) {
    startDate = dailyWindow.start;
    endDate = dailyWindow.end;
    recordDate = dailyWindow.first;
  }
  const payloadObject = sourceData.payload && typeof sourceData.payload === 'object' && !Array.isArray(sourceData.payload)
    ? { ...sourceData.payload }
    : {};
  if (rows.length) payloadObject.rows = rows;
  const payload = Object.keys(payloadObject).length ? safePayloadValue(payloadObject) : null;
  const rawIssue = upstreamValue(row, ['issue', 'Issue', 'gmt_issue']);
  const parsedIssue = parseUpstreamJson(rawIssue);
  const issueValue = parsedIssue
    ? (typeof parsedIssue === 'object' && !Array.isArray(parsedIssue) ? upstreamObjectValue(parsedIssue, ['issue', 'Issue', 'message']) : '')
    : rawIssue;
  const issue = [text(issueValue, '', 1000), alignedSource.issue, periodIssue, dailyDetailIssue].filter(Boolean).join(' · ');
  const mapped = {
    kind,
    employee_name: employeeName,
    employee_upn: employeeUpn,
    start_date: startDate,
    end_date: endDate,
    record_date: recordDate,
    action,
    status,
    submitted_at: submittedAt,
    updated_at: updatedAt,
    issue,
    source_record_id: sourceRecordId,
    title,
    can_edit: false,
    source: 'microsoft-365',
    synthetic: false
  };
  if (payload) {
    mapped.payload = payload;
    mapped.daily_rows_count = rows.length;
    mapped.daily_dates = rows.map((item) => item.date).filter(Boolean).filter((value, index, values) => values.indexOf(value) === index);
  }
  // Provider copies cannot currently prove the immutable Entra creator OID.
  // Apply the privacy marker after the general payload projection, and hold
  // unidentified tasks closed: they cannot be checked against local IDs.
  if (kind === 'tasks') {
    const candidate = upstreamObjectValue(row, ['payload', 'payload_json', 'payloadJson', 'gmt_payload']);
    const parsed = candidate ? parseUpstreamJson(candidate) : null;
    const visibilityKeys = new Set(['taskvisibility', 'task_visibility', 'gmt_task_visibility', 'visibility', 'task visibility', 'task_x0020_visibility']);
    const payloadKeys = new Set(['payload','payload_json','payloadjson','gmt_payload']);
    const payloads = layers.flatMap(source => Object.entries(source).filter(([key]) => payloadKeys.has(key.toLowerCase())).map(([,value]) => parseUpstreamJson(value)));
    const badPayload = payloads.some(value => !value || typeof value !== 'object' || Array.isArray(value));
    const markers = [...layers, ...payloads].flatMap(source => source && typeof source === 'object' && !Array.isArray(source)
      ? Object.entries(source).filter(([key]) => visibilityKeys.has(key.toLowerCase())).map(([, value]) => upstreamScalar(value))
      : []);
    const idKeys = new Set(['source_record_id','sourcerecordid','record_id','recordid','gmt_record_id','source record id','source_x0020_record_x0020_id','taskid','task_id','task id','task_x0020_id']);
    const ids = [...layers, ...payloads].filter(source => source && typeof source === 'object' && !Array.isArray(source)).flatMap(source => Object.entries(source).filter(([key]) => idKeys.has(key.toLowerCase()))
      .map(([, value]) => upstreamScalar(value))).filter(value => value !== null && value !== undefined && value !== '');
    const validIds = ids.every(value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= MAX_RECORD_ID);
    const ambiguousIds = !validIds || new Set(ids.map(value => typeof value === 'string' ? value.trim() : '')).size > 1;
    let policy = null;
    if (!stableSourceRecordValue || ambiguousIds || badPayload) policy = {taskVisibility:null};
    else if (markers.length) {
      // Conflicting labels or invalid values cannot downgrade a task to the
      // legacy policy or let a broader marker override a private one.
      const visibility = markers.every(value => value === markers[0]) ? markers[0] : null;
      policy = {taskVisibility:visibility, assigneeUpn: upstreamObjectValue(parsed,['assigneeUpn','assignee_upn']) || ''};
    } else if (candidate && (!parsed || Array.isArray(parsed))) policy = {taskVisibility:null};
    if (policy) mapped.payload = {...(mapped.payload || {}), ...policy};
  }
  if (periodIssue) {
    mapped.period_issue = periodIssue;
    mapped.declared_start_date = declaredStartDate;
    mapped.declared_end_date = declaredEndDate;
    mapped.declared_record_date = declaredRecordDate;
  }
  if (dailyDetailIssue) mapped.daily_detail_issue = dailyDetailIssue;
  if (alignedSource.issue) mapped.date_correction_issue = alignedSource.issue;
  const sourceMessageKey = text(upstreamValue(row, ['source_message_key', 'sourceMessageKey', 'sourceMessageId', 'source_message_id']), '', 500);
  const sourceVariantStatus = text(upstreamValue(row, ['source_variant_status', 'sourceVariantStatus', 'reconciliationStatus']), '', 80);
  const reconciliationKey = text(upstreamValue(row, ['reconciliation_key', 'reconciliationKey']), '', 500);
  const sourceAttachmentIds = upstreamObjectValue(row, ['source_attachment_ids', 'sourceAttachmentIds']);
  const reconciledAt = text(upstreamValue(row, ['reconciled_at', 'reconciledAt']), '', 100);
  if (sourceMessageKey || sourceVariantStatus || reconciliationKey || sourceAttachmentIds || reconciledAt) {
    const parsedAttachmentIds = parseUpstreamJson(sourceAttachmentIds);
    mapped.reconciliation = {
      key: reconciliationKey,
      source_message_key: sourceMessageKey,
      source_attachment_ids: Array.isArray(parsedAttachmentIds) ? parsedAttachmentIds.slice(0, 200).map((value) => text(value, '', 160)).filter(Boolean) : [],
      variant_status: sourceVariantStatus,
      reconciled_at: reconciledAt
    };
  }
  if (directoryEntry?.workdays?.length) {
    mapped.schedule_weekdays = directoryEntry.workdays;
    mapped.schedule_label = directoryEntry.workdays.map((day) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day % 7]).join(', ');
  }
  // The protected history list also contains old validation/backfill rows. Once
  // the employee roster is configured, an unmatched identity cannot be a
  // current employee submission, so keep it out of the default Accounts view
  // and completion totals. This also excludes the retiring acc.gmtelect test
  // account without hard-coding it into the UI.
  mapped.synthetic = syntheticRecord(mapped, row)
    || /^TEST(?:[\s_-]|$)/i.test(employeeName)
    || /\b(?:flow\s+test|flow\s+validation|historical\s+backfill|archive\s+(?:backfill|real)|test\s+(?:route|external))\b/i.test(title)
    // Historical employee aliases can have real daily rows even when the
    // current roster has no matching mailbox. Keep those rows available for
    // Accounts to reconcile; exclude unmatched header-only backfills.
    || (directory.length > 0 && !directoryEntry && !rows.length);
  return mapped;
}

function dateKeyInTimeZone(date = new Date(), timeZone = 'Europe/London') {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const year = String(parts.find((part) => part.type === 'year')?.value || '');
  const month = String(parts.find((part) => part.type === 'month')?.value || '');
  const day = String(parts.find((part) => part.type === 'day')?.value || '');
  return year && month && day ? `${year}-${month}-${day}` : '';
}

function completionWeeks(monthKey, timeZone = 'Europe/London', nowDate = new Date()) {
  const match = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return [];
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!year || month < 1 || month > 12) return [];
  const monthStart = new Date(Date.UTC(year, month - 1, 1, 12));
  const monthEnd = new Date(Date.UTC(year, month, 0, 12));
  const [todayYear, todayMonth, todayDay] = dateKeyInTimeZone(nowDate, timeZone).split('-').map(Number);
  const currentKey = todayYear && todayMonth ? `${todayYear}-${String(todayMonth).padStart(2, '0')}` : '';
  const cutoff = currentKey === monthKey
    ? new Date(Date.UTC(todayYear, todayMonth - 1, todayDay, 12))
    : monthEnd;
  if (currentKey && monthKey > currentKey) return [];
  const mondayOffset = (monthStart.getUTCDay() + 6) % 7;
  const firstMonday = new Date(monthStart.getTime() - mondayOffset * 86400000);
  const result = [];
  for (let cursor = firstMonday; cursor <= monthEnd; cursor = new Date(cursor.getTime() + 7 * 86400000)) {
    const weekEnd = new Date(cursor.getTime() + 6 * 86400000);
    if (weekEnd < monthStart || weekEnd > cutoff) continue;
    result.push({
      start: cursor.toISOString().slice(0, 10),
      end: weekEnd.toISOString().slice(0, 10)
    });
  }
  return result;
}

function timesheetRecord(row) {
  const rawKind = text(row?.kind || row?.action, '', 120).toLowerCase().replace(/[_\s]+/g, '-');
  const kind = canonicalKind(row?.kind || row?.action || '');
  return (kind === 'timesheets' || rawKind === 'submission' || rawKind === 'weekly-submission') && !syntheticRecord(row);
}

function recordWeekStart(row) {
  const candidate = text(row?.start_date || row?.record_date || row?.end_date, '', 80).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return '';
  const date = new Date(`${candidate}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  const offset = (date.getUTCDay() + 6) % 7;
  return new Date(date.getTime() - offset * 86400000).toISOString().slice(0, 10);
}

function recordStatusIssue(row) {
  const status = text(row?.status, 'Submitted', 120).toLowerCase();
  const issue = text(row?.issue, '', 1000);
  if (issue) return issue;
  if (/^(draft|pending|delivery failed|failed|rejected|cancelled|test - not sent|needs review)/i.test(status)) return `Status is ${text(row?.status, 'not submitted', 120)}.`;
  return '';
}

function historyRecordKey(record) {
  if (!record || typeof record !== 'object') return '';
  const source = text(record.source_record_id || record.sourceRecordId, '', MAX_RECORD_ID).toLowerCase();
  const kind = canonicalKind(record.kind || record.action || 'timesheets');
  const employee = text(record.employee_upn || record.employee_email || record.employee_name, '', 320).toLowerCase();
  const week = recordWeekStart(record) || text(record.start_date || record.record_date || record.end_date, '', 80).slice(0, 10);
  const status = text(record.status, 'Submitted', 120).toLowerCase();
  // A single weekly timesheet can produce several SharePoint rows when the
  // message is forwarded or re-submitted. Group those rows by employee/week
  // so an older sparse row cannot hide a richer daily payload from the portal.
  if (kind === 'timesheets' && employee && week) return `timesheet|${employee}|${week}|${status}`;
  if (source) return `source:${source}`;
  return `${kind}|${employee}|${week}|${status}`;
}

function historyRecordFingerprint(record) {
  if (!record || typeof record !== 'object') return '';
  const payload = record.payload && typeof record.payload === 'object' ? record.payload : {};
  const rows = Array.isArray(payload.rows)
    ? payload.rows.map((row) => ({
      date: row?.date || row?.record_date || row?.recordDate || '',
      start: row?.start || row?.startTime || row?.clockIn || '',
      finish: row?.finish || row?.finishTime || row?.clockOut || '',
      break: row?.lunchMinutes ?? row?.breakMinutes ?? row?.break ?? '',
      absence: row?.absenceStatus || row?.absenceReason || row?.absence || '',
      worked: row?.workedMinutes ?? row?.workedHours ?? row?.hours ?? '',
      basic: row?.basicHours ?? '',
      ot15: row?.ot15Hours ?? '',
      ot20: row?.ot20Hours ?? '',
      note: row?.note || row?.notes || ''
    }))
    : [];
  const kind = canonicalKind(record.kind || record.action || 'timesheets');
  const employee = text(record.employee_upn || record.employee_email || record.employee_name, '', 320).toLowerCase();
  const week = recordWeekStart(record) || text(record.start_date || record.record_date || record.end_date, '', 80).slice(0, 10);
  // Exclude the outer SharePoint row ID: forwarded copies of the same message
  // often have different list IDs, while materially different submissions keep
  // a different payload or header and therefore remain visible as versions.
  return [kind, employee, week, text(record.status, 'Submitted', 120).toLowerCase(), text(record.record_date, '', 80), text(record.title, '', 600), JSON.stringify(rows.length ? rows : payload)].join('|');
}

function historyRecordRichness(record) {
  if (!record || typeof record !== 'object') return 0;
  const rows = record.payload && typeof record.payload === 'object' && Array.isArray(record.payload.rows) ? record.payload.rows : [];
  const daily = Math.max(0, Number(record.daily_rows_count || rows.length || 0) || 0);
  const invalidRows = rows.filter((row) => Array.isArray(row?.validationIssues) && row.validationIssues.some((issue) => /same time|earlier than clock|clock in missing|clock out missing/i.test(String(issue)))).length;
  const validRows = Math.max(0, daily - invalidRows);
  const correctedRows = rows.filter((row) => row?.sourceDate || row?.source_date).length;
  const payload = record.payload && typeof record.payload === 'object' ? 1 : 0;
  const variant = text(record.source_variant_status || record.reconciliation?.variant_status, '', 80).toLowerCase();
  const authoritative = variant === 'authoritative' ? 1 : 0;
  const metadata = ['employee_upn', 'start_date', 'end_date', 'record_date', 'submitted_at', 'updated_at', 'status']
    .reduce((score, key) => score + (text(record[key], '', 320) ? 1 : 0), 0);
  // Valid, complete day coverage is the canonical view.  Timestamp recency
  // only breaks ties after row quality, so a later sparse retry cannot hide a
  // richer weekly submission; date-corrected rows remain auditable but lose a
  // tie to rows whose source dates already match the declared week.
  return (authoritative ? 500000 : 0)
    + (validRows === daily && daily > 0 ? 1000000 : 0)
    + validRows * 10000
    + daily * 100
    + payload * 10
    + metadata
    - correctedRows;
}

function completionSummary(records, env, timeZone = 'Europe/London', nowDate = new Date()) {
  const month = monthKeyInTimeZone(nowDate, timeZone);
  const weeks = completionWeeks(month, timeZone, nowDate);
  const directory = staffDirectory(env);
  const excludedRosterUpns = csvSet(env.TIMESHEET_ROSTER_EXCLUDED_UPNS);
  const isExcludedFromExpectedRoster = (record) => {
    const upn = text(record.employee_upn || record.employeeEmail || record.employee_email, '', 320).toLowerCase();
    if (upn && excludedRosterUpns.has(upn)) return true;
    const name = text(record.employee_name || record.employeeName, '', 240);
    const directoryEntry = directoryEntryFor(directory, name, upn);
    return Boolean(directoryEntry?.upn && excludedRosterUpns.has(directoryEntry.upn));
  };
  const identities = new Map();
  directory.filter((entry) => !excludedRosterUpns.has(entry.upn)).forEach((entry) => {
    identities.set(entry.upn || entry.name.toLowerCase(), { ...entry, configured: true });
  });
  records.filter(timesheetRecord).forEach((record) => {
    if (isExcludedFromExpectedRoster(record)) return;
    const upn = text(record.employee_upn || record.employeeEmail || record.employee_email, '', 320).toLowerCase();
    const name = text(record.employee_name || record.employeeName, '', 240);
    const key = upn || name.toLowerCase();
    // With a configured roster, completion is an employee coverage report;
    // unmatched validation/archive identities must not create extra employees.
    if (directory.length && !directoryEntryFor(directory, name, upn)) return;
    if (!key || identities.has(key)) return;
    identities.set(key, { name, upn, configured: false });
  });
  const employees = [...identities.values()].map((employee) => {
    const employeeRecords = records.filter((record) => {
      if (!timesheetRecord(record)) return false;
      const week = recordWeekStart(record);
      if (!week || !weeks.some((entry) => entry.start === week)) return false;
      const upn = text(record.employee_upn || record.employeeEmail || record.employee_email, '', 320).toLowerCase();
      const name = text(record.employee_name || record.employeeName, '', 240).toLowerCase();
      return employee.upn ? upn === employee.upn : name === employee.name.toLowerCase();
    });
    const byWeek = new Map();
    employeeRecords.forEach((record) => {
      const week = recordWeekStart(record);
      if (week && (!byWeek.has(week) || historyRecordRichness(record) > historyRecordRichness(byWeek.get(week)))) byWeek.set(week, record);
    });
    const completedWeeks = weeks.filter((week) => byWeek.has(week.start)).map((week) => week.start);
    const missingWeeks = weeks.filter((week) => !byWeek.has(week.start)).map((week) => `${week.start} to ${week.end}`);
    const missing = missingWeeks.map((week) => `Timesheet week ${week}`);
    employeeRecords.forEach((record) => {
      const issue = recordStatusIssue(record);
      if (issue && !missing.includes(issue)) missing.push(issue);
    });
    const scheduleWeekdays = Array.isArray(employee.workdays) ? employee.workdays : [];
    const reviewFlags = employeeRecords.reduce((count, record) => {
      const payload = record.payload && typeof record.payload === 'object' ? record.payload : {};
      const rows = Array.isArray(payload.rows) ? payload.rows : [];
      // The roster schedule is authoritative. A row on a non-working day is
      // retained in the source payload for audit, but it must not make an
      // otherwise complete employee look incomplete (Michelle works Tuesday
      // and Wednesday only).
      return count + rows.filter((row) => row && row.scheduled !== false && row.scheduleIssue).length;
    }, 0);
    const status = !employeeRecords.length ? 'missing' : (missing.length || reviewFlags ? 'incomplete' : 'completed');
    const fingerprints = new Set(employeeRecords.map(historyRecordFingerprint).filter(Boolean));
    return {
      employee_name: employee.name || employee.upn || 'Unnamed employee',
      employee_upn: employee.upn,
      configured: employee.configured,
      status,
      completed_weeks: completedWeeks,
      missing_weeks: missingWeeks,
      missing,
      submitted_records: fingerprints.size || employeeRecords.length,
      source_variants: employeeRecords.length,
      review_flags: reviewFlags,
      schedule_weekdays: scheduleWeekdays,
      schedule_label: scheduleWeekdays.map((day) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day % 7]).join(', ')
    };
  }).sort((left, right) => left.employee_name.localeCompare(right.employee_name));
  return {
    pay_month: month,
    due_weeks: weeks,
    directory_configured: directory.length > 0,
    employees,
    counts: {
      completed: employees.filter((employee) => employee.status === 'completed').length,
      incomplete: employees.filter((employee) => employee.status === 'incomplete').length,
      missing: employees.filter((employee) => employee.status === 'missing').length
    }
  };
}

async function verifiedUpstreamToken(request, env, identity) {
  const flowAudience = audienceValue('https://service.flow.microsoft.com/');
  const supplied = bearerToken(request, 'X-GMT-Upstream-Authorization');
  const primary = identity.aud === flowAudience ? bearerToken(request) : '';
  const token = supplied || primary;
  if (!token) return { token: '', status: 'flow-permission-not-configured' };
  try {
    const upstreamIdentity = await authenticateToken(token, env);
    if (upstreamIdentity.aud !== flowAudience) throw new Error('Flow token audience is not permitted');
    if (upstreamIdentity.tid !== identity.tid || upstreamIdentity.oid !== identity.oid || upstreamIdentity.upn !== identity.upn) throw new Error('Flow token identity does not match the signed-in account');
    return { token, status: 'ready' };
  } catch (_) {
    return { token: '', status: 'upstream-token-invalid' };
  }
}

async function fetchUpstreamHistory(upstreamUrl, token, kind, identity) {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}` };
  const requestInit = { headers, cf: { cacheTtl: 0, cacheEverything: false }, signal: AbortSignal.timeout(15000) };
  let response = await fetch(upstreamUrl, requestInit);
  // Power Automate's HTTP trigger rejects the probe GET with 400 in some
  // tenants (and 405 in others).  Both responses mean that the trigger is
  // reachable and expects its documented POST payload.
  if (response.status === 400 || response.status === 405) {
    response = await fetch(upstreamUrl, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: kind || 'all',
        scope: upstreamHistoryScope(identity),
        employeeEmail: identity.upn
      }),
      signal: AbortSignal.timeout(15000),
      cf: { cacheTtl: 0, cacheEverything: false }
    });
  }
  return response;
}

function upstreamHistoryScope(identity) {
  return identity && (identity.isAdmin || identity.isTimesheetViewer || identity.isSubmissionAdmin) ? 'all' : 'own';
}

function sameRecord(a, b) {
  return a.owner_oid === b.ownerOid && a.owner_upn === b.ownerUpn && a.employee_name === b.employeeName && a.kind === b.kind && a.action === b.action && a.status === b.status && (a.start_date || '') === b.startDate && (a.end_date || '') === b.endDate && (a.record_date || '') === b.recordDate && a.issue === b.issue && a.payload_json === b.payloadJson;
}

const TASK_PROGRESS_VALUES = new Set(['to_do', 'in_progress', 'completed']);

async function taskRevision(row) {
  const content = JSON.stringify([row.record_id, row.owner_oid, row.status, row.record_date, row.updated_at, row.payload_json]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function migrateLegacyTask(env, identity, input) {
  if (!identity?.isAdmin || identity.taskDirectoryVerified === false) throw Object.assign(new Error('Legacy task reconciliation is restricted to administrators'),{status:403});
  if (env.TASK_LEGACY_IMPORT_ENABLED !== 'true' || !taskSyncProvider(env, () => sharePointGraphToken(env))) throw Object.assign(new Error('Legacy task reconciliation is not configured'),{status:503});
  const id = typeof input?.recordId === 'string' ? input.recordId.trim() : '';
  const revision = typeof input?.expectedRevision === 'string' ? input.expectedRevision : '';
  const assignee = typeof input?.assigneeUpn === 'string' ? input.assigneeUpn.trim().toLowerCase() : null;
  const taskGroup = input?.taskGroup === undefined ? 'general' : input.taskGroup;
  if (!id || id.length > MAX_RECORD_ID || !/^[a-f0-9]{64}$/.test(revision) || assignee === null) throw Object.assign(new Error('Valid task details and revision are required'),{status:400});
  if (!['general','engineer','admin'].includes(taskGroup)) throw Object.assign(new Error('Choose a valid task group'),{status:400});
  const row = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(id).first();
  if (!row || row.kind !== 'tasks' || row.status === 'Deleted' || !row.owner_oid || !row.owner_upn) throw Object.assign(new Error('Task not found'),{status:404});
  const management = await env.DB.prepare('SELECT assignee_upn, progress, version FROM portal_task_management WHERE record_id = ?').bind(id).first();
  if (!management || !Number.isSafeInteger(input?.expectedManagementVersion) || input.expectedManagementVersion !== management.version) throw Object.assign(new Error('Task assignment changed. Refresh and try again.'),{status:409});
  if (String(management.assignee_upn || '').toLowerCase() !== assignee || !['to_do','in_progress','completed'].includes(management.progress)) throw Object.assign(new Error('Review the current task assignment before importing'),{status:409});
  let original;
  try { original = JSON.parse(row.payload_json); } catch (_) { throw Object.assign(new Error('Task needs manual reconciliation'),{status:409}); }
  if (!original || typeof original !== 'object' || Array.isArray(original) || Object.hasOwn(original,'taskVisibility') || typeof original.title !== 'string' || !original.title.trim() || original.title.trim().length > 500) throw Object.assign(new Error('Task needs manual reconciliation'),{status:409});
  if (await taskRevision(row) !== revision) throw Object.assign(new Error('Task changed. Refresh and try again.'),{status:409});
  try { validateTaskAudience({taskVisibility:'all_staff',assigneeUpn:assignee},identity.taskStaffUpns); } catch (_) { throw Object.assign(new Error('Choose a verified assignee'),{status:400}); }
  const person = (identity.taskDirectory || staffDirectory(env)).find(entry => entry.upn === assignee);
  const updated = {...original,taskVisibility:'all_staff',assigneeUpn:assignee,assignee:assignee ? (person?.name || assignee) : '',taskProgress:management.progress,taskGroup};
  const changedAt = now();
  const previous = JSON.stringify({employee_name:row.employee_name,owner_upn:row.owner_upn,kind:row.kind,action:row.action,status:row.status,start_date:row.start_date,end_date:row.end_date,record_date:row.record_date,submitted_at:row.submitted_at,updated_at:row.updated_at,issue:row.issue,payload:original});
  const mutation = env.DB.prepare('UPDATE records SET payload_json=?,updated_at=? WHERE record_id=? AND owner_oid=? AND owner_upn=? AND status=? AND payload_json IS ? AND record_date IS ? AND updated_at IS ? AND EXISTS (SELECT 1 FROM portal_task_management m WHERE m.record_id=records.record_id AND m.version=? AND m.assignee_upn=? AND m.progress=?)').bind(JSON.stringify(updated),changedAt,id,row.owner_oid,row.owner_upn,row.status,row.payload_json,row.record_date,row.updated_at,management.version,management.assignee_upn,management.progress);
  const audit = env.DB.prepare('INSERT INTO record_versions(record_id,owner_oid,payload_json,changed_at,changed_by_oid) SELECT ?,?,?,?,? WHERE changes()=1').bind(id,row.owner_oid,previous,changedAt,identity.oid);
  const results = await env.DB.batch([mutation,audit]);
  if (Number(results?.[0]?.meta?.changes || 0)<1 || Number(results?.[1]?.meta?.changes || 0)!==1) throw Object.assign(new Error('Task changed. Refresh and try again.'),{status:409});
  return {record_id:id,sync_status:'pending'};
}

function canManageTask(identity, row) {
  if (!identity || !row || canonicalKind(row.kind) !== 'tasks' || managedTaskReadDecision(identity, row) !== true) return false;
  const payload = payloadObject(row);
  const actorUpn = text(identity.taskUpn === undefined ? identity.upn : identity.taskUpn, '', 320).toLowerCase();
  return identity.isAdmin === true || identity.oid === row.owner_oid || Boolean(actorUpn && actorUpn === text(payload.assigneeUpn, '', 320).toLowerCase() && (identity.taskStaffUpns || []).includes(actorUpn));
}

function taskAssignedToIdentity(identity, row) {
  if (!identity?.oid || !identity?.upn || canonicalKind(row?.kind) !== 'tasks') return false;
  const assignee = text(payloadObject(row).assigneeUpn, '', 320).toLowerCase();
  return Boolean(assignee && (identity.taskUpn === undefined ? identity.upn : identity.taskUpn) === assignee && (identity.taskStaffUpns || []).includes(assignee));
}

function canUpdateTaskAssignment(identity, row) { return canManageTask(identity, row); }
function canUpdateTaskProgress(identity, row) {
  return canManageTask(identity, row);
}

async function authorizeManagedTaskForRelatedRecord(env, identity, recordId, write) {
  const row = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
  if (!row || row.kind !== 'tasks') throw Object.assign(new Error('Task not found'), { status: 404 });
  if (row.status === 'Deleted') throw Object.assign(new Error('Task has been deleted'), { status: 410 });
  if (managedTaskReadDecision(identity, row) !== true || (write && !canUpdateTaskAssignment(identity, row))) {
    throw Object.assign(new Error('Task access is not permitted'), { status: 403 });
  }
  return row;
}

// Resolve each reference for the current viewer. A task link never acts as a
// bearer token or substitutes for the source system's normal authorization.
function taskLocalSourceLabel(kind, row) {
  const payload = payloadObject(row);
  const prefix = kind === 'job-cards' ? 'Job card' : kind === 'estimates' ? 'Estimate' : 'Timesheet';
  const detail = kind === 'job-cards' ? (payload.jobReference || row.record_id) : kind === 'estimates' ? (payload.number || payload.estimateNumber || row.record_id) : (row.record_date || row.start_date || row.record_id);
  return `${prefix}: ${text(detail, '', 200)}`;
}

function taskArchiveJobLabel(row) {
  let confirmed = {};
  try { confirmed=JSON.parse(row.confirmed_json || '{}'); } catch (_) {}
  const number=text(confirmed.cardNumber, '', 180);
  return `Scanned job card: ${number || `${text(row.card_type, 'Job', 12)} · ${text(row.source_file, 'Scan', 160)} · page ${Number(row.source_page) || 0}`}`;
}

// Encrypt and authenticate Graph continuations before returning them to a
// browser. Bind them to the current user, list and page, and expire them.
async function taskHistoryCursorKey(env) {
  const secret=text(env.SHAREPOINT_GRAPH_CLIENT_SECRET,'',1000);
  if (!secret) throw Object.assign(new Error('SharePoint history is not configured'),{status:503});
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`gmt-task-history-cursor-v1\0${secret}`));
  return crypto.subtle.importKey('raw',digest,{name:'AES-GCM'},false,['encrypt','decrypt']);
}
function taskHistoryCursorContext(env,identity,page) {
  return new TextEncoder().encode(JSON.stringify(['gmt-task-history-v1',identity.oid,env.SHAREPOINT_SITE_ID,env.SHAREPOINT_TIMESHEET_LIST_ID,page]));
}
async function sealTaskHistoryCursor(env,identity,page,nextUrl) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=new TextEncoder().encode(JSON.stringify({url:nextUrl,expires:Date.now()+15*60*1000}));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:taskHistoryCursorContext(env,identity,page)},await taskHistoryCursorKey(env),data);
  return `${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(encrypted))}`;
}
async function openTaskHistoryCursor(env,identity,page,cursor) {
  try {
    const parts=cursor.split('.');
    if (parts.length!==2 || !parts.every(part=>/^[A-Za-z0-9_-]+$/.test(part))) throw new Error('Invalid cursor');
    const iv=base64UrlDecode(parts[0]);
    if (iv.length!==12) throw new Error('Invalid cursor');
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:taskHistoryCursorContext(env,identity,page)},await taskHistoryCursorKey(env),base64UrlDecode(parts[1]));
    const result=JSON.parse(new TextDecoder().decode(plain));
    if (typeof result.url!=='string' || result.url.length>6000 || !Number.isFinite(result.expires) || result.expires<=Date.now()) throw new Error('Invalid cursor');
    return result.url;
  } catch (_) { throw Object.assign(new Error('Invalid or expired SharePoint page cursor'),{status:400}); }
}

async function taskLinkCandidates(request, env, identity, verifySharePointItem, prepareSharePointVerifier) {
  if (!(identity.taskStaffUpns || []).length) throw Object.assign(new Error('Task staff directory is not configured'), { status: 503 });
  if (!(identity.taskStaffUpns || []).includes(identity.taskUpn === undefined ? identity.upn : identity.taskUpn)) throw Object.assign(new Error('Task records are restricted to staff'), { status: 403 });
  const url = new URL(request.url);
  const kind = url.searchParams.get('kind') || '';
  const rawPage = url.searchParams.get('page') || '1';
  if (!/^[1-9]\d{0,4}$/.test(rawPage)) throw Object.assign(new Error('Invalid page'), { status: 400 });
  const page = Number(rawPage), offset = (page - 1) * 50;
  if (kind === 'invoices') {
    requireXeroAdmin(identity);
    const found = await listXeroInvoices(env, url.searchParams.get('tenantId') || '', { limit: 50, page, live: true });
    const tenantId = text(found.tenant?.tenant_id, '', 180);
    return { candidates: (found.invoices || []).filter(item => item.invoice_id).map(item => ({ kind, sourceId: item.invoice_id, tenantId, label: `Invoice: ${text(item.invoice_number || item.invoice_id, '', 200)}` })), page, has_more: found.pagination?.has_more === true };
  }
  if (['job-cards', 'estimates', 'timesheets'].includes(kind)) {
    const viewAll = identity.isSubmissionAdmin === true || (kind === 'timesheets'
      ? identity.isAdmin === true && identity.isTimesheetViewer === true
      : Boolean(identity.isAdmin || identity.isOperationsAdmin || (kind === 'job-cards' && identity.isJobCardAdmin)));
    const scope = viewAll ? '' : ` AND (owner_oid = ?${kind === 'timesheets' ? " OR (action = 'pay_month_correction' AND lower(owner_upn) = ?)" : ''})`;
    const args = [kind];
    if (!viewAll) { args.push(identity.oid); if (kind === 'timesheets') args.push(identity.upn); }
    args.push(51, offset);
    const result = await env.DB.prepare(`SELECT * FROM records WHERE kind = ? AND status <> 'Deleted'${scope} ORDER BY updated_at DESC, record_id ASC LIMIT ? OFFSET ?`).bind(...args).all();
    const rows = result.results || [];
    return { candidates: rows.slice(0,50).filter(row => canAccessRecord(identity, row)).map(row => ({kind,sourceId:row.record_id,tenantId:'',label:taskLocalSourceLabel(kind,row)})), page, has_more: rows.length > 50 };
  }
  if (kind === 'timesheets-sharepoint') {
    const cursor=url.searchParams.get('cursor') || '';
    if ((page > 1 && !cursor) || (page === 1 && cursor) || cursor.length > 9000) throw Object.assign(new Error('Invalid SharePoint page cursor'),{status:400});
    const continuationUrl=cursor ? await openTaskHistoryCursor(env,identity,page,cursor) : '';
    if (typeof verifySharePointItem !== 'function' || typeof prepareSharePointVerifier !== 'function') throw Object.assign(new Error('Microsoft 365 item access is unavailable'),{status:503});
    await prepareSharePointVerifier();
    const history = await readSharePointHistory(env,identity,{singlePage:true,continuationUrl});
    const rows = eligibleSharePointTimesheets(history.records);
    // One bounded Graph history page and at most ten delegated item reads.
    const selected=rows;
    const checked=await Promise.all(selected.map(async row=>{
      try { await verifySharePointItem(row.task_source_id.slice('sharepoint-item-'.length)); return row; }
      catch (error) { if (error?.status===403) return null; throw error; }
    }));
    const nextCursor=history.nextUrl ? await sealTaskHistoryCursor(env,identity,page+1,history.nextUrl) : null;
    return {candidates:checked.filter(Boolean).map(row=>({kind,sourceId:row.task_source_id,tenantId:'',label:`Microsoft 365 timesheet: ${text(row.record_date || row.start_date || row.source_record_id,'',200)}`})),page,has_more:!!nextCursor,next_cursor:nextCursor};
  }
  if (kind === 'estimates-index') {
    requireEstimateArchiveAccess(identity);
    const result=await env.DB.prepare('SELECT canonical_id,estimate_number,client FROM estimate_index ORDER BY updated_at DESC,canonical_id ASC LIMIT ? OFFSET ?').bind(51,offset).all();
    const rows=result.results || [];
    const selected=rows.slice(0,50);
    const references=await Promise.all(selected.map(row=>estimateIndexReference(row.canonical_id)));
    if (selected.length) await env.DB.batch(selected.map((row,index)=>env.DB.prepare('INSERT OR IGNORE INTO task_estimate_refs(reference,canonical_id) VALUES (?,?)').bind(references[index],row.canonical_id)));
    return {candidates:selected.map((row,index)=>({kind,sourceId:references[index],tenantId:'',label:`Indexed estimate: ${text(row.estimate_number || row.client || 'Estimate','',200)}`})),page,has_more:rows.length>50};
  }
  if (kind === 'estimates-archive') {
    requireEstimateArchiveAccess(identity);
    const result=await env.DB.prepare('SELECT id,estimate_number,subject FROM archive_messages ORDER BY received_at DESC,id DESC LIMIT ? OFFSET ?').bind(51,offset).all();
    const rows=result.results || [];
    return {candidates:rows.slice(0,50).map(row=>({kind,sourceId:row.id,tenantId:'',label:`Archived estimate: ${text(row.estimate_number || row.subject || 'Estimate', '', 200)}`})),page,has_more:rows.length>50};
  }
  if (kind === 'job-cards-archive') {
    const result = await env.DB.prepare(`SELECT a.record_id,a.card_type,a.source_file,a.source_page,a.confirmed_json
      FROM job_card_archive a JOIN records r ON r.record_id=a.record_id
      WHERE r.kind='job-cards' AND r.action='archive_import' AND r.status <> 'Deleted'
      ORDER BY a.record_id ASC LIMIT ? OFFSET ?`).bind(51,offset).all();
    const rows=result.results || [];
    return {candidates:rows.slice(0,50).map(row=>({kind,sourceId:row.record_id,tenantId:'',label:taskArchiveJobLabel(row)})),page,has_more:rows.length>50};
  }
  if (kind === 'offsite-appointments') {
    const result = await env.DB.prepare('SELECT id,work_date,site FROM offsite_appointments ORDER BY work_date DESC,id ASC LIMIT ? OFFSET ?').bind(51,offset).all();
    const rows = result.results || [];
    return { candidates: rows.slice(0,50).map(row => ({kind,sourceId:row.id,tenantId:'',label:`Off-site appointment: ${text(row.work_date, '', 40)} · ${text(row.site, '', 200)}`})), page, has_more:rows.length>50 };
  }
  const source = kind === 'offsite-clock' ? {table:'offsite_clock_entries',id:'entry_id'} : kind === 'offsite-bookings' ? {table:'offsite_bookings',id:'booking_id'} : null;
  if (!source) throw Object.assign(new Error('Unsupported source'), { status: 400 });
  const result = await env.DB.prepare(`SELECT ${source.id} AS id,work_date,site FROM ${source.table} WHERE owner_oid=? OR (?=1 AND status='awaiting_approval') ORDER BY work_date DESC,${source.id} ASC LIMIT ? OFFSET ?`).bind(identity.oid,identity.canReviewOffsite===true?1:0,51,offset).all();
  const rows = result.results || [];
  return { candidates: rows.slice(0,50).map(row => ({kind,sourceId:row.id,tenantId:'',label:`Off-site ${kind === 'offsite-clock' ? 'shift' : 'booking'}: ${text(row.work_date, '', 40)} · ${text(row.site, '', 200)}`})), page, has_more:rows.length>50 };
}

async function resolveTaskLinkedSource(env, identity, ref, invoiceLookup = getXeroInvoice, historyLookup = readSharePointHistory, verifySharePointItem) {
  if (['job-cards', 'estimates', 'timesheets', 'enquiries'].includes(ref.kind)) {
    const row = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(ref.sourceId).first();
    if (!row || row.kind !== ref.kind || row.status === 'Deleted') throw Object.assign(new Error('Source record not found'), { status: 404 });
    if (!canAccessRecord(identity, row)) throw Object.assign(new Error('Source record access is not permitted'), { status: 403 });
    return { label: ref.kind === 'enquiries' ? 'Customer enquiry' : taskLocalSourceLabel(ref.kind, row), href: `/portal/submissions.html?linked=1&tab=all&record=${encodeURIComponent(row.record_id)}` };
  }
  if (ref.kind === 'invoices') {
    requireXeroAdmin(identity);
    const found = await invoiceLookup(env, ref.tenantId, ref.sourceId);
    if (text(found.connection?.tenant_id, '', 180) !== ref.tenantId || text(found.invoice?.InvoiceID, '', 180).toLowerCase() !== ref.sourceId.toLowerCase()) throw Object.assign(new Error('Invoice not found'), { status: 404 });
    return { label: `Invoice: ${text(found.invoice.InvoiceNumber || found.invoice.InvoiceID, '', 200)}`, href: `/tools/invoices.html?invoice=${encodeURIComponent(ref.sourceId)}&tenant=${encodeURIComponent(ref.tenantId)}` };
  }
  if (ref.kind === 'timesheets-sharepoint') {
    const match = /^sharepoint-item-([1-9]\d{0,19})$/.exec(ref.sourceId);
    if (!match) throw Object.assign(new Error('Invalid SharePoint item'),{status:400});
    if (typeof verifySharePointItem !== 'function') throw Object.assign(new Error('Microsoft 365 item access is unavailable'),{status:503});
    await verifySharePointItem(match[1]);
    const row=findSharePointTimesheet((await historyLookup(env,identity,{itemId:match[1]})).records,ref.sourceId);
    return {label:`Microsoft 365 timesheet: ${text(row.record_date || row.start_date || row.source_record_id,'',200)}`,href:`/portal/submissions.html?linked=sharepoint&record=${encodeURIComponent(row.task_source_id)}`};
  }
  if (ref.kind === 'estimates-index') {
    requireEstimateArchiveAccess(identity);
    if (!isEstimateIndexReference(ref.sourceId)) throw Object.assign(new Error('Invalid estimate reference'),{status:400});
    const row=await env.DB.prepare('SELECT i.canonical_id,i.estimate_number,i.client FROM estimate_index i JOIN task_estimate_refs t ON t.canonical_id=i.canonical_id WHERE t.reference = ?').bind(ref.sourceId).first();
    if (row && await estimateIndexReference(row.canonical_id)!==ref.sourceId) throw Object.assign(new Error('Invalid estimate reference'),{status:409});
    if (!row) throw Object.assign(new Error('Indexed estimate not found'),{status:404});
    return {label:`Indexed estimate: ${text(row.estimate_number || row.client || 'Estimate','',200)}`,href:`/portal/estimate-index-record.html?record=${encodeURIComponent(ref.sourceId)}`};
  }
  if (ref.kind === 'estimates-archive') {
    requireEstimateArchiveAccess(identity);
    const row=await env.DB.prepare('SELECT id,estimate_number,subject FROM archive_messages WHERE id = ?').bind(ref.sourceId).first();
    if (!row) throw Object.assign(new Error('Archived estimate not found'),{status:404});
    return {label:`Archived estimate: ${text(row.estimate_number || row.subject || 'Estimate','',200)}`,href:`/tools/estimates.html?archive=${encodeURIComponent(row.id)}#estimate-archive`};
  }
  if (ref.kind === 'job-cards-archive') {
    if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'), { status: 401 });
    const row = await getJobCardArchiveRecord(env,ref.sourceId);
    return {label:taskArchiveJobLabel(row),href:`/jobs/?archive=${encodeURIComponent(row.record_id)}#job-card-scanned-archive`};
  }
  if (ref.kind === 'offsite-appointments') {
    const row = await env.DB.prepare('SELECT id, work_date, site FROM offsite_appointments WHERE id = ?').bind(ref.sourceId).first();
    if (!row) throw Object.assign(new Error('Off-site appointment not found'), { status: 404 });
    return { label: `Off-site appointment: ${text(row.work_date, '', 40)} · ${text(row.site, '', 200)}`, href: `/calendar/?date=${encodeURIComponent(row.work_date)}&appointment=${encodeURIComponent(row.id)}` };
  }
  const source = ref.kind === 'offsite-clock' ? { table: 'offsite_clock_entries', id: 'entry_id' } : ref.kind === 'offsite-bookings' ? { table: 'offsite_bookings', id: 'booking_id' } : null;
  if (!source) throw Object.assign(new Error('Unsupported source'), { status: 400 });
  const row = await env.DB.prepare(`SELECT ${source.id} AS id, owner_oid, status, work_date, site FROM ${source.table} WHERE ${source.id} = ?`).bind(ref.sourceId).first();
  if (!row) throw Object.assign(new Error('Off-site record not found'), { status: 404 });
  if (row.owner_oid !== identity.oid && !(identity.canReviewOffsite === true && row.status === 'awaiting_approval')) throw Object.assign(new Error('Off-site record access is not permitted'), { status: 403 });
  return { label: `Off-site ${ref.kind === 'offsite-clock' ? 'shift' : 'booking'}: ${text(row.work_date, '', 40)} · ${text(row.site, '', 200)}`, href: `/portal/offsite-record.html?kind=${encodeURIComponent(ref.kind)}&record=${encodeURIComponent(row.id)}` };
}

async function updateTaskProgress(env, identity, recordId, input) {
  const existing = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
  if (!existing) throw Object.assign(new Error('Task not found'), { status: 404 });
  if (existing.status === 'Deleted') throw Object.assign(new Error('Task has been deleted'), { status: 410 });
  if (!canUpdateTaskProgress(identity, existing)) throw Object.assign(new Error('Only the creator, assignee or an administrator can update progress'), { status: 403 });
  const desired = input?.progress;
  const expected = input?.expectedProgress;
  if (!TASK_PROGRESS_VALUES.has(desired) || !TASK_PROGRESS_VALUES.has(expected)) throw Object.assign(new Error('A valid progress and previous progress are required'), { status: 400 });
  const payload = payloadObject(existing);
  const current = payload.taskProgress || 'to_do';
  if (!TASK_PROGRESS_VALUES.has(current) || current !== expected) throw Object.assign(new Error('Task progress changed. Refresh and try again.'), { status: 409 });
  if (desired === current) return { ok: true, record_id: recordId, progress: current, unchanged: true };
  const changedAt = now();
  const updated = { ...payload, taskProgress: desired, taskProgressUpdatedAt: changedAt, taskProgressUpdatedBy: identity.oid };
  await persistManagedTaskPayload(env, identity, existing, updated, changedAt);
  return { ok: true, record_id: recordId, progress: desired };
}

async function persistManagedTaskPayload(env, identity, existing, updated, changedAt) {
  const recordId = existing.record_id;
  const payload = payloadObject(existing);
  const snapshot = JSON.stringify({ employee_name: existing.employee_name, kind: existing.kind, action: existing.action,
    status: existing.status, start_date: existing.start_date, end_date: existing.end_date, record_date: existing.record_date,
    submitted_at: existing.submitted_at, updated_at: existing.updated_at, issue: existing.issue, payload });
  // The conditional mutation and its audit record share one transaction.
  // A no-op/conflict must never leave an audit record for an update that did not happen.
  const guard = [recordId, existing.owner_oid, existing.status, existing.payload_json, existing.record_date, existing.updated_at];
  const mutation = env.DB.prepare(`UPDATE records SET payload_json = ?, updated_at = ? WHERE record_id = ? AND owner_oid = ? AND status = ? AND payload_json IS ? AND record_date IS ? AND updated_at IS ?`)
    .bind(JSON.stringify(updated), changedAt, ...guard);
  const audit = env.DB.prepare(`INSERT INTO record_versions (record_id, owner_oid, payload_json, changed_at, changed_by_oid)
    SELECT ?, ?, ?, ?, ? WHERE changes()=1`).bind(recordId,existing.owner_oid,snapshot,changedAt,identity.oid);
  const results = await env.DB.batch([mutation, audit]);
  // D1 includes trigger side effects in meta.changes. The guarded UPDATE
  // matches at most one record; a positive count therefore means it landed.
  if (Number(results?.[0]?.meta?.changes || 0) < 1 || Number(results?.[1]?.meta?.changes || 0) !== 1) throw Object.assign(new Error('Task changed. Refresh and try again.'), { status: 409 });
}

async function updateTaskAssignment(env, identity, recordId, input) {
  const existing = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
  if (!existing) throw Object.assign(new Error('Task not found'), { status: 404 });
  if (existing.status === 'Deleted') throw Object.assign(new Error('Task has been deleted'), { status: 410 });
  if (!canUpdateTaskAssignment(identity, existing)) throw Object.assign(new Error('Task assignment is not permitted for this account'), { status: 403 });
  if (typeof input?.assigneeUpn !== 'string' || typeof input?.expectedAssigneeUpn !== 'string') throw Object.assign(new Error('A valid assignee and previous assignee are required'), { status: 400 });
  const payload = payloadObject(existing);
  const current = text(payload.assigneeUpn, '', 320).toLowerCase();
  const desired = text(input.assigneeUpn, '', 320).toLowerCase();
  const expected = text(input.expectedAssigneeUpn, '', 320).toLowerCase();
  if (current !== expected) throw Object.assign(new Error('Task assignment changed. Refresh and try again.'), { status: 409 });
  try { validateTaskAudience({ taskVisibility: payload.taskVisibility, assigneeUpn: desired }, identity.taskStaffUpns); }
  catch (error) { throw Object.assign(new Error(error.message), { status: 400 }); }
  if (desired === current) return { ok: true, record_id: recordId, assignee_upn: current, unchanged: true };
  const person = (identity.taskDirectory || staffDirectory(env)).find(entry => entry.upn === desired);
  const changedAt = now();
  const updated = { ...payload, assigneeUpn: desired, assignee: desired ? (person?.name || desired) : '', taskAssignmentUpdatedAt: changedAt, taskAssignmentUpdatedBy: identity.oid };
  await persistManagedTaskPayload(env, identity, existing, updated, changedAt);
  return { ok: true, record_id: recordId, assignee_upn: desired };
}

async function saveRecord(env, input, identity, existing = null) {
  const changed = existing && !sameRecord(existing, input);
  const writeVersion = async () => env.DB.prepare('INSERT INTO record_versions (record_id, owner_oid, payload_json, changed_at, changed_by_oid) VALUES (?, ?, ?, ?, ?)')
    .bind(existing.record_id, existing.owner_oid, JSON.stringify({
        employee_name: existing.employee_name,
        kind: existing.kind,
        action: existing.action,
        status: existing.status,
        start_date: existing.start_date,
        end_date: existing.end_date,
        record_date: existing.record_date,
        submitted_at: existing.submitted_at,
        updated_at: existing.updated_at,
        issue: existing.issue,
        payload: payloadObject(existing)
      }), now(), identity.oid).run();
  if (!existing) {
    await env.DB.prepare(`INSERT INTO records (record_id, owner_oid, owner_upn, employee_name, kind, action, status, start_date, end_date, record_date, submitted_at, updated_at, issue, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(input.recordId, input.ownerOid, input.ownerUpn, input.employeeName, input.kind, input.action, input.status, input.startDate, input.endDate, input.recordDate, input.submittedAt, input.updatedAt, input.issue, input.payloadJson).run();
    return { created: true, changed: false };
  }
  if (['calendar', 'tasks'].includes(canonicalKind(existing.kind))) {
    const taskGuard = canonicalKind(existing.kind) === 'tasks' ? ' AND payload_json IS ? AND record_date IS ? AND updated_at IS ?' : '';
    const args = [input.ownerUpn, input.employeeName, input.kind, input.action, input.status, input.startDate, input.endDate, input.recordDate, input.submittedAt, input.updatedAt, input.issue, input.payloadJson, input.recordId, existing.owner_oid, existing.status];
    if (taskGuard) args.push(existing.payload_json ?? null, existing.record_date ?? null, existing.updated_at ?? null);
    const mutation = env.DB.prepare(`UPDATE records SET owner_upn = ?, employee_name = ?, kind = ?, action = ?, status = ?, start_date = ?, end_date = ?, record_date = ?, submitted_at = ?, updated_at = ?, issue = ?, payload_json = ? WHERE record_id = ? AND owner_oid = ? AND status = ?${taskGuard}`).bind(...args);
    if (canonicalKind(existing.kind) === 'tasks' && changed) {
      const snapshot=JSON.stringify({employee_name:existing.employee_name,kind:existing.kind,action:existing.action,status:existing.status,start_date:existing.start_date,end_date:existing.end_date,record_date:existing.record_date,submitted_at:existing.submitted_at,updated_at:existing.updated_at,issue:existing.issue,payload:payloadObject(existing)});
      const audit=env.DB.prepare('INSERT INTO record_versions (record_id,owner_oid,payload_json,changed_at,changed_by_oid) SELECT ?,?,?,?,? WHERE changes()=1').bind(existing.record_id,existing.owner_oid,snapshot,now(),identity.oid);
      const results=await env.DB.batch([mutation,audit]);
      if (Number(results?.[0]?.meta?.changes || 0)<1 || Number(results?.[1]?.meta?.changes || 0)!==1) throw Object.assign(new Error('The request changed while it was being saved. Refresh and try again.'),{status:409});
    } else {
      const result=await mutation.run();
      if (Number(result?.meta?.changes ?? 0)<1) throw Object.assign(new Error('The request changed while it was being saved. Refresh and try again.'),{status:409});
      if (changed) await writeVersion();
    }
    return { created: false, changed };
  }
  if (changed) await writeVersion();
  await env.DB.prepare(`UPDATE records SET owner_upn = ?, employee_name = ?, kind = ?, action = ?, status = ?, start_date = ?, end_date = ?, record_date = ?, submitted_at = ?, updated_at = ?, issue = ?, payload_json = ? WHERE record_id = ?`)
    .bind(input.ownerUpn, input.employeeName, input.kind, input.action, input.status, input.startDate, input.endDate, input.recordDate, input.submittedAt, input.updatedAt, input.issue, input.payloadJson, input.recordId).run();
  return { created: false, changed };
}

async function deleteRecord(env, existing, identity) {
  validatePortalRequestDeletion(existing, identity);
  if (canonicalKind(existing.kind) === 'tasks' && Object.hasOwn(payloadObject(existing), 'taskVisibility')) {
    const changedAt = now();
    const originalPayload = payloadObject(existing);
    const providerSnapshot = JSON.stringify({ recordId: existing.record_id, ownerOid: existing.owner_oid, ownerUpn: existing.owner_upn,
      employeeName: existing.employee_name, status: existing.status, recordDate: existing.record_date, payload: originalPayload });
    const auditSnapshot = JSON.stringify({ employee_name: existing.employee_name, kind: existing.kind, action: existing.action, status: existing.status,
      start_date: existing.start_date, end_date: existing.end_date, record_date: existing.record_date, submitted_at: existing.submitted_at,
      updated_at: existing.updated_at, issue: existing.issue, payload: originalPayload });
    const mutation = env.DB.prepare("UPDATE records SET status = 'Deleted', issue = ?, payload_json = '{}', updated_at = ? WHERE record_id = ? AND owner_oid = ? AND status = ? AND payload_json IS ? AND record_date IS ? AND updated_at IS ?")
      .bind('Deleted by ' + identity.upn, changedAt, existing.record_id, existing.owner_oid, existing.status, existing.payload_json, existing.record_date, existing.updated_at);
    const queue = env.DB.prepare("INSERT INTO task_sync_outbox (record_id, operation, snapshot_json, queued_at, updated_at) SELECT ?, 'delete', ?, ?, ? WHERE changes()=1")
      .bind(existing.record_id, providerSnapshot, changedAt, changedAt);
    const audit = env.DB.prepare('INSERT INTO record_versions (record_id, owner_oid, payload_json, changed_at, changed_by_oid) SELECT ?, ?, ?, ?, ? WHERE changes()=1')
      .bind(existing.record_id, existing.owner_oid, auditSnapshot, changedAt, identity.oid);
    const results = await env.DB.batch([mutation, queue, audit]);
    if (!Array.isArray(results) || results.length !== 3 || results.some(result => Number(result?.meta?.changes || 0) !== 1)) throw Object.assign(new Error('Task changed. Refresh and try again.'), { status: 409 });
    return { deleted: true, soft_deleted: true, sync_status: 'pending' };
  }
  const deletableStatuses = new Set(['draft', 'pending delivery', 'delivery failed']);
  if (!identity.isAdmin && !deletableStatuses.has(String(existing.status || '').toLowerCase())) {
    throw Object.assign(new Error('Submitted records cannot be deleted'), { status: 409 });
  }
  await env.DB.prepare('INSERT INTO record_versions (record_id, owner_oid, payload_json, changed_at, changed_by_oid) VALUES (?, ?, ?, ?, ?)')
    .bind(existing.record_id, existing.owner_oid, JSON.stringify({
      employee_name: existing.employee_name,
      kind: existing.kind,
      action: existing.action,
      status: existing.status,
      start_date: existing.start_date,
      end_date: existing.end_date,
      record_date: existing.record_date,
      submitted_at: existing.submitted_at,
      updated_at: existing.updated_at,
      issue: existing.issue,
      payload: payloadObject(existing)
    }), now(), identity.oid).run();
  await env.DB.prepare("UPDATE records SET status = 'Deleted', issue = ?, payload_json = ?, updated_at = ? WHERE record_id = ?")
    .bind('Deleted by ' + identity.upn, '{}', now(), existing.record_id).run();
  return { deleted: true, soft_deleted: true };
}

async function readJson(request) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > MAX_BODY_BYTES) throw Object.assign(new Error('Request is too large'), { status: 413 });
  const textBody = await request.text();
  if (textBody.length > MAX_BODY_BYTES) throw Object.assign(new Error('Request is too large'), { status: 413 });
  try {
    const body = JSON.parse(textBody || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('JSON object expected');
    return body;
  } catch (_) {
    throw Object.assign(new Error('Request body must be valid JSON'), { status: 400 });
  }
}

async function readBoundedJson(request, maximumBytes) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > maximumBytes) throw Object.assign(new Error('Request is too large'), { status: 413 });
  const reader = request.body?.getReader();
  const chunks = [];
  let byteLength = 0;
  if (reader) {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      byteLength += part.value.byteLength;
      if (byteLength > maximumBytes) {
        await reader.cancel();
        throw Object.assign(new Error('Request is too large'), { status: 413 });
      }
      chunks.push(part.value);
    }
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  chunks.forEach((chunk) => { bytes.set(chunk, offset); offset += chunk.byteLength; });
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JSON object expected');
    return value;
  } catch (_) {
    throw Object.assign(new Error('Request body must be valid JSON'), { status: 400 });
  }
}

function parseQueuedAttachments(body) {
  const raw = body && Array.isArray(body.attachments) ? body.attachments : [];
  if (raw.length < 2 || raw.length > ATTACHMENT_FIELDS.size) {
    throw Object.assign(new Error('The correction must include its XLSX and CSV attachments'), { status: 400 });
  }
  const seen = new Set();
  let totalBytes = 0;
  const attachments = raw.map((item) => {
    if (!item || typeof item !== 'object') throw Object.assign(new Error('Invalid attachment'), { status: 400 });
    const fieldName = text(item.fieldName || item.field_name, '', 80);
    if (!ATTACHMENT_FIELDS.has(fieldName) || seen.has(fieldName)) throw Object.assign(new Error('Unsupported or duplicate attachment field'), { status: 400 });
    seen.add(fieldName);
    const fileName = safeAttachmentName(item.fileName || item.file_name);
    const contentType = attachmentType(fieldName, fileName, item.contentType || item.content_type);
    const contentBase64 = String(item.contentBase64 || item.content_base64 || '');
    const sizeBytes = base64ByteLength(contentBase64);
    if (!fileName || !contentType || sizeBytes < 1 || sizeBytes > MAX_ATTACHMENT_BYTES) {
      throw Object.assign(new Error('Invalid or oversized attachment'), { status: 400 });
    }
    totalBytes += sizeBytes;
    if (totalBytes > MAX_ATTACHMENT_TOTAL_BYTES) throw Object.assign(new Error('Correction attachments are too large'), { status: 413 });
    return { fieldName, fileName, contentType, contentBase64, sizeBytes };
  });
  if (!seen.has('attachment') || !seen.has('attachment_csv')) {
    throw Object.assign(new Error('Both XLSX and CSV attachments are required'), { status: 400 });
  }
  return attachments;
}

function queueRecordAttachments(env, record, body) {
  const payload = payloadObject(record);
  if (syntheticRecord(record, payload)) {
    return { queued: false, skipped: true, reason: 'synthetic-test-record' };
  }
  const attachments = parseQueuedAttachments(body);
  if (record.action === 'pay_month_correction' && !attachments.some((attachment) => attachment.fieldName === 'attachment_record')) {
    throw Object.assign(new Error('Pay-month corrections require a dated JSON record attachment for workbook filing'), { status: 400 });
  }
  const timestamp = now();
  const statements = [
    env.DB.prepare('DELETE FROM record_attachments WHERE record_id = ?').bind(record.record_id),
    ...attachments.map((attachment) => env.DB.prepare(`INSERT INTO record_attachments (record_id, field_name, file_name, content_type, content_base64, size_bytes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(record.record_id, attachment.fieldName, attachment.fileName, attachment.contentType, attachment.contentBase64, attachment.sizeBytes, timestamp)),
    env.DB.prepare(`INSERT INTO dispatch_queue (record_id, status, queued_at, updated_at, attempts, next_attempt_at, last_sent_at, last_error)
      VALUES (?, 'queued', ?, ?, 0, ?, NULL, NULL)
      ON CONFLICT(record_id) DO UPDATE SET status = 'queued', queued_at = excluded.queued_at,
        updated_at = excluded.updated_at, attempts = 0, next_attempt_at = excluded.next_attempt_at,
        last_sent_at = NULL, last_error = NULL`).bind(record.record_id, timestamp, timestamp, timestamp),
    env.DB.prepare("UPDATE records SET status = 'Queued for Accounts', issue = '', updated_at = ? WHERE record_id = ?").bind(timestamp, record.record_id)
  ];
  return env.DB.batch(statements).then(() => ({ queued: true, recordId: record.record_id, attachments: attachments.length, queuedAt: timestamp }));
}

function dispatchEndpoint(env) {
  const endpoint = text(env.FORM_SUBMIT_TIMESHEET_ENDPOINT, '', 2000);
  if (!endpoint) return '';
  if (/^https:\/\/formsubmit\.co\/ajax\//i.test(endpoint)) return endpoint;
  if (/^https:\/\/formsubmit\.co\//i.test(endpoint)) return endpoint.replace('https://formsubmit.co/', 'https://formsubmit.co/ajax/');
  return endpoint;
}

function submissionKeyPart(value) {
  return text(value, 'unknown', 240).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';
}

function decodeBase64(value) {
  const candidate = String(value || '');
  const binary = atob(candidate);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function dispatchForm(record, attachments, payPeriods = defaultPayPeriods()) {
  const payload = payloadObject(record);
  const calendarSync = payload.calendarSync && typeof payload.calendarSync === 'object' ? payload.calendarSync : {};
  const totals = payload.totals && typeof payload.totals === 'object' ? payload.totals : {};
  const events = Array.isArray(calendarSync.events) ? calendarSync.events : [];
  const isSynthetic = syntheticRecord(record, payload);
  const employeeName = text(record.employee_name || payload.employeeName || record.owner_upn, record.owner_upn, 240);
  // For real records, the verified D1 owner is authoritative. Browser payload
  // fields are retained for the synthetic test path only, so a user cannot
  // redirect a correction to another employee's workbook or reply address.
  const employeeEmail = text(isSynthetic ? (payload.employeeEmail || record.owner_upn) : record.owner_upn, record.owner_upn, 320);
  const employeeUpn = text(isSynthetic ? (payload.employeeUpn || record.owner_upn) : record.owner_upn, record.owner_upn, 320);
  const weekStart = text(payload.weekStart || record.start_date, '', 80);
  const weekEnd = text(payload.weekEnd || record.end_date || weekStart, weekStart, 80);
  // The first daily date may be in August while the pay month ends in
  // September. Never use the form's week-start field as the workbook month.
  const declaredMonth = text(payload.payMonth || payload.pay_month, '', 7);
  const calculatedMonth = payMonthForPayload(payload, weekStart, payPeriods);
  const month = record.action === 'pay_month_correction' && /^\d{4}-\d{2}$/.test(declaredMonth)
    ? declaredMonth
    : calculatedMonth || declaredMonth || 'unspecified';
  const period = /^\d{4}-\d{2}$/.test(month) && payPeriods && typeof payPeriods.periodForMonth === 'function'
    ? payPeriods.periodForMonth(month)
    : null;
  const cycleStart = text(payload.cycleStart || period?.start, '', 10);
  const cycleEnd = text(payload.cycleEnd || period?.cycleEnd, '', 10);
  const payrollFriday = text(payload.payrollFriday || period?.payrollFriday || period?.payrollEnd || period?.end, '', 10);
  const workbookKey = `timesheet-${submissionKeyPart(employeeUpn || employeeEmail || employeeName)}-${month}`;
  const form = new FormData();
  const set = (name, value) => form.set(name, String(value == null ? '' : value));
  set('_subject', `[GMT][TIMESHEET][CORRECTION] ${employeeName} | Week ${weekStart || 'unspecified'}`);
  set('_template', 'box');
  set('_captcha', 'false');
  set('_url', 'https://gmt-services.co.uk/portal/submissions');
  set('_replyto', employeeEmail);
  set('email', employeeEmail);
  set('employee_name', employeeName);
  set('gmt_type', 'timesheet');
  set('gmt_action', 'correction');
  set('gmt_schema_version', '1');
  set('gmt_record_id', record.record_id);
  set('gmt_submission_id', record.record_id);
  set('gmt_workbook_key', workbookKey);
  set('gmt_pay_month', month);
  set('gmt_filing_mode', 'monthly-upsert');
  set('gmt_employee', employeeName);
  set('gmt_employee_upn', employeeUpn);
  set('gmt_week_start', weekStart);
  set('gmt_week_end', weekEnd);
  set('gmt_cycle_start', cycleStart);
  set('gmt_cycle_end', cycleEnd);
  set('gmt_payroll_friday', payrollFriday);
  set('gmt_year', month.slice(0, 4));
  set('gmt_month', month.slice(5, 7));
  set('gmt_worked_hours', hours(totals.workedActual));
  set('gmt_basic_hours', hours(totals.basic));
  set('gmt_ot15_hours', hours(totals.ot15));
  set('gmt_ot20_hours', hours(totals.ot20));
  set('gmt_absence_count', events.filter((event) => event && event.type === 'absence').length);
  set('gmt_calendar_sync', 'requested');
  set('gmt_calendar_name', text(calendarSync.calendarName, 'GMT Operational Calendar', 240));
  set('gmt_calendar_event_count', events.length);
  // Keep bounded daily rows and calendar payload in form fields for the email
  // receipt. Pay-month corrections also carry a dated JSON attachment for the
  // filing flow's existing attachment filter and Excel script input.
  set('gmt_daily_rows', JSON.stringify(Array.isArray(payload.rows) ? payload.rows : []));
  set('gmt_calendar_sync_payload', JSON.stringify(calendarSync));
  const attachmentManifest = attachments.map((attachment) => attachment.field_name || attachment.fieldName).map((fieldName) => ({
    attachment: 'xlsx',
    attachment_csv: 'csv',
    attachment_record: 'record-json',
    attachment_calendar_sync: 'calendar-sync-json'
  }[fieldName] || fieldName)).filter(Boolean);
  set('gmt_attachment_manifest', attachmentManifest.join(','));
  set('gmt_submitted_at', text(calendarSync.submittedAt || record.submitted_at, record.submitted_at, 100));
  set('summary', `Worked ${(Number(totals.workedActual) / 60 || 0).toFixed(2)}h | Basic ${(Number(totals.basic) / 60 || 0).toFixed(2)}h | OT x1.5 ${(Number(totals.ot15) / 60 || 0).toFixed(2)}h | OT x2.0 ${(Number(totals.ot20) / 60 || 0).toFixed(2)}h`);
  set('message', `Corrected timesheet attachments for ${employeeName}, week ${weekStart || 'unspecified'}. The existing Record ID is retained for idempotent filing.`);
  attachments.forEach((attachment) => {
    const fieldName = attachment.field_name || attachment.fieldName;
    const contentType = attachment.content_type || attachment.contentType;
    const fileName = attachment.file_name || attachment.fileName;
    const bytes = decodeBase64(attachment.content_base64 || attachment.contentBase64);
    form.append(fieldName, new Blob([bytes], { type: contentType }), fileName);
  });
  return form;
}

function retryAt(timestamp, attempts) {
  const delay = Math.min(24 * 60 * 60 * 1000, 5 * 60 * 1000 * (2 ** Math.min(Math.max(attempts - 1, 0), 7)));
  return new Date(new Date(timestamp).getTime() + delay).toISOString();
}

function rateLimitRetryAt(timestamp, retryAfter) {
  const start = new Date(timestamp).getTime();
  const value = String(retryAfter || '').trim();
  const seconds = /^\d+$/.test(value) ? Number(value) : NaN;
  const target = Number.isFinite(seconds) ? start + seconds * 1000 : Date.parse(value);
  const delay = Number.isFinite(target) ? target - start : 60 * 60 * 1000;
  return new Date(start + Math.max(5 * 60 * 1000, Math.min(delay, 24 * 60 * 60 * 1000))).toISOString();
}

async function dispatchQueued(env, options = {}) {
  const endpoint = dispatchEndpoint(env);
  if (!endpoint) return { status: 'not-configured', sent: 0, failed: 0, skipped: 0 };
  const payPeriods = await loadPayPeriods(env);
  const timestamp = options.now || now();
  const limit = Math.min(Math.max(Number(options.limit || MAX_QUEUE_BATCH), 1), MAX_QUEUE_BATCH);
  const targetRecordId = text(options.recordId, '', MAX_RECORD_ID);
  const result = await env.DB.prepare(`SELECT q.record_id, q.status AS dispatch_status, q.queued_at, q.updated_at AS dispatch_updated_at,
      q.attempts, q.next_attempt_at, q.last_sent_at, q.last_error, r.*
    FROM dispatch_queue q JOIN records r ON r.record_id = q.record_id
    WHERE q.status IN ('queued', 'failed') AND q.next_attempt_at <= ? AND r.status <> 'Deleted'
      AND (? = '' OR q.record_id = ?)
    ORDER BY q.queued_at ASC LIMIT ?`).bind(timestamp, targetRecordId, targetRecordId, limit).all();
  const summary = { status: 'complete', sent: 0, failed: 0, skipped: 0, dryRun: Boolean(options.dryRun), records: [] };
  const rows = result.results || [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const payload = payloadObject(row);
    // A successful email handoff is not a successful workbook replay. Keep
    // pay-month snapshots queued until the receiving flow, script and target
    // workbook have passed an end-to-end read-back.
    if (row.action === 'pay_month_correction' && env.PAY_MONTH_REPLAY_READY !== 'true') {
      summary.status = 'awaiting-provider';
      summary.deferred = (summary.deferred || 0) + 1;
      summary.records.push({ recordId: row.record_id, status: 'awaiting-provider' });
      continue;
    }
    if (options.dryRun) {
      summary.records.push({ recordId: row.record_id, status: syntheticRecord(row, payload) ? 'skipped-dry-run' : 'dry-run' });
      continue;
    }
    if (syntheticRecord(row, payload)) {
      await env.DB.prepare("UPDATE dispatch_queue SET status = 'skipped', updated_at = ?, last_error = ? WHERE record_id = ?").bind(timestamp, timestamp, 'Synthetic test record was not dispatched').run();
      await env.DB.prepare("UPDATE records SET status = 'Test - not sent', issue = '', updated_at = ? WHERE record_id = ?").bind(timestamp, row.record_id).run();
      summary.skipped += 1;
      summary.records.push({ recordId: row.record_id, status: 'skipped' });
      continue;
    }
    const claim = await env.DB.prepare(`UPDATE dispatch_queue SET status = 'sending', attempts = attempts + 1, updated_at = ?
      WHERE record_id = ? AND status IN ('queued', 'failed') AND next_attempt_at <= ?`).bind(timestamp, row.record_id, timestamp).run();
    if (Number(claim?.meta?.changes ?? 1) < 1) continue;
    try {
      const attachmentsResult = await env.DB.prepare(`SELECT field_name, file_name, content_type, content_base64, size_bytes
        FROM record_attachments WHERE record_id = ? ORDER BY field_name`).bind(row.record_id).all();
      const attachments = attachmentsResult.results || [];
      if (!attachments.some((attachment) => attachment.field_name === 'attachment') || !attachments.some((attachment) => attachment.field_name === 'attachment_csv')) {
        throw new Error('Queued correction attachments are incomplete');
      }
      if (row.action === 'pay_month_correction' && !attachments.some((attachment) => attachment.field_name === 'attachment_record')) {
        throw new Error('Queued pay-month correction is missing the dated JSON record attachment');
      }
      const response = await (options.fetchImpl || fetch)(endpoint, {
        method: 'POST',
        body: dispatchForm(row, attachments, payPeriods),
        headers: { Accept: 'application/json' }
      });
      const responseText = await response.text();
      let body = null;
      try { body = responseText ? JSON.parse(responseText) : null; } catch (_) {}
      if (response.status === 429) {
        throw Object.assign(new Error('FormSubmit rate-limited the correction (429)'), {
          rateLimitedUntil: rateLimitRetryAt(timestamp, response.headers?.get?.('Retry-After'))
        });
      }
      if (!response.ok || (body && (body.success === false || body.success === 'false'))) {
        throw new Error(`FormSubmit rejected the correction (${response.status})`);
      }
      await env.DB.prepare(`UPDATE dispatch_queue SET status = 'sent', updated_at = ?, last_sent_at = ?, last_error = NULL WHERE record_id = ?`).bind(timestamp, timestamp, row.record_id).run();
      await env.DB.prepare("UPDATE records SET status = 'Sent to Accounts', issue = '', updated_at = ? WHERE record_id = ?").bind(timestamp, row.record_id).run();
      summary.sent += 1;
      summary.records.push({ recordId: row.record_id, status: 'sent' });
    } catch (error) {
      const attempts = Number(row.attempts || 0) + 1;
      const message = text(error?.message, 'Correction dispatch failed', 1000);
      const nextAttempt = error?.rateLimitedUntil || retryAt(timestamp, attempts);
      await env.DB.prepare(`UPDATE dispatch_queue SET status = 'failed', updated_at = ?, next_attempt_at = ?, last_error = ? WHERE record_id = ?`).bind(timestamp, nextAttempt, message, row.record_id).run();
      await env.DB.prepare("UPDATE records SET status = 'Delivery failed', issue = ?, updated_at = ? WHERE record_id = ?").bind(message, timestamp, row.record_id).run();
      summary.failed += 1;
      summary.records.push({ recordId: row.record_id, status: 'failed', error: message });
      if (error?.rateLimitedUntil) {
        summary.status = 'rate-limited';
        summary.retryAt = nextAttempt;
        summary.deferred = 0;
        for (const remaining of rows.slice(index + 1)) {
          const delayed = await env.DB.prepare("UPDATE dispatch_queue SET updated_at = ?, next_attempt_at = ? WHERE record_id = ? AND status IN ('queued', 'failed')")
            .bind(timestamp, nextAttempt, remaining.record_id).run();
          if (Number(delayed?.meta?.changes || 0) > 0) summary.deferred += 1;
        }
        break;
      }
    }
  }
  return summary;
}

async function adminDispatchQueued(env, identity, options = {}) {
  if (!identity?.isAdmin) throw Object.assign(new Error('Correction replay is restricted to Accounts'), { status: 403 });
  return dispatchQueued(env, {
    dryRun: options.dryRun === true,
    now: options.now,
    fetchImpl: options.fetchImpl
  });
}

const TIMESHEET_RECEIPT_EVENTS = new Set(['flow_started', 'workbook_verified', 'flow_completed', 'flow_failed']);
const TIMESHEET_RECEIPT_FAILURE_STAGES = new Set([
  'source_validation', 'workbook_routing', 'workbook_upsert', 'workbook_readback',
  'history_index', 'calendar_sync', 'other'
]);

function receiptString(value, label, maximum, pattern) {
  if (typeof value !== 'string') throw Object.assign(new Error(`Invalid ${label}`), { status: 400 });
  const result = value.trim();
  if (!result || result.length > maximum || /[\u0000-\u001f\u007f]/.test(result) || (pattern && !pattern.test(result))) {
    throw Object.assign(new Error(`Invalid ${label}`), { status: 400 });
  }
  return result;
}

function receiptTimestamp(value) {
  const source = receiptString(value, 'run start time', 48,
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/);
  const milliseconds = Date.parse(source);
  if (!Number.isFinite(milliseconds)) throw Object.assign(new Error('Invalid run start time'), { status: 400 });
  if (milliseconds > Date.now() + 5 * 60 * 1000) throw Object.assign(new Error('Run start time is in the future'), { status: 400 });
  return new Date(milliseconds).toISOString();
}

function safeReceiptError(value) {
  const source = receiptString(value, 'safe error', 1000);
  return source
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(access[_ -]?token|client[_ -]?secret|password)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\s+/g, ' ')
    .slice(0, 600);
}

function parseTimesheetReceipt(body) {
  const allowed = new Set([
    'recordId', 'flowRunId', 'runStartedAt', 'event', 'stage', 'safeError',
    'created', 'updated', 'unchanged', 'verifiedRows', 'verifiedRecordIds'
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw Object.assign(new Error('Unsupported receipt fields'), { status: 400 });
  }
  const recordId = receiptString(body.recordId, 'record ID', MAX_RECORD_ID, /^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
  const flowRunId = receiptString(body.flowRunId, 'Power Automate run ID', 240, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  const runStartedAt = receiptTimestamp(body.runStartedAt);
  const event = receiptString(body.event, 'receipt event', 40);
  if (!TIMESHEET_RECEIPT_EVENTS.has(event)) throw Object.assign(new Error('Unsupported receipt event'), { status: 400 });

  let evidence = {};
  if (event === 'flow_failed') {
    if (Object.hasOwn(body, 'created') || Object.hasOwn(body, 'updated') || Object.hasOwn(body, 'unchanged') || Object.hasOwn(body, 'verifiedRows') || Object.hasOwn(body, 'verifiedRecordIds')) {
      throw Object.assign(new Error('Unsupported failure evidence'), { status: 400 });
    }
    const stage = receiptString(body.stage, 'failure stage', 40);
    if (!TIMESHEET_RECEIPT_FAILURE_STAGES.has(stage)) throw Object.assign(new Error('Unsupported failure stage'), { status: 400 });
    evidence = { stage, safeError: safeReceiptError(body.safeError) };
  } else if (event === 'workbook_verified') {
    if (Object.hasOwn(body, 'stage') || Object.hasOwn(body, 'safeError')) throw Object.assign(new Error('Unsupported workbook evidence'), { status: 400 });
    const counts = {};
    ['created', 'updated', 'unchanged'].forEach((key) => {
      if (!Number.isSafeInteger(body[key]) || body[key] < 0 || body[key] > 62) {
        throw Object.assign(new Error(`Invalid ${key} row count`), { status: 400 });
      }
      counts[key] = body[key];
    });
    if (!Array.isArray(body.verifiedRows) || body.verifiedRows.length < 1 || body.verifiedRows.length > 62 ||
        !Array.isArray(body.verifiedRecordIds) || body.verifiedRecordIds.length !== body.verifiedRows.length) {
      throw Object.assign(new Error('Invalid verified workbook rows'), { status: 400 });
    }
    const verifiedRows = body.verifiedRows.map((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some((key) => !['recordId', 'date'].includes(key))) {
        throw Object.assign(new Error('Invalid verified workbook row'), { status: 400 });
      }
      const verifiedRecordId = receiptString(row.recordId, 'verified source row ID', 240, /^[A-Za-z0-9][A-Za-z0-9._:|-]*$/);
      const date = receiptString(row.date, 'verified row date', 10, /^\d{4}-\d{2}-\d{2}$/);
      const dateMilliseconds = Date.parse(`${date}T00:00:00Z`);
      if (!Number.isFinite(dateMilliseconds) || new Date(dateMilliseconds).toISOString().slice(0, 10) !== date) {
        throw Object.assign(new Error('Invalid verified row date'), { status: 400 });
      }
      return { recordId: verifiedRecordId, date };
    });
    const ids = body.verifiedRecordIds.map((value) => receiptString(value, 'verified source row ID', 240, /^[A-Za-z0-9][A-Za-z0-9._:|-]*$/));
    const rowKeys = verifiedRows.map((row) => `${row.recordId}\0${row.date}`);
    const uniqueKeys = new Set(rowKeys);
    const uniqueIds = new Set(ids);
    if (uniqueKeys.size !== verifiedRows.length || uniqueIds.size !== ids.length ||
        ids.some((id) => !verifiedRows.some((row) => row.recordId === id)) ||
        verifiedRows.some((row) => !ids.includes(row.recordId)) ||
        counts.created + counts.updated + counts.unchanged !== verifiedRows.length) {
      throw Object.assign(new Error('Workbook verification evidence is inconsistent'), { status: 400 });
    }
    evidence = { ...counts, verifiedRows };
  } else if (Object.keys(body).some((key) => ['stage', 'safeError', 'created', 'updated', 'unchanged', 'verifiedRows', 'verifiedRecordIds'].includes(key))) {
    throw Object.assign(new Error('Unsupported receipt evidence'), { status: 400 });
  }
  return { recordId, flowRunId, runStartedAt, event, evidence };
}

function validReceiptDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(Date.parse(`${value}T00:00:00Z`)).toISOString().slice(0, 10) === value;
}

async function expectedCorrectionRows(env, recordId) {
  const row = await env.DB.prepare(`SELECT r.record_id, r.kind, r.action, r.status, a.content_base64
    FROM records r JOIN dispatch_queue q ON q.record_id = r.record_id
    JOIN record_attachments a ON a.record_id = r.record_id AND a.field_name = 'attachment_record'
    WHERE r.record_id = ? AND r.kind = 'timesheets' AND r.action = 'pay_month_correction'
      AND r.status <> 'Deleted'`).bind(recordId).first();
  if (!row || row.status === 'Deleted') throw Object.assign(new Error('Timesheet correction not found'), { status: 404 });
  const encoded = String(row.content_base64 || '');
  if (!encoded || encoded.length > 300_000) throw Object.assign(new Error('Correction source attachment is unavailable'), { status: 409 });
  let envelope;
  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(encoded)));
  } catch (_) {
    throw Object.assign(new Error('Correction source attachment is invalid'), { status: 409 });
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
      envelope.mode !== 'replace-pay-month' || String(envelope.recordId || '') !== recordId ||
      !Array.isArray(envelope.rows) || envelope.rows.length > 62) {
    throw Object.assign(new Error('Correction source rows are invalid'), { status: 409 });
  }
  const expectedRows = envelope.rows.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !validReceiptDate(entry.date)) {
      throw Object.assign(new Error('Correction source rows are invalid'), { status: 409 });
    }
    const date = entry.date;
    const expectedRecordId = `${recordId}|${date}`;
    const entryRecordId = String(entry.recordId || entry.record_id || expectedRecordId);
    if (entryRecordId !== expectedRecordId) throw Object.assign(new Error('Correction source row identity is invalid'), { status: 409 });
    return { recordId: expectedRecordId, date };
  }).sort((left, right) => left.date.localeCompare(right.date));
  if (new Set(expectedRows.map((entry) => entry.date)).size !== expectedRows.length) {
    throw Object.assign(new Error('Correction source dates are not unique'), { status: 409 });
  }
  return expectedRows;
}

async function timesheetDeliveryReceiptEndpoint(request, env, origin = '') {
  if (!env.DB) throw Object.assign(new Error('Receipt service is unavailable'), { status: 503, publicMessage: 'Receipt service is unavailable' });
  const configuredKey = String(env.TIMESHEET_DELIVERY_CALLBACK_KEY || '');
  if (configuredKey.length < 32 || configuredKey.length > 500) {
    throw Object.assign(new Error('Receipt service is unavailable'), { status: 503, publicMessage: 'Receipt service is unavailable' });
  }
  const suppliedKey = request.headers.get('X-GMT-Delivery-Key') || '';
  if (suppliedKey.length > 500 || !constantTimeEqual(suppliedKey, configuredKey)) {
    throw Object.assign(new Error('Not authorised'), { status: 401, publicMessage: 'Not authorised' });
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    throw Object.assign(new Error('JSON content type required'), { status: 415 });
  }
  const body = parseTimesheetReceipt(await readBoundedJson(request, MAX_TIMESHEET_RECEIPT_BYTES));
  const target = await env.DB.prepare(`SELECT r.record_id FROM records r
    JOIN dispatch_queue q ON q.record_id = r.record_id
    WHERE r.record_id = ? AND r.kind = 'timesheets' AND r.action = 'pay_month_correction'
      AND r.status <> 'Deleted'`).bind(body.recordId).first();
  if (!target) throw Object.assign(new Error('Timesheet correction not found'), { status: 404 });

  if (body.event === 'workbook_verified' || body.event === 'flow_completed') {
    const priorEvents = await env.DB.prepare(`SELECT event_type FROM timesheet_delivery_receipts
      WHERE record_id = ? AND flow_run_id = ? AND event_type IN ('flow_started', 'workbook_verified')`)
      .bind(body.recordId, body.flowRunId).all();
    const eventTypes = new Set((priorEvents.results || []).map((row) => row.event_type));
    if (!eventTypes.has('flow_started') || (body.event === 'flow_completed' && !eventTypes.has('workbook_verified'))) {
      throw Object.assign(new Error('Receipt events are out of order'), { status: 409 });
    }
  }

  if (body.event === 'workbook_verified') {
    const expectedRows = await expectedCorrectionRows(env, body.recordId);
    const actualRows = body.evidence.verifiedRows;
    const expectedKeys = expectedRows.map((entry) => `${entry.recordId}\0${entry.date}`).sort();
    const actualKeys = actualRows.map((entry) => `${entry.recordId}\0${entry.date}`).sort();
    if (!expectedRows.length || expectedKeys.length !== actualKeys.length ||
        expectedKeys.some((key, index) => key !== actualKeys[index]) ||
        body.evidence.created + body.evidence.updated + body.evidence.unchanged !== expectedRows.length) {
      throw Object.assign(new Error('Workbook verification does not match the correction source'), { status: 409 });
    }
    body.evidence.verifiedRows = expectedRows;
  }

  const evidenceJson = JSON.stringify(body.evidence);
  if (evidenceJson.length > 32_768) throw Object.assign(new Error('Receipt evidence is too large'), { status: 413 });
  const priorRun = await env.DB.prepare(`SELECT run_started_at FROM timesheet_delivery_receipts
    WHERE record_id = ? AND flow_run_id = ? LIMIT 1`).bind(body.recordId, body.flowRunId).first();
  if (priorRun && priorRun.run_started_at !== body.runStartedAt) {
    throw Object.assign(new Error('Receipt run start time conflict'), { status: 409 });
  }
  if (body.event === 'flow_failed' || body.event === 'flow_completed') {
    const opposite = body.event === 'flow_failed' ? 'flow_completed' : 'flow_failed';
    const terminal = await env.DB.prepare(`SELECT receipt_id FROM timesheet_delivery_receipts
      WHERE record_id = ? AND flow_run_id = ? AND event_type = ? LIMIT 1`)
      .bind(body.recordId, body.flowRunId, opposite).first();
    if (terminal) throw Object.assign(new Error('Receipt terminal event conflict'), { status: 409 });
  }

  const existing = await env.DB.prepare(`SELECT run_started_at, evidence_json FROM timesheet_delivery_receipts
    WHERE record_id = ? AND flow_run_id = ? AND event_type = ? LIMIT 1`)
    .bind(body.recordId, body.flowRunId, body.event).first();
  if (existing) {
    if (existing.run_started_at !== body.runStartedAt || existing.evidence_json !== evidenceJson) {
      throw Object.assign(new Error('Conflicting duplicate receipt'), { status: 409 });
    }
    return json({ accepted: true }, 200, origin);
  }

  const terminalEvent = await env.DB.prepare(`SELECT event_type FROM timesheet_delivery_receipts
    WHERE record_id = ? AND flow_run_id = ? AND event_type IN ('flow_completed', 'flow_failed') LIMIT 1`)
    .bind(body.recordId, body.flowRunId).first();
  if (terminalEvent) throw Object.assign(new Error('Receipt run is already terminal'), { status: 409 });

  const receivedAt = now();
  try {
    await env.DB.prepare(`INSERT INTO timesheet_delivery_receipts
      (record_id, flow_run_id, run_started_at, event_type, received_at, evidence_json)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM records r JOIN dispatch_queue q ON q.record_id = r.record_id
        WHERE r.record_id = ? AND r.kind = 'timesheets' AND r.action = 'pay_month_correction' AND r.status <> 'Deleted'
      )
      ON CONFLICT(record_id, flow_run_id, event_type) DO NOTHING`)
      .bind(body.recordId, body.flowRunId, body.runStartedAt, body.event, receivedAt, evidenceJson, body.recordId).run();
  } catch (error) {
    if (/timesheet receipt (?:run start time|terminal event) conflict/i.test(String(error && error.message || ''))) {
      throw Object.assign(new Error('Conflicting receipt event'), { status: 409 });
    }
    throw error;
  }
  const stored = await env.DB.prepare(`SELECT run_started_at, evidence_json FROM timesheet_delivery_receipts
    WHERE record_id = ? AND flow_run_id = ? AND event_type = ? LIMIT 1`)
    .bind(body.recordId, body.flowRunId, body.event).first();
  if (!stored) throw Object.assign(new Error('Timesheet correction not found'), { status: 404 });
  if (stored.run_started_at !== body.runStartedAt || stored.evidence_json !== evidenceJson) {
    throw Object.assign(new Error('Conflicting duplicate receipt'), { status: 409 });
  }
  return json({ accepted: true }, 200, origin);
}

async function adminQueueStatus(env, identity) {
  if (!identity?.isAdmin) throw Object.assign(new Error('Correction queue status is restricted to Accounts'), { status: 403 });
  const result = await env.DB.prepare('SELECT q.record_id, q.status, q.attempts, q.queued_at, q.last_sent_at AS sent_at, q.updated_at, q.last_error AS error, r.employee_name, r.owner_upn, r.record_date, r.payload_json FROM dispatch_queue q JOIN records r ON r.record_id = q.record_id WHERE r.status <> \'Deleted\' ORDER BY q.updated_at DESC, q.record_id ASC LIMIT 200').all();
  const rows = result.results || [];
  const receiptResult = await env.DB.prepare(`WITH queued_records AS (
      SELECT q.record_id FROM dispatch_queue q JOIN records r ON r.record_id = q.record_id
      WHERE r.status <> 'Deleted' ORDER BY q.updated_at DESC, q.record_id ASC LIMIT 200
    ), run_candidates AS (
      SELECT receipt.record_id, receipt.flow_run_id, receipt.run_started_at,
        MAX(receipt.received_at) AS last_received_at
      FROM timesheet_delivery_receipts receipt
      JOIN queued_records queued ON queued.record_id = receipt.record_id
      GROUP BY receipt.record_id, receipt.flow_run_id, receipt.run_started_at
    ), ranked_runs AS (
      SELECT record_id, flow_run_id, run_started_at,
        ROW_NUMBER() OVER (PARTITION BY record_id
          ORDER BY run_started_at DESC, last_received_at DESC, flow_run_id DESC) AS run_rank
      FROM run_candidates
    )
    SELECT receipt.record_id, receipt.flow_run_id, receipt.run_started_at,
      receipt.event_type, receipt.received_at, receipt.evidence_json
    FROM timesheet_delivery_receipts receipt
    JOIN ranked_runs latest ON latest.record_id = receipt.record_id
      AND latest.flow_run_id = receipt.flow_run_id
      AND latest.run_started_at = receipt.run_started_at
    WHERE latest.run_rank = 1
    ORDER BY receipt.record_id, receipt.received_at, receipt.receipt_id`).all();
  const latestRuns = new Map();
  (receiptResult.results || []).forEach((receipt) => {
    let run = latestRuns.get(receipt.record_id);
    if (!run) {
      run = { flowRunId: text(receipt.flow_run_id, '', 240), runStartedAt: text(receipt.run_started_at, '', 40), events: {} };
      latestRuns.set(receipt.record_id, run);
    }
    let evidence = {};
    try {
      evidence = JSON.parse(String(receipt.evidence_json || '{}'));
    } catch (_) {
      evidence = {};
    }
    const event = text(receipt.event_type, '', 40);
    const receivedAt = text(receipt.received_at, '', 80);
    if (event === 'flow_started' || event === 'flow_completed') {
      run.events[event] = { receivedAt };
    } else if (event === 'flow_failed') {
      run.events[event] = {
        receivedAt,
        stage: text(evidence.stage, '', 40),
        safeError: text(evidence.safeError, '', 600)
      };
    } else if (event === 'workbook_verified') {
      run.events[event] = {
        receivedAt,
        created: Number(evidence.created || 0),
        updated: Number(evidence.updated || 0),
        unchanged: Number(evidence.unchanged || 0),
        verifiedRowCount: Array.isArray(evidence.verifiedRows) ? evidence.verifiedRows.length : 0
      };
    }
  });
  const counts = { queued: 0, sending: 0, failed: 0, sent: 0, skipped: 0 };
  const records = rows.map((row) => {
    const state = text(row.status, 'unknown', 40).toLowerCase();
    if (Object.hasOwn(counts, state)) counts[state] += 1;
    const payload = payloadObject(row);
    const dates = Array.isArray(payload.rows) ? payload.rows.map((entry) => text(entry?.date, '', 10)).filter(Boolean) : [];
    if (!dates.length && Array.isArray(payload.deletedDays)) dates.push(...payload.deletedDays.map((date) => text(date, '', 10)).filter(Boolean));
    if (!dates.length && row.record_date) dates.push(text(row.record_date, '', 10));
    return {
      recordId: text(row.record_id, '', MAX_RECORD_ID),
      employeeName: text(row.employee_name || row.owner_upn, 'Timesheet correction', 240),
      date: dates.join(', '),
      status: state,
      attempts: Number(row.attempts || 0),
      queuedAt: text(row.queued_at, '', 80),
      sentAt: text(row.sent_at, '', 80),
      updatedAt: text(row.updated_at, '', 80),
      error: text(row.error, '', 1000),
      deliveryReceipt: latestRuns.get(row.record_id) || null
    };
  });
  const endpointConfigured = Boolean(dispatchEndpoint(env));
  return {
    providerStatus: !endpointConfigured ? 'not-configured' : (env.PAY_MONTH_REPLAY_READY === 'true' ? 'ready' : 'awaiting-workbook-route'),
    counts,
    records,
    truncated: rows.length === 200
  };
}

function requireXeroAdmin(identity) {
  if (!identity?.isXeroAdmin) throw Object.assign(new Error('Xero access is restricted to approved Accounts users'), { status: 403 });
}

function requireEstimateArchiveAccess(identity) {
  if (!identity?.isAdmin) throw Object.assign(new Error('Estimate archive access is restricted to portal administrators'), { status: 403 });
}

async function adminUsersEndpoint(request, env, identity, origin) {
  if (!identity?.isAdmin) throw Object.assign(new Error('User management is restricted to portal administrators'), { status: 403 });
  if (request.method === 'GET') {
    const result = await env.DB.prepare(`SELECT owner_oid, owner_upn, display_name, role, created_at, updated_at
      FROM portal_access_assignments ORDER BY owner_upn, role`).all();
    const names = new Map(staffDirectory(env).map((entry) => [entry.upn, entry.name]));
    const configured = [];
    for (const [role, variable] of [['admin', 'ADMIN_UPNS'], ['admin', 'ADDITIONAL_ADMIN_UPNS'], ['submissions', 'SUBMISSIONS_ADMIN_UPNS'], ['hr', 'HR_ADMIN_UPNS'], ['timesheets', 'TIMESHEET_VIEWER_UPNS'], ['xero', 'XERO_ADMIN_UPNS'], ['operations', 'OPERATIONS_ADMIN_UPNS'], ['job-card', 'JOB_CARD_ADMIN_UPNS'], ['offsite-duty-manager', 'OFFSITE_DUTY_MANAGER_UPNS']]) {
      for (const upn of csvSet(env[variable])) configured.push({ owner_upn: upn, display_name: names.get(upn) || upn, role, updated_at: 'Worker configuration', managed: false });
    }
    if (csvSet(env.ADMIN_GROUP_IDS).size) configured.push({ owner_upn: 'Configured Entra group', display_name: 'GMT portal administrator group', role: 'admin', updated_at: 'Entra group configuration', managed: false });
    return json({ users: result.results || [], configured, allowedRoles: ['hr', 'xero', 'operations', 'job-card'] }, 200, origin || '');
  }
  const body = await readJson(request);
  const upn = text(body.upn, '', 254).toLowerCase();
  const oid = text(body.oid, '', 80).toLowerCase();
  const name = text(body.name, '', 160);
  const role = text(body.role, '', 40);
  const action = text(body.action, 'grant', 20);
  if (!/^[^\s@]+@gmt-services\.co\.uk$/.test(upn) || !/^[0-9a-f-]{16,80}$/.test(oid)) {
    throw Object.assign(new Error('Enter the exact GMT sign-in address and Microsoft Entra object ID'), { status: 400 });
  }
  if (!['hr', 'xero', 'operations', 'job-card'].includes(role)) throw Object.assign(new Error('This role cannot be assigned here'), { status: 400 });
  if (!['grant', 'revoke'].includes(action)) throw Object.assign(new Error('Choose grant or revoke'), { status: 400 });
  const timestamp = now();
  const auditId = randomBase64Url(18);
  const statement = action === 'grant'
    ? env.DB.prepare(`INSERT INTO portal_access_assignments (owner_oid, owner_upn, display_name, role, created_by_oid, created_by_upn, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_oid, role) DO UPDATE SET owner_upn=excluded.owner_upn,
      display_name=excluded.display_name, updated_at=excluded.updated_at`).bind(oid, upn, name, role, identity.oid, identity.upn, timestamp, timestamp)
    : env.DB.prepare('DELETE FROM portal_access_assignments WHERE owner_oid = ? AND owner_upn = ? AND role = ?').bind(oid, upn, role);
  await env.DB.batch([statement, env.DB.prepare(`INSERT INTO portal_access_audit
    (audit_id, actor_oid, actor_upn, target_oid, target_upn, role, action, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(auditId, identity.oid, identity.upn, oid, upn, role, action, timestamp)]);
  const current = await env.DB.prepare(`SELECT owner_oid, owner_upn, display_name, role, created_at, updated_at
    FROM portal_access_assignments WHERE owner_oid = ? AND owner_upn = ? ORDER BY role`).bind(oid, upn).all();
  return json({ ok: true, user: current.results || [] }, 200, origin || '');
}

async function payMonthStartsEndpoint(request, env, identity, origin) {
  const payPeriods = await loadPayPeriods(env);
  const today = londonDateKey();
  const currentMonthKey = payPeriods.payMonthKeyForDate(today);
  const currentPeriod = payPeriods.periodForMonth(currentMonthKey);
  const nextMonthKey = currentPeriod ? payPeriods.payMonthKeyForDate(currentPeriod.nextStart) : '';
  const nextPeriod = payPeriods.periodForMonth(nextMonthKey);
  const settings = () => ({
    startDates: payPeriods.getStartDates(),
    canManage: identity.canManagePayMonthStarts === true,
    currentMonthKey,
    currentStart: currentPeriod && currentPeriod.start || '',
    nextMonthKey,
    nextStart: nextPeriod && nextPeriod.start || ''
  });

  if (request.method === 'GET') return json(settings(), 200, origin || '');
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, origin || '');
  if (!identity.canManagePayMonthStarts) throw Object.assign(new Error('Pay-month start changes are restricted to approved Accounts users'), { status: 403 });

  const body = await readJson(request);
  const monthKey = text(body.monthKey, '', 7);
  const startDate = text(body.startDate, '', 10);
  const expectedOldStart = text(body.expectedOldStart, '', 10);
  if (![currentMonthKey, nextMonthKey].includes(monthKey)) throw Object.assign(new Error('Choose the current or next pay month'), { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !payPeriods.periodForDate(startDate)) throw Object.assign(new Error('Choose a valid calendar date'), { status: 400 });
  const oldPeriod = payPeriods.periodForMonth(monthKey);
  if (!oldPeriod || oldPeriod.start !== expectedOldStart) throw Object.assign(new Error('This pay-month boundary changed since you opened the calendar. Reload and review it again.'), { status: 409 });
  const previousMonthKey = payPeriods.previousPayMonthKey(monthKey);
  const previousPeriod = payPeriods.periodForMonth(previousMonthKey);
  const lowerBound = previousPeriod && previousPeriod.start || '';
  const upperBound = monthKey === currentMonthKey
    ? (nextPeriod && nextPeriod.start || oldPeriod.nextStart)
    : (nextPeriod && nextPeriod.nextStart || oldPeriod.nextStart);
  if ((lowerBound && startDate <= lowerBound) || (upperBound && startDate >= upperBound)) {
    throw Object.assign(new Error(`Choose a date after ${lowerBound || 'the previous pay-month start'} and before ${upperBound || 'the following pay-month start'}`), { status: 400 });
  }
  if (monthKey === currentMonthKey && startDate > today) throw Object.assign(new Error('The current pay-month start cannot be in the future'), { status: 400 });
  if (monthKey === nextMonthKey && startDate <= today) throw Object.assign(new Error('The next pay-month start must be in the future'), { status: 400 });
  const proposedStarts = { ...payPeriods.getStartDates(), [monthKey]: startDate };
  const proposedPeriods = defaultPayPeriods().createPayPeriods(proposedStarts);
  if (proposedPeriods.payMonthKeyForDate(today) !== currentMonthKey
      || proposedPeriods.payMonthKeyForDate(startDate) !== monthKey
      || proposedPeriods.periodForDate(startDate)?.start !== startDate) {
    throw Object.assign(new Error('That date would move the active pay-month window. Choose another date within the current or next pay-month range.'), { status: 400 });
  }
  if (startDate === oldPeriod.start) return json({ ok: true, changed: false, ...settings() }, 200, origin || '');

  const timestamp = now();
  const auditId = randomBase64Url(18);
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO pay_month_start_settings (month_key, start_date, actor_oid, actor_upn, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(month_key) DO UPDATE SET start_date=excluded.start_date, actor_oid=excluded.actor_oid,
        actor_upn=excluded.actor_upn, updated_at=excluded.updated_at
      WHERE pay_month_start_settings.start_date = ?`)
      .bind(monthKey, startDate, identity.oid, identity.upn, timestamp, expectedOldStart),
    env.DB.prepare(`INSERT INTO pay_month_start_audit (audit_id, actor_oid, actor_upn, month_key, old_start_date, new_start_date, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ? FROM pay_month_start_settings
      WHERE month_key = ? AND start_date = ? AND updated_at = ? AND actor_oid = ? AND actor_upn = ?`)
      .bind(auditId, identity.oid, identity.upn, monthKey, oldPeriod.start, startDate, timestamp,
        monthKey, startDate, timestamp, identity.oid, identity.upn)
  ]);
  if (!(results[0] && results[0].meta && results[0].meta.changes > 0)) {
    throw Object.assign(new Error('This pay-month boundary changed while you were saving. Reload and review it again.'), { status: 409 });
  }
  const updatedPeriods = await loadPayPeriods(env);
  const updatedCurrentMonthKey = updatedPeriods.payMonthKeyForDate(today);
  const updatedCurrentPeriod = updatedPeriods.periodForMonth(updatedCurrentMonthKey);
  const updatedNextMonthKey = updatedCurrentPeriod ? updatedPeriods.payMonthKeyForDate(updatedCurrentPeriod.nextStart) : '';
  const updatedNextPeriod = updatedPeriods.periodForMonth(updatedNextMonthKey);
  return json({
    ok: true,
    changed: true,
    startDates: updatedPeriods.getStartDates(),
    canManage: true,
    currentMonthKey: updatedCurrentMonthKey,
    currentStart: updatedCurrentPeriod && updatedCurrentPeriod.start || '',
    nextMonthKey: updatedNextMonthKey,
    nextStart: updatedNextPeriod && updatedNextPeriod.start || ''
  }, 200, origin || '');
}

function xeroRedirectResponse(returnUrl, result, reason = '', tenantName = '') {
  const target = new URL(returnUrl || XERO_DEFAULT_RETURN_URL);
  target.searchParams.set('xero', result);
  if (reason) target.searchParams.set('xero_reason', reason);
  if (tenantName) target.searchParams.set('xero_tenant', tenantName);
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.href,
      'Set-Cookie': xeroStateCookie('', 0),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    }
  });
}

async function startXeroConnection(request, env, identity, origin) {
  requireXeroAdmin(identity);
  const settings = xeroSettings(env);
  if (!settings.configured) return json({ error: 'Xero is not configured on the portal service' }, 503, origin || '');
  const state = randomBase64Url(32);
  const createdAt = now();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await env.DB.prepare('DELETE FROM xero_oauth_states WHERE expires_at <= ? OR consumed_at IS NOT NULL').bind(createdAt).run();
  await env.DB.prepare(`INSERT INTO xero_oauth_states (state_hash, owner_oid, owner_upn, return_url, created_at, expires_at, consumed_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL)`).bind(await sha256Base64Url(state), identity.oid, identity.upn, settings.returnUrl, createdAt, expiresAt).run();
  const authorization = new URL(settings.authUrl);
  authorization.searchParams.set('response_type', 'code');
  authorization.searchParams.set('client_id', settings.clientId);
  authorization.searchParams.set('redirect_uri', settings.redirectUri);
  authorization.searchParams.set('scope', settings.scopes);
  authorization.searchParams.set('state', state);
  return json({ ok: true, authorization_url: authorization.href, expires_at: expiresAt }, 200, origin || '', { 'Set-Cookie': xeroStateCookie(state) });
}

async function completeXeroConnection(request, env) {
  const settings = xeroSettings(env);
  const url = new URL(request.url);
  const state = text(url.searchParams.get('state'), '', 500);
  const cookieState = xeroCookieState(request);
  const configuredReturn = settings.returnUrl;
  if (!settings.configured) return xeroRedirectResponse(configuredReturn, 'error', 'not-configured');
  if (url.searchParams.get('error')) return xeroRedirectResponse(configuredReturn, 'error', 'authorisation-denied');
  // Safari may omit the cross-site cookie on the return from Xero. The random
  // state is also stored hashed, expires, and is consumed once below, so the
  // cookie is an additional mismatch check rather than a required credential.
  if (!xeroOAuthStateMatches(state, cookieState)) return xeroRedirectResponse(configuredReturn, 'error', 'invalid-state');
  const stateHash = await sha256Base64Url(state);
  const stateRow = await env.DB.prepare(`SELECT state_hash, owner_oid, owner_upn, return_url
    FROM xero_oauth_states WHERE state_hash = ? AND consumed_at IS NULL AND expires_at > ?`).bind(stateHash, now()).first();
  if (!stateRow) return xeroRedirectResponse(configuredReturn, 'error', 'expired-state');
  await env.DB.prepare('UPDATE xero_oauth_states SET consumed_at = ? WHERE state_hash = ? AND consumed_at IS NULL').bind(now(), stateHash).run();
  const code = text(url.searchParams.get('code'), '', 4000);
  if (!code) return xeroRedirectResponse(stateRow.return_url || configuredReturn, 'error', 'missing-code');

  const tokenResponse = await fetch(settings.tokenUrl, {
    method: 'POST',
    headers: { Authorization: xeroBasicAuth(settings), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: settings.redirectUri })
  });
  const tokenText = await tokenResponse.text();
  let tokenBody = null;
  try { tokenBody = tokenText ? JSON.parse(tokenText) : null; } catch (_) {}
  if (!tokenResponse.ok || !tokenBody?.access_token || !tokenBody?.refresh_token) return xeroRedirectResponse(stateRow.return_url || configuredReturn, 'error', 'token-exchange');

  const connectionsResponse = await fetch(`${settings.apiUrl}/connections`, { headers: xeroApiHeaders(tokenBody.access_token) });
  const connectionsText = await connectionsResponse.text();
  let connections = null;
  try { connections = connectionsText ? JSON.parse(connectionsText) : null; } catch (_) {}
  if (!connectionsResponse.ok || !Array.isArray(connections) || !connections.length) return xeroRedirectResponse(stateRow.return_url || configuredReturn, 'error', 'no-tenant');

  const timestamp = now();
  let storedConnections = 0;
  for (const connection of connections.slice(0, 25)) {
    const tenantId = text(connection?.tenantId, '', 160);
    const connectionId = text(connection?.id || connection?.connectionId, '', 160);
    if (!tenantId || !connectionId) continue;
    const encrypted = await encryptXeroSecret(tokenBody.refresh_token, settings);
    await env.DB.prepare(`INSERT INTO xero_connections
      (tenant_id, connection_id, tenant_name, tenant_type, scopes, refresh_token_ciphertext, refresh_token_iv,
       connected_by_oid, connected_by_upn, connected_at, updated_at, last_error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(tenant_id) DO UPDATE SET connection_id = excluded.connection_id,
       tenant_name = excluded.tenant_name, tenant_type = excluded.tenant_type, scopes = excluded.scopes,
       refresh_token_ciphertext = excluded.refresh_token_ciphertext, refresh_token_iv = excluded.refresh_token_iv,
       connected_by_oid = excluded.connected_by_oid, connected_by_upn = excluded.connected_by_upn,
       connected_at = excluded.connected_at, updated_at = excluded.updated_at, last_error = NULL`).bind(
      tenantId,
      connectionId,
      text(connection?.tenantName, 'Xero organisation', 500),
      text(connection?.tenantType, 'ORGANISATION', 80),
      text(tokenBody.scope || settings.scopes, settings.scopes, 1000),
      encrypted.ciphertext,
      encrypted.iv,
      stateRow.owner_oid,
      stateRow.owner_upn,
      timestamp,
      timestamp
    ).run();
    storedConnections += 1;
  }
  if (!storedConnections) return xeroRedirectResponse(stateRow.return_url || configuredReturn, 'error', 'no-tenant');
  const first = connections.find((connection) => text(connection?.tenantId, '', 160));
  return xeroRedirectResponse(stateRow.return_url || configuredReturn, 'connected', '', text(first?.tenantName, '', 500));
}

async function xeroConnectionRows(env) {
  const result = await env.DB.prepare('SELECT * FROM xero_connections ORDER BY tenant_name').all();
  return result.results || [];
}

async function xeroStatus(env, identity, origin, fetchImpl = fetch, verify = true) {
  requireXeroAdmin(identity);
  const settings = xeroSettings(env);
  const connections = await xeroConnectionRows(env);
  const checkedAt = now();
  const healthConnections = [];
  const refreshResults = new Map();
  for (const connection of connections) {
    let refreshHealth = 'not_configured';
    let identityStatus = 'unverified';
    let tenantName = text(connection.tenant_name, 'Xero organisation', 500);
    let healthError = '';
    let lastError = text(connection.last_error, '', 1000);

    if (!verify) {
      refreshHealth = 'unverified';
    } else if (settings.configured) {
      try {
        const savedRefreshToken = await decryptXeroSecret(connection.refresh_token_ciphertext, connection.refresh_token_iv, settings);
        let refreshResult = refreshResults.get(savedRefreshToken);
        if (!refreshResult) {
          try {
            refreshResult = { token: await refreshXeroAccessToken(env, connection, fetchImpl) };
          } catch (error) {
            refreshResult = { error };
          }
          refreshResults.set(savedRefreshToken, refreshResult);
        }
        if (refreshResult.error) throw refreshResult.error;
        const token = refreshResult.token;
        lastError = '';
        const response = await fetchImpl(`${settings.apiUrl}/connections`, { headers: xeroApiHeaders(token.accessToken) });
        if (!response.ok) {
          refreshHealth = 'unavailable';
          healthError = response.status >= 500
            ? 'Xero tenant verification is temporarily unavailable.'
            : 'Xero could not verify the saved organisation. Retry the check or reconnect if the problem continues.';
        } else {
          let liveConnections = null;
          try { liveConnections = await response.json(); } catch (_) {}
          if (!Array.isArray(liveConnections)) {
            refreshHealth = 'unavailable';
            healthError = 'Xero returned an invalid tenant verification response.';
          } else {
            refreshHealth = 'healthy';
            const matched = liveConnections.find((item) =>
              text(item?.tenantId, '', 160) === connection.tenant_id &&
              text(item?.id || item?.connectionId, '', 160) === connection.connection_id
            );
            if (matched) {
              identityStatus = 'verified';
              tenantName = text(matched.tenantName, tenantName, 500);
            } else {
              identityStatus = 'mismatch';
              healthError = 'The active Xero connection does not match the saved tenant identity. Reconnect Xero to restore the Accounts mapping.';
            }
          }
        }
      } catch (error) {
        const reconnectRequired = error?.code === 'XERO_REAUTH_REQUIRED';
        refreshHealth = reconnectRequired ? 'reconnect_required' : 'unavailable';
        healthError = text(error?.publicMessage, reconnectRequired
          ? 'Xero authorisation expired. Reconnect Xero to restore invoice access.'
          : 'Xero could not verify its authorisation right now.', 500);
        if (reconnectRequired) lastError = healthError;
      }
    } else {
      healthError = 'Xero is not fully configured on the portal service.';
    }

    healthConnections.push({
      tenant_id: connection.tenant_id,
      connection_id: connection.connection_id,
      tenant_name: tenantName,
      tenant_type: connection.tenant_type,
      scopes: String(connection.scopes || '').split(/\s+/).filter(Boolean),
      connected_by_upn: connection.connected_by_upn,
      connected_at: connection.connected_at,
      updated_at: connection.updated_at,
      last_error: lastError,
      refresh_health: refreshHealth,
      identity_status: identityStatus,
      checked_at: checkedAt,
      health_error: healthError
    });
  }
  return json({
    configured: settings.configured,
    scopes: settings.scopes.split(/\s+/).filter(Boolean),
    redirect_uri: settings.redirectUri || '',
    checked_at: checkedAt,
    connections: healthConnections
  }, 200, origin || '');
}

async function refreshXeroAccessToken(env, connection, fetchImpl = fetch) {
  const settings = xeroSettings(env);
  if (!settings.configured) throw Object.assign(new Error('Xero is not configured on the portal service'), { status: 503 });
  let currentConnection = connection;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const refreshToken = await decryptXeroSecret(currentConnection.refresh_token_ciphertext, currentConnection.refresh_token_iv, settings);
    const tokenHash = await sha256Base64Url(refreshToken);
    const leaseId = crypto.randomUUID();
    await acquireXeroRefreshLock(env, tokenHash, leaseId);
    try {
      const latestConnection = await env.DB.prepare('SELECT * FROM xero_connections WHERE tenant_id = ?').bind(currentConnection.tenant_id).first();
      if (!latestConnection) throw Object.assign(new Error('The requested Xero organisation is not connected'), { status: 404 });
      const latestRefreshToken = await decryptXeroSecret(latestConnection.refresh_token_ciphertext, latestConnection.refresh_token_iv, settings);
      if (latestRefreshToken !== refreshToken) {
        currentConnection = latestConnection;
        continue;
      }
      return await refreshXeroAccessTokenLocked(env, latestConnection, settings, refreshToken, tokenHash, leaseId, fetchImpl);
    } finally {
      try {
        await env.DB.prepare('DELETE FROM xero_refresh_locks WHERE token_hash = ? AND lease_id = ?').bind(tokenHash, leaseId).run();
      } catch (_) {
        // An expired lease can be reclaimed by the next request.
      }
    }
  }
  throw Object.assign(new Error('Xero authorisation is being refreshed. Retry shortly.'), {
    status: 503,
    code: 'XERO_REFRESH_BUSY',
    publicMessage: 'Xero authorisation is being refreshed. Retry shortly.'
  });
}

async function acquireXeroRefreshLock(env, tokenHash, leaseId) {
  const startedAt = Date.now();
  const leaseDurationMs = 120_000;
  while (Date.now() - startedAt < 10_000) {
    const timestamp = Date.now();
    const result = await env.DB.prepare(`INSERT INTO xero_refresh_locks (token_hash, lease_id, lease_expires_at)
      VALUES (?, ?, ?)
      ON CONFLICT(token_hash) DO UPDATE SET lease_id = excluded.lease_id, lease_expires_at = excluded.lease_expires_at
      WHERE xero_refresh_locks.lease_expires_at <= ?`).bind(tokenHash, leaseId, timestamp + leaseDurationMs, timestamp).run();
    if (Number(result?.meta?.changes || 0) === 1) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Object.assign(new Error('Xero authorisation is being refreshed. Retry shortly.'), {
    status: 503,
    code: 'XERO_REFRESH_BUSY',
    publicMessage: 'Xero authorisation is being refreshed. Retry shortly.'
  });
}

async function refreshXeroAccessTokenLocked(env, connection, settings, refreshToken, tokenHash, leaseId, fetchImpl) {
  const savedConnections = await xeroConnectionRows(env);
  const sharedConnections = [];
  for (const savedConnection of savedConnections) {
    try {
      const savedToken = await decryptXeroSecret(savedConnection.refresh_token_ciphertext, savedConnection.refresh_token_iv, settings);
      if (savedToken === refreshToken) sharedConnections.push(savedConnection);
    } catch (_) {
      // A separately damaged tenant token must not block a valid tenant refresh.
    }
  }
  if (!sharedConnections.some((item) => item.tenant_id === connection.tenant_id)) sharedConnections.push(connection);
  const response = await fetchImpl(settings.tokenUrl, {
    method: 'POST',
    headers: { Authorization: xeroBasicAuth(settings), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    signal: AbortSignal.timeout(30_000)
  });
  const responseText = await response.text();
  let body = null;
  try { body = responseText ? JSON.parse(responseText) : null; } catch (_) {}
  if (!response.ok || !body?.access_token || !text(body?.refresh_token, '', 5000)) {
    const message = xeroErrorMessage(body, `Xero token refresh failed (${response.status})`);
    await env.DB.prepare('UPDATE xero_connections SET last_error = ?, updated_at = ? WHERE tenant_id = ?').bind(message, now(), connection.tenant_id).run();
    const invalidGrant = String(body?.error || '').toLowerCase() === 'invalid_grant' || /consum|invalid.grant|refresh token/i.test(String(body?.error_description || body?.message || ''));
    throw Object.assign(new Error(message), {
      status: 503,
      code: invalidGrant ? 'XERO_REAUTH_REQUIRED' : 'XERO_REFRESH_FAILED',
      publicMessage: invalidGrant
        ? 'Xero authorisation expired or its refresh token was already used. Reconnect Xero to restore invoice access.'
        : 'Xero could not refresh its authorisation. Retry shortly or reconnect Xero to restore invoice access.'
    });
  }
  const nextRefreshToken = text(body.refresh_token, '', 5000);
  const encrypted = await encryptXeroSecret(nextRefreshToken, settings);
  const updatedAt = now();
  const scopes = text(body.scope || connection.scopes, connection.scopes || settings.scopes, 1000);
  const statements = [];
  for (const sharedConnection of sharedConnections) {
    statements.push(env.DB.prepare(`UPDATE xero_connections SET refresh_token_ciphertext = ?, refresh_token_iv = ?, scopes = ?,
      updated_at = ?, last_error = NULL WHERE tenant_id = ? AND refresh_token_ciphertext = ? AND refresh_token_iv = ?`).bind(
      encrypted.ciphertext,
      encrypted.iv,
      scopes,
      updatedAt,
      sharedConnection.tenant_id,
      sharedConnection.refresh_token_ciphertext,
      sharedConnection.refresh_token_iv
    ));
    // D1 batch rolls the token-row updates back together if any compare-and-swap
    // misses. The NOT NULL constraint makes a missed update abort the batch.
    statements.push(env.DB.prepare(`UPDATE xero_refresh_locks
      SET lease_expires_at = CASE WHEN changes() = 1 AND lease_id = ? THEN lease_expires_at ELSE NULL END
      WHERE token_hash = ? AND lease_id = ?`).bind(leaseId, tokenHash, leaseId));
    if (sharedConnection.tenant_id === connection.tenant_id) {
      connection.refresh_token_ciphertext = encrypted.ciphertext;
      connection.refresh_token_iv = encrypted.iv;
    }
  }
  await env.DB.batch(statements);
  return { accessToken: body.access_token, expiresAt: xeroTokenExpiry(body.expires_in) };
}

async function selectXeroConnection(env, tenantId = '') {
  const requested = text(tenantId, '', 160);
  const result = requested
    ? await env.DB.prepare('SELECT * FROM xero_connections WHERE tenant_id = ?').bind(requested).first()
    : await env.DB.prepare('SELECT * FROM xero_connections ORDER BY updated_at DESC LIMIT 2').all();
  if (requested) {
    if (!result) throw Object.assign(new Error('The requested Xero organisation is not connected'), { status: 404 });
    return result;
  }
  const rows = result.results || [];
  if (!rows.length) throw Object.assign(new Error('No Xero organisation is connected'), { status: 404 });
  if (rows.length > 1) throw Object.assign(new Error('Choose a Xero organisation before looking up an invoice'), { status: 409 });
  return rows[0];
}

async function lookupXeroInvoice(env, tenantId, invoiceNumber) {
  const settings = xeroSettings(env);
  const connection = await selectXeroConnection(env, tenantId);
  const token = await refreshXeroAccessToken(env, connection);
  const escaped = String(invoiceNumber || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const where = `InvoiceNumber="${escaped}"`;
  const endpoint = `${settings.apiUrl}/api.xro/2.0/Invoices?where=${encodeURIComponent(where)}`;
  const response = await fetch(endpoint, { headers: xeroApiHeaders(token.accessToken, connection.tenant_id) });
  const responseText = await response.text();
  let body = null;
  try { body = responseText ? JSON.parse(responseText) : null; } catch (_) {}
  if (!response.ok) throw Object.assign(new Error(xeroErrorMessage(body, `Xero invoice lookup failed (${response.status})`)), { status: 502 });
  const invoices = Array.isArray(body?.Invoices) ? body.Invoices : [];
  return {
    tenant: { tenant_id: connection.tenant_id, tenant_name: connection.tenant_name },
    invoice: invoices[0] ? xeroInvoiceProjection(invoices[0]) : null,
    invoices: invoices.slice(0, 20).map(xeroInvoiceProjection),
    refreshed_at: now()
  };
}

async function lookupXeroInvoiceEndpoint(request, env, identity, origin) {
  requireXeroAdmin(identity);
  const body = await readJson(request);
  const invoiceNumber = text(body.invoiceNumber || body.invoice_number, '', 255);
  if (!invoiceNumber) return json({ error: 'Invoice number is required' }, 400, origin || '');
  return json(await lookupXeroInvoice(env, body.tenantId || body.tenant_id, invoiceNumber), 200, origin || '');
}

async function listXeroInvoices(env, tenantId = '', options = {}) {
  const connection = await selectXeroConnection(env, tenantId);
  const requestedLimit = Number(options.limit ?? 50);
  const maxLimit = options.live === true && options.cacheRun ? 500 : 100;
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.trunc(requestedLimit), 1), maxLimit) : 50;
  const page = Number(options.page ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 1000) {
    throw Object.assign(new Error('Invoice page must be an integer between 1 and 1000'), { status: 400 });
  }
  const status = text(options.status, '', 40);
  const cachePath = xeroInvoiceArchivePagePath(connection.tenant_id, page, limit, status);
  if (options.archiveOnly === true) {
    const cached = await readXeroInvoiceArchivePage(env, connection, page, limit, status);
    return {tenant:{tenant_id:connection.tenant_id,tenant_name:connection.tenant_name},invoices:cached ? cached.invoices : [],page,page_size:limit,pagination:{page_limit:1000,has_more:!!cached && cached.invoices.length===limit},refreshed_at:cached?.cached_at || '',archive:{source:'sharepoint',stored:!!cached,missing:!cached,cached_at:cached?.cached_at || ''}};
  }
  if (options.refresh !== true && options.live !== true) {
    const cached = await readXeroInvoiceArchivePage(env, connection, page, limit, status);
    if (cached) {
      return {
        tenant: { tenant_id: connection.tenant_id, tenant_name: connection.tenant_name },
        invoices: cached.invoices,
        page,
        page_size: limit,
        pagination: { page_limit: 1000, has_more: cached.invoices.length === limit },
        refreshed_at: cached.cached_at,
        archive: { source: 'sharepoint', stored: true, cached_at: cached.cached_at }
      };
    }
  }

  const settings = xeroSettings(env);
  const token = await refreshXeroAccessToken(env, connection);
  const params = new URLSearchParams({ page: String(page), pageSize: String(limit) });
  if (options.cacheRun) { params.set('order', 'InvoiceId ASC'); if (limit === 500) params.set('summaryOnly','true'); }
  if (status) params.set('where', `Status=="${status.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
  const endpoint = `${settings.apiUrl}/api.xro/2.0/Invoices?${params.toString()}`;
  const response = await fetch(endpoint, { headers: xeroApiHeaders(token.accessToken, connection.tenant_id) });
  const responseText = await response.text();
  let body = null;
  try { body = responseText ? JSON.parse(responseText) : null; } catch (_) {}
  if (!response.ok) {
    const code = Number(response.status);
    console.warn('Xero invoice list request failed', {upstreamStatus:code});
    const retryAfter = Number(response.headers.get('retry-after'));
    const wait = Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 86400 ? retryAfter : 0;
    const detail = code === 429 ? 'Xero has temporarily rate-limited invoice requests.' + (wait ? ` Retry after ${wait} seconds.` : '') : code === 401 || code === 403 ? 'Xero rejected access to invoices.' : code >= 500 ? 'Xero is temporarily unavailable.' : 'Xero rejected the invoice request.';
    throw Object.assign(new Error(xeroErrorMessage(body, `Xero invoice list failed (${code})`)), {status:code === 429 ? 429 : 502,retryAfter:wait,publicMessage:`${detail} (Xero HTTP ${code})`});
  }
  if (!Array.isArray(body?.Invoices)) {
    throw Object.assign(new Error('Xero invoice list returned an invalid response'), { status: 502 });
  }
  const invoices = body.Invoices;
  let hasMore = invoices.length >= limit;
  if (options.cacheRun && limit === 500) {
    const paging=body.pagination || body.Pagination;
    if (paging) {
      const actualPage=Number(paging.page), actualSize=Number(paging.pageSize), pageCount=Number(paging.pageCount);
      if (!Number.isInteger(actualPage) || actualPage!==page || !Number.isInteger(actualSize) || actualSize<1 || actualSize>500 || !Number.isInteger(pageCount) || pageCount<0 || (pageCount<page && invoices.length>0) || invoices.length>actualSize || (pageCount>page && invoices.length!==actualSize)) throw Object.assign(new Error('Xero invoice pagination metadata is inconsistent'),{status:502,publicMessage:'Xero returned incomplete invoice pagination. Please retry.'});
      hasMore=page<pageCount;
    } else {
      if (invoices.length>limit) throw Object.assign(new Error('Xero returned an oversized invoice page'),{status:502});
      hasMore=invoices.length===limit;
    }
  }
  const cachedAt = now();
  let stored = false;
  try {
    if (options.live !== true) await writeXeroInvoiceArchivePage(env, cachePath, {
      schema_version: 1,
      tenant_id: connection.tenant_id,
      page,
      page_size: limit,
      status,
      cached_at: cachedAt,
      invoices: invoices.slice(0, limit).map(xeroInvoiceProjection)
    });
    stored = options.live !== true;
  } catch (_) {
    // Keep the Accounts register usable when SharePoint is temporarily
    // unavailable, while making it clear that this page is not archived yet.
  }
  const projection = invoices.slice(0, limit).map(xeroInvoiceProjection);
  const result = {
    tenant: { tenant_id: connection.tenant_id, tenant_name: connection.tenant_name },
    invoices: projection, page, page_size: limit,
    pagination: { page_limit: 1000, has_more: hasMore },
    refreshed_at: cachedAt, archive: { source: 'xero', stored, cached_at: stored ? cachedAt : '' }
  };
  if (options.cacheRun) {
    if (options.live !== true || status || ![100,500].includes(limit) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.cacheRun)) throw Object.assign(new Error('Invalid snapshot capture'),{status:400});
    const proof = {run:options.cacheRun,tenant_id:connection.tenant_id,page,has_more:result.pagination.has_more,invoices:projection,captured_at:cachedAt};
    proof.signature = await signPage(await receivablesProofKey(settings),proof);
    result.cache_proof = proof;
  }
  return result;
}

function xeroInvoiceArchivePagePath(tenantId, page, pageSize, status = '') {
  const tenant = archiveFilename(text(tenantId, '', 160));
  const filter = archiveFilename(text(status, 'all', 40).toLowerCase());
  return `Invoices/Xero/${tenant}/page-${page}-${pageSize}-${filter}.json`;
}

async function readXeroInvoiceArchivePage(env, connection, page, pageSize, status = '') {
  const path = `/root:/${encodeDrivePath(xeroInvoiceArchivePagePath(connection.tenant_id, page, pageSize, status))}:/content`;
  const response = await graphSharePointRequest(env, path, { headers: { accept: 'application/json' } });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error('SharePoint invoice archive could not be read'), { status: 503 });
  let archived;
  try { archived = await response.json(); } catch (_) {
    throw Object.assign(new Error('SharePoint invoice archive page is invalid'), { status: 503 });
  }
  if (archived?.schema_version !== 1 || archived.tenant_id !== connection.tenant_id ||
      Number(archived.page) !== page || Number(archived.page_size) !== pageSize ||
      String(archived.status || '') !== status || !Array.isArray(archived.invoices) || !archived.cached_at) return null;
  return archived;
}

async function writeXeroInvoiceArchivePage(env, path, archived) {
  const folder = path.slice(0, path.lastIndexOf('/'));
  await ensureSharePointFolder(env, folder);
  const response = await graphSharePointRequest(env, `/root:/${encodeDrivePath(path)}:/content`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(archived)
  });
  if (!response.ok) throw Object.assign(new Error('SharePoint invoice archive could not be written'), { status: 503 });
}

async function listXeroInvoicesEndpoint(request, env, identity, origin) {
  requireXeroAdmin(identity);
  const url = new URL(request.url);
  return json(await listXeroInvoices(env, url.searchParams.get('tenantId') || url.searchParams.get('tenant_id') || '', {
    limit: url.searchParams.get('limit') || 50,
    page: url.searchParams.get('page') || 1,
    status: url.searchParams.get('status') || '',
    refresh: url.searchParams.get('refresh') === '1',
    live: url.searchParams.get('live') === '1',
    cacheRun: url.searchParams.get('cacheRun') || '',
    archiveOnly: url.searchParams.get('archiveOnly') === '1'
  }), 200, origin || '');
}

async function readReceivablesSharedSnapshot(env, connection) {
  const pointer = await env.DB.prepare('SELECT snapshot_path, refreshed_at, content_hash, version FROM receivables_cache_snapshots WHERE tenant_id = ?').bind(connection.tenant_id).first();
  if (!pointer) return { version:0, snapshot:null };
  const folder = `Invoices/Xero/${archiveFilename(connection.tenant_id)}/Receivables/`;
  if (!String(pointer.snapshot_path || '').startsWith(folder)) throw Object.assign(new Error('Shared snapshot path is invalid'),{status:503});
  const response = await graphSharePointRequest(env, `/root:/${encodeDrivePath(pointer.snapshot_path)}:/content`, {headers:{accept:'application/json'}});
  if (!response.ok) throw Object.assign(new Error('Shared receivables snapshot is unavailable'),{status:503});
  const payload = await response.text();
  if (await sha256Base64Url(payload) !== pointer.content_hash) throw Object.assign(new Error('Shared receivables snapshot failed its integrity check'),{status:503});
  let data; try { data = JSON.parse(payload); } catch (_) { throw Object.assign(new Error('Shared receivables snapshot is invalid'),{status:503}); }
  if (data?.schema_version !== 1 || data.tenant_id !== connection.tenant_id || !data.complete || !Number.isFinite(Date.parse(data.refreshed_at)) || !Number.isFinite(Date.parse(data.older_paid_as_of)) || data.refreshed_at !== pointer.refreshed_at) throw Object.assign(new Error('Shared receivables snapshot is invalid'),{status:503});
  try { validateSnapshotRows(data.invoices); } catch (_) { throw Object.assign(new Error('Shared receivables snapshot is invalid'),{status:503}); }
  return {version:Number(pointer.version), snapshot:data};
}
async function publishReceivablesSharedSnapshot(env, connection, snapshot, version) {
  const folder = `Invoices/Xero/${archiveFilename(connection.tenant_id)}/Receivables`;
  const path = `${folder}/snapshot-${crypto.randomUUID()}.json`;
  const payload = JSON.stringify(snapshot);
  if (new TextEncoder().encode(payload).length > 8_000_000) throw Object.assign(new Error('Receivables snapshot exceeds the safe size limit'),{status:413});
  await ensureSharePointFolder(env, folder);
  const response = await graphSharePointRequest(env, `/root:/${encodeDrivePath(path)}:/content`, {method:'PUT',headers:{'content-type':'application/json',accept:'application/json'},body:payload});
  if (!response.ok) throw Object.assign(new Error('Shared receivables snapshot could not be saved'),{status:503});
  const nextVersion = await publishPointer(env.DB, connection.tenant_id, path, snapshot.refreshed_at, await sha256Base64Url(payload), version);
  return {version:nextVersion,snapshot};
}
async function readReceivablesXeroPage(settings, token, connection, cutoff, scope, page, ids) {
  const pageSize = scope === 'ids' ? 100 : 500;
  const params = new URLSearchParams({page:String(page),pageSize:String(pageSize),order:'InvoiceId ASC',summaryOnly:'true'});
  if (scope === 'recent' || scope === 'older_open') {
    const [year,month,day] = cutoff.split('-').map(Number), date = `DateTime(${year},${month},${day})`;
    params.set('where', scope === 'recent' ? `Type=="ACCREC" && Date>=${date}` : `Type=="ACCREC" && Date<${date} && Status=="AUTHORISED"`);
  } else if (scope === 'ids') {
    if (!Array.isArray(ids) || !ids.length || ids.some(id=>!/^[0-9a-f-]{36}$/i.test(id))) throw new Error('Invalid historical invoice ID');
    params.set('IDs',ids.join(','));
  } else if (scope !== 'baseline') throw new Error('Invalid Xero refresh scope');
  const response = await fetch(`${settings.apiUrl}/api.xro/2.0/Invoices?${params}`,{headers:xeroApiHeaders(token.accessToken,connection.tenant_id)});
  if (response.status === 429) {
    const retryAfter=Number(response.headers.get('retry-after'));
    const wait=Number.isInteger(retryAfter) && retryAfter>0 && retryAfter<=86400 ? retryAfter : 0;
    const message='Xero has temporarily rate-limited invoice requests.' + (wait ? ` Retry after ${wait} seconds.` : '');
    throw Object.assign(new Error(message),{status:429,retryAfter:wait,publicMessage:message});
  }
  let data; try { data = await response.json(); } catch (_) { throw new Error('Xero returned an invalid invoice page'); }
  if (!response.ok || !Array.isArray(data?.Invoices)) throw new Error(xeroErrorMessage(data,`Xero invoice refresh failed (${response.status})`));
  const paging = data.pagination || data.Pagination;
  if (!paging) {
    if (data.Invoices.length > pageSize) throw new Error('Xero returned an oversized invoice page');
    return {invoices:data.Invoices.map(xeroInvoiceProjection),has_more:data.Invoices.length===pageSize};
  }
  const actualPage = Number(paging.page), actualSize = Number(paging.pageSize), pageCount = Number(paging.pageCount);
  if (!Number.isInteger(actualPage) || actualPage !== page || !Number.isInteger(actualSize) || actualSize < 1 || actualSize > pageSize || !Number.isInteger(pageCount) || pageCount < 0 || (pageCount < page && data.Invoices.length > 0) || data.Invoices.length > actualSize || (pageCount > page && data.Invoices.length !== actualSize)) throw new Error('Xero invoice pagination metadata is inconsistent');
  return {invoices:data.Invoices.map(xeroInvoiceProjection),has_more:page < pageCount,page_count:pageCount};
}
function receivablesRefreshError(error) {
  if (error?.status === 429) return error;
  const detail = String(error?.message || '');
  const message = /safe limit/i.test(detail)
    ? 'The Xero refresh exceeds the safe page limit. The previous shared snapshot is preserved.'
    : /changed during|page count changed/i.test(detail)
      ? 'Xero invoices changed while being checked. The previous shared snapshot is preserved; retry shortly.'
      : 'Xero could not provide a complete consistent refresh. The previous shared snapshot is preserved.';
  return Object.assign(new Error(message), {status:503,publicMessage:message});
}
async function sharedReceivablesEndpoint(request, env, identity, origin) {
  requireXeroAdmin(identity);
  const url = new URL(request.url);
  if (request.method === 'GET') {
    const connection = await selectXeroConnection(env,url.searchParams.get('tenantId') || '');
    return json({...await readReceivablesSharedSnapshot(env,connection),archive_only_supported:true},200,origin || '');
  }
  const body = await readBoundedJson(request, 9_000_000);
  if (typeof body.tenant_id !== 'string' || !body.tenant_id) throw Object.assign(new Error('Xero organisation is required'),{status:400});
  const connection = await selectXeroConnection(env,body.tenant_id);
  const current = await readReceivablesSharedSnapshot(env,connection);
  if (body.mode === 'baseline') {
    if (current.snapshot) throw Object.assign(new Error('A shared snapshot already exists; refresh it instead'),{status:409});
    const settings = xeroSettings(env), key = await receivablesProofKey(settings);
    const invoices = await verifyPages(key,body.pages,connection.tenant_id);
    const token = await refreshXeroAccessToken(env,connection);
    try { await checkBaselineFromXero(invoices, page => readReceivablesXeroPage(settings,token,connection,'','baseline',page)); }
    catch (error) { throw receivablesRefreshError(error); }
    const timestamp = body.pages[0].captured_at;
    return json(await publishReceivablesSharedSnapshot(env,connection,{schema_version:1,complete:true,tenant_id:connection.tenant_id,tenant_name:connection.tenant_name,refreshed_at:timestamp,older_paid_as_of:timestamp,cutoff:fiveYearCutoff(timestamp),invoices},0),200,origin || '');
  }
  if (body.mode !== 'refresh' || !current.snapshot) throw Object.assign(new Error('A complete shared snapshot is required before refreshing'),{status:400});
  const settings = xeroSettings(env), token = await refreshXeroAccessToken(env,connection), timestamp = now(), cutoff = fiveYearCutoff(timestamp);
  let invoices;
  try { invoices = await refreshFromXero({baseline:current.snapshot.invoices,cutoff,fetchPage:(scope,page,ids) => readReceivablesXeroPage(settings,token,connection,cutoff,scope,page,ids)}); }
  catch (error) { throw receivablesRefreshError(error); }
  const snapshot = {schema_version:1,complete:true,tenant_id:connection.tenant_id,tenant_name:connection.tenant_name,refreshed_at:timestamp,older_paid_as_of:current.snapshot.older_paid_as_of,cutoff,invoices};
  return json(await publishReceivablesSharedSnapshot(env,connection,snapshot,current.version),200,origin || '');
}

function xeroInvoiceApiBase(settings) {
  return `${settings.apiUrl}/api.xro/2.0`;
}

async function xeroAccountingRequest(env, connection, path, options = {}) {
  const settings = xeroSettings(env);
  const token = await (options.tokenProvider ? options.tokenProvider(env,connection) : refreshXeroAccessToken(env, connection, options.fetchImpl || fetch));
  const response = await (options.fetchImpl || fetch)(`${xeroInvoiceApiBase(settings)}${path}`, {
    method: options.method || 'GET',
    headers: { ...xeroApiHeaders(token.accessToken, connection.tenant_id), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {})
  });
  const raw = await response.text();
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch (_) {}
  const invoice = body?.Invoices?.[0];
  const validation = Array.isArray(invoice?.ValidationErrors) ? invoice.ValidationErrors.map((item) => text(item?.Message, '', 250)).filter(Boolean).join('; ') : '';
  if (response.status === 429 && options.propagateRateLimit) {
    const seconds=Number(response.headers.get('retry-after'));
    throw Object.assign(new Error('Xero has temporarily rate-limited requests.'),{status:429,retryAfter:Number.isInteger(seconds) && seconds>0 && seconds<=86400 ? seconds : 0});
  }
  if (!response.ok || validation || body?.Status === 'ERROR') {
    throw Object.assign(new Error(xeroErrorMessage(body, validation || `Xero request failed (${response.status})`)), { status: response.status === 401 ? 502 : 422 });
  }
  return body;
}

async function getXeroInvoice(env, tenantId, invoiceId, options = {}) {
  const connection = await selectXeroConnection(env, tenantId);
  const body = await xeroAccountingRequest(env, connection, `/Invoices/${encodeURIComponent(invoiceId)}`, options);
  const invoice = body?.Invoices?.[0];
  if (!invoice?.InvoiceID) throw Object.assign(new Error('Invoice not found in the selected Xero organisation'), { status: 404 });
  return { connection, invoice };
}

async function receivablesReconciliationEndpoint(request, env, identity, invoiceId, origin) {
  requireXeroAdmin(identity);
  const connection = await selectXeroConnection(env, new URL(request.url).searchParams.get('tenantId') || '');
  const followups = await listFollowups(env.DB, connection.tenant_id);
  if (!followups.some(f => f.invoice_id === invoiceId && String(f.status || '').trim().toLowerCase() === 'paid')) throw Object.assign(new Error('Invoice is not marked paid for follow-up'), {status:404});
  const scopes = new Set(String(connection.scopes || '').split(/\s+/).filter(Boolean));
  const canReadPayments = ['accounting.payments.read', 'accounting.payments', 'accounting.transactions.read', 'accounting.transactions'].some(scope => scopes.has(scope));
  const result = await readInvoiceReconciliation(invoiceId, path => {
    if (path.startsWith('/Payments/') && !canReadPayments) {
      throw Object.assign(new Error('Xero payment access is required. Ask an administrator to reconnect Xero with read-only payment access.'), {status: 403});
    }
    return xeroAccountingRequest(env,connection,path,{propagateRateLimit:true});
  });
  return json({invoice_id:invoiceId, invoice:xeroInvoiceProjection(result.invoice), state:result.state, checked_at:now()},200,origin || '');
}

function xeroLinkedRecordDisplay(row, payload) {
  let candidates = {};
  let confirmed = {};
  try { candidates = JSON.parse(row.candidates_json || '{}'); } catch (_) {}
  try { confirmed = JSON.parse(row.confirmed_json || '{}'); } catch (_) {}
  const candidateFields = payload.candidateFields && typeof payload.candidateFields === 'object' ? payload.candidateFields : {};
  const confirmedFields = payload.confirmedFields && typeof payload.confirmedFields === 'object' ? payload.confirmedFields : {};
  const title = payload.estimateNumber || payload.number || payload.jobReference || payload.reference ||
    confirmed.cardNumber || confirmedFields.cardNumber || candidates.cardNumber || candidateFields.cardNumber ||
    (row.source_file ? `${row.source_file} · page ${row.source_page || ''}` : row.record_id);
  const customer = payload.company || payload.client || payload.customerName || confirmed.customer ||
    confirmedFields.customer || candidates.customer || candidateFields.customer || '';
  return {
    title: text(title, '', 255), customer: text(customer, '', 240),
    is_candidate: row.kind === 'job-cards' && row.archive_review_state !== 'confirmed' &&
      Boolean(candidates.cardNumber || candidateFields.cardNumber)
  };
}

async function xeroInvoiceRecords(request, env, identity, origin) {
  requireXeroAdmin(identity);
  const url = new URL(request.url);
  const query = text(url.searchParams.get('q'), '', 200).toLowerCase();
  const requestedLimit = Number(url.searchParams.get('limit') || 100);
  const requestedOffset = Number(url.searchParams.get('offset') || 0);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || !Number.isSafeInteger(requestedOffset) || requestedOffset < 0 || requestedOffset > 1000000) {
    throw Object.assign(new Error('Record lookup pagination is invalid'), { status: 400 });
  }
  const limit = Math.min(requestedLimit, 100);
  const offset = requestedOffset;
  const search = query ? ` AND (
      instr(lower(r.record_id), ?) > 0 OR
      instr(lower(COALESCE(r.payload_json, '')), ?) > 0 OR
      instr(lower(COALESCE(a.candidates_json, '')), ?) > 0 OR
      instr(lower(COALESCE(a.confirmed_json, '')), ?) > 0 OR
      instr(lower(COALESCE(a.ocr_text, '')), ?) > 0 OR
      instr(lower(COALESCE(a.source_file, '')), ?) > 0
    )` : '';
  const values = query ? [query, query, query, query, query, query, limit + 1, offset] : [limit + 1, offset];
  const result = await env.DB.prepare(`SELECT r.record_id, r.kind, r.status, r.employee_name, r.record_date, r.payload_json,
      a.candidates_json, a.confirmed_json, a.review_state AS archive_review_state,
      a.source_file, a.source_page, a.ocr_text
    FROM records r LEFT JOIN job_card_archive a ON a.record_id=r.record_id
    WHERE r.kind IN ('estimates', 'job-cards') AND r.status <> 'Deleted'${search}
    ORDER BY r.updated_at DESC, r.record_id ASC LIMIT ? OFFSET ?`).bind(...values).all();
  const rows = result.results || [];
  const hasMore = rows.length > limit;
  return json({ records: rows.slice(0, limit).map((row) => {
    const payload = payloadObject(row);
    const display = xeroLinkedRecordDisplay(row, payload);
    return {
      record_id: text(row.record_id, '', MAX_RECORD_ID),
      kind: row.kind,
      title: display.title,
      customer: display.customer,
      is_candidate: display.is_candidate,
      date: text(row.record_date, '', 10),
      total: Number.isFinite(Number(payload.total)) ? Number(payload.total) : null
    };
  }), pagination: { has_more: hasMore, next_offset: hasMore ? offset + limit : null } }, 200, origin || '');
}

async function persistExactInvoiceJobCardLinks(env, connection, invoice, identity) {
  const reference = correlationToken(invoice?.Reference);
  const invoiceId = text(invoice?.InvoiceID, '', 180);
  if (!reference || !invoiceId) return;
  // Only reviewed jobReference/reference fields qualify. OCR candidates such
  // as cardNumber are deliberately excluded until Accounts confirms them.
  const result = await env.DB.prepare(`SELECT record_id, kind, payload_json FROM records
    WHERE kind = 'job-cards' AND status <> 'Deleted' AND (
      lower(trim(record_id)) = ? OR
      lower(trim(CASE WHEN json_valid(payload_json) THEN COALESCE(json_extract(payload_json, '$.jobReference'), '') ELSE '' END)) = ? OR
      lower(trim(CASE WHEN json_valid(payload_json) THEN COALESCE(json_extract(payload_json, '$.job_reference'), '') ELSE '' END)) = ? OR
      lower(trim(CASE WHEN json_valid(payload_json) THEN COALESCE(json_extract(payload_json, '$.reference'), '') ELSE '' END)) = ?
    )`).bind(reference, reference, reference, reference).all();
  const rows = result.results || [];
  if (rows.length !== 1) return;
  const record = rows[0];
  await storeXeroInvoiceLinks(env, connection, invoiceId, [{ record_id: record.record_id, kind: 'job-cards' }], identity);

  const messageIds = new Set();
  const matchingEmails = await env.DB.prepare(`SELECT id FROM archive_messages
    WHERE source_kind = 'email' AND lower(trim(reference)) = ?`).bind(reference).all();
  for (const message of matchingEmails.results || []) messageIds.add(message.id);
  const linkedEmails = await env.DB.prepare(`SELECT message_id FROM archive_associations
    WHERE target_kind = 'job-card' AND target_id = ? AND state = 'confirmed'`).bind(record.record_id).all();
  for (const message of linkedEmails.results || []) messageIds.add(message.message_id);
  for (const messageId of messageIds) {
    await upsertEstimateAssociation(env, messageId, {
      target_kind: 'invoice', target_id: invoiceId,
      target_reference: text(invoice.InvoiceNumber || invoiceId, '', 500),
      relationship: 'billed-as', confidence: 1, state: 'confirmed',
      provenance_kind: 'exact-reference',
      evidence: { field: 'xero_reference', value: text(invoice.Reference, '', 500), job_card_id: record.record_id, rule: 'job-card-reference' }
    }, identity.upn);
  }
}

async function xeroInvoiceDetailEndpoint(request, env, identity, origin, invoiceId) {
  requireXeroAdmin(identity);
  const url = new URL(request.url);
  const result = await getXeroInvoice(env, url.searchParams.get('tenantId') || '', invoiceId);
  await persistExactInvoiceJobCardLinks(env, result.connection, result.invoice, identity);
  // Keep the link lookup independent from the records projection. Older
  // installations can have the link table populated before every records
  // column is present, and a failed join would make the whole invoice detail
  // panel unavailable. The small follow-up lookup is bounded by the number of
  // links on this invoice and preserves the same enriched response shape.
  const links = await env.DB.prepare(`SELECT record_id, record_kind, linked_by_upn, linked_at
    FROM xero_invoice_links WHERE tenant_id = ? AND invoice_id = ? ORDER BY linked_at DESC`).bind(result.connection.tenant_id, invoiceId).all();
  const linkedRecords = new Map();
  for (const link of links.results || []) {
    const record = await env.DB.prepare(`SELECT r.status AS record_status, r.record_date, r.payload_json,
        a.candidates_json, a.confirmed_json, a.review_state AS archive_review_state,
        a.source_file, a.source_page
      FROM records r LEFT JOIN job_card_archive a ON a.record_id=r.record_id
      WHERE r.record_id = ?`).bind(link.record_id).first();
    linkedRecords.set(link.record_id, record || {});
  }
  const audit = await env.DB.prepare(`SELECT action, before_status, after_status, actor_upn, occurred_at FROM xero_invoice_audit
    WHERE tenant_id = ? AND invoice_id = ? ORDER BY occurred_at DESC LIMIT 20`).bind(result.connection.tenant_id, invoiceId).all();
  const invoice = result.invoice;
  // Correlate the invoice against the canonical estimate index as well as
  // explicit links. The index is deliberately best-effort here so an older
  // deployment without migration 0007 can still open invoice details.
  let estimateCorrelation = { matches: [], candidates: [], explanation: 'Estimate index unavailable' };
  let estimateRows = [];
  try {
    estimateRows = await listEstimateIndex(env, identity, { limit: 500 });
    estimateCorrelation = correlateEstimateRecords(estimateRows, xeroInvoiceProjection(invoice), []);
  } catch (_) {}
  const indexedById = new Map(estimateRows.map((row) => [row.canonical_id, row]));
  // Persist only exact, unique references. Customer-name-only correlations are
  // returned as review candidates and never become confirmed links.
  for (const match of estimateCorrelation.matches) {
    if (!['estimate-number', 'estimate-number-alias', 'reference'].includes(match.rule)) continue;
    const estimate = indexedById.get(match.canonical_id);
    if (!estimate) continue;
    const sourceMessages = new Map();
    if (estimate.internet_message_id) {
      const source = await env.DB.prepare(`SELECT id, conversation_id FROM archive_messages
        WHERE internet_message_id = ? LIMIT 1`).bind(String(estimate.internet_message_id).toLowerCase()).first();
      if (source) sourceMessages.set(source.id, { ...source, provenance: 'exact-reference' });
    }
    for (const source of estimate.mail_sources || []) {
      if (!source.mailbox || !source.outlook_message_id) continue;
      const archived = await env.DB.prepare(`SELECT id, conversation_id FROM archive_messages
        WHERE mailbox = ? AND source_message_id = ? LIMIT 1`).bind(source.mailbox, source.outlook_message_id).first();
      if (archived) sourceMessages.set(archived.id, { ...archived, provenance: 'exact-reference' });
    }
    for (const archived of sourceMessages.values()) {
      await upsertEstimateAssociation(env, archived.id, {
        target_kind: 'invoice', target_id: invoiceId,
        target_reference: text(invoice.InvoiceNumber || invoiceId, '', 500),
        relationship: 'billed-as', confidence: 1, state: 'confirmed',
        provenance_kind: 'exact-reference',
        evidence: { estimate_canonical_id: estimate.canonical_id, rule: match.rule, invoice_reference: text(invoice.Reference, '', 500) }
      }, identity.upn);
      if (archived.conversation_id) {
        const conversation = await env.DB.prepare(`SELECT id FROM archive_messages
          WHERE conversation_id = ? AND source_kind = 'email'`).bind(archived.conversation_id).all();
        for (const message of conversation.results || []) {
          await upsertEstimateAssociation(env, message.id, {
            target_kind: 'invoice', target_id: invoiceId,
            target_reference: text(invoice.InvoiceNumber || invoiceId, '', 500),
            relationship: 'same-conversation', confidence: 1, state: 'confirmed',
            provenance_kind: 'conversation-id',
            evidence: { estimate_canonical_id: estimate.canonical_id, source_message_id: archived.id, conversation_id: archived.conversation_id }
          }, identity.upn);
        }
      }
    }
  }
  const relatedEstimates = estimateCorrelation.matches.map((match) => {
    const row = indexedById.get(match.canonical_id) || {};
    return {
      canonical_id: text(row.canonical_id, '', 200),
      estimate_number: text(row.estimate_number, '', 160),
      client: text(row.client, '', 500),
      estimate_date: text(row.estimate_date, '', 80),
      reference: text(row.reference, '', 500),
      source: text(row.source, '', 40),
      correlation_rule: text(match.rule, '', 80),
      outlook_url: httpUrl(row.outlook_url, 2000),
      sharepoint_url: httpUrl(row.sharepoint_url, 2000),
      attachment_url: httpUrl(row.attachment_url, 2000),
      history_url: row.canonical_id ? `../tools/estimates.html?record=${encodeURIComponent(row.canonical_id)}` : ''
    };
  });
  const emailThreads = estimateRows
    .filter((row) => estimateCorrelation.matches.some((match) => match.canonical_id === row.canonical_id) || estimateCorrelation.candidates.some((candidate) => candidate.canonical_id === row.canonical_id))
    .map((row) => ({
      canonical_id: text(row.canonical_id, '', 200),
      subject: text(row.estimate_number || row.reference || 'Estimate email', '', 255),
      message_id: text(row.outlook_message_id, '', 255),
      outlook_url: httpUrl(row.outlook_url, 2000),
      attachment_url: httpUrl(row.attachment_url, 2000),
      match_status: estimateCorrelation.matches.some((match) => match.canonical_id === row.canonical_id) ? 'matched' : 'candidate'
    }));
  const relatedJobCards = (links.results || []).filter((link) => link.record_kind === 'job-cards').map((link) => {
    const record = linkedRecords.get(link.record_id) || {};
    const display = xeroLinkedRecordDisplay({ ...record, kind: 'job-cards', record_id: link.record_id }, payloadObject(record));
    return {
      record_id: text(link.record_id, '', MAX_RECORD_ID), record_title: display.title,
      customer: display.customer, is_candidate: display.is_candidate,
      linked_by_upn: text(link.linked_by_upn, '', 320),
      linked_at: text(link.linked_at, '', 80),
      history_url: `../jobs/?record=${encodeURIComponent(link.record_id)}`
    };
  });
  return json({
    invoice: xeroInvoiceProjection(invoice),
    line_items: (invoice.LineItems || []).map((line) => ({ description: text(line.Description, '', 4000), quantity: Number(line.Quantity) || 0, unit_amount: Number(line.UnitAmount) || 0, account_code: text(line.AccountCode, '', 40), tax_type: text(line.TaxType, '', 80) })),
    contact_id: text(invoice.Contact?.ContactID, '', 100),
    reference: text(invoice.Reference, '', 255),
    line_amount_types: text(invoice.LineAmountTypes, 'Exclusive', 20),
    links: (links.results || []).map((link) => {
      const record = linkedRecords.get(link.record_id) || {};
      const payload = payloadObject(record);
      const kind = link.record_kind === 'estimates' ? 'estimate' : 'job-card';
      const display = xeroLinkedRecordDisplay({ ...record, kind: link.record_kind, record_id: link.record_id }, payload);
      return {
        record_id: text(link.record_id, '', MAX_RECORD_ID),
        record_kind: link.record_kind,
        record_title: display.title,
        customer: display.customer || text(payload.client_company || payload.clientCompany, '', 240),
        is_candidate: display.is_candidate,
        record_date: text(record.record_date || payload.date || payload.estimateDate || payload.estimate_date || payload.plannedDate || payload.planned_date, '', 40),
        record_status: text(record.record_status, '', 80),
        email_url: text(payload.jobEmailUrl || payload.job_email_url || payload.emailUrl || payload.email_url, '', 2000),
        email_message_id: text(payload.jobEmailMessageId || payload.job_email_message_id || payload.emailMessageId || payload.email_message_id, '', 255),
        history_url: kind === 'estimate' ? `../tools/estimates.html?record=${encodeURIComponent(link.record_id)}` : `../jobs/?record=${encodeURIComponent(link.record_id)}`,
        linked_by_upn: text(link.linked_by_upn, '', 320),
        linked_at: text(link.linked_at, '', 80)
      };
    }),
    related_estimates: relatedEstimates,
    related_job_cards: relatedJobCards,
    email_threads: emailThreads,
    correlation: estimateCorrelation,
    audit: audit.results || [],
    policy: xeroInvoiceMutationPolicy(invoice)
  }, 200, origin || '');
}

async function xeroInvoiceLinksEndpoint(request, env, identity, origin, invoiceId) {
  requireXeroAdmin(identity);
  const url = new URL(request.url);
  const current = await getXeroInvoice(env, url.searchParams.get('tenantId') || '', invoiceId);
  const links = await env.DB.prepare(`SELECT record_id, record_kind, linked_by_upn, linked_at
    FROM xero_invoice_links WHERE tenant_id = ? AND invoice_id = ? ORDER BY linked_at DESC`)
    .bind(current.connection.tenant_id, invoiceId).all();
  const audit = await env.DB.prepare(`SELECT action, before_status, after_status, actor_upn, occurred_at
    FROM xero_invoice_audit WHERE tenant_id = ? AND invoice_id = ? ORDER BY occurred_at DESC LIMIT 20`)
    .bind(current.connection.tenant_id, invoiceId).all();
  return json({
    invoice: xeroInvoiceProjection(current.invoice),
    links: links.results || [],
    audit: audit.results || []
  }, 200, origin || '');
}

async function recordInvoiceLinksEndpoint(request, env, identity, origin, kind, recordId) {
  if (!['estimates', 'job-cards'].includes(kind)) return json({ error: 'Invoice links are available for estimates and job cards only' }, 400, origin || '');
  const record = await env.DB.prepare('SELECT record_id, kind, status FROM records WHERE record_id = ?').bind(recordId).first();
  if (!record) return json({ error: 'Record not found' }, 404, origin || '');
  if (record.kind !== kind) return json({ error: 'Record type does not match the requested link type' }, 400, origin || '');
  if (!canViewRecord(identity, record)) throw Object.assign(new Error('You are not allowed to view this record'), { status: 403 });
  const linked = await env.DB.prepare(`SELECT tenant_id, invoice_id, record_kind, linked_by_upn, linked_at
    FROM xero_invoice_links WHERE record_id = ? AND record_kind = ? ORDER BY linked_at DESC`)
    .bind(recordId, kind).all();
  const invoices = [];
  for (const link of linked.results || []) {
    try {
      const current = await getXeroInvoice(env, link.tenant_id, link.invoice_id);
      invoices.push({ ...xeroInvoiceProjection(current.invoice), linked_by_upn: link.linked_by_upn, linked_at: link.linked_at });
    } catch (_) {
      invoices.push({ invoice_id: link.invoice_id, status: 'UNAVAILABLE', display_status: 'Unavailable', linked_by_upn: link.linked_by_upn, linked_at: link.linked_at });
    }
  }
  return json({ invoices, links: linked.results || [] }, 200, origin || '');
}

async function xeroSetupDataEndpoint(request, env, identity, origin) {
  requireXeroAdmin(identity);
  const url = new URL(request.url);
  const connection = await selectXeroConnection(env, url.searchParams.get('tenantId') || '');
  const settings = xeroSettings(env);
  const contacts = await xeroAccountingRequest(env, connection, '/Contacts?page=1', {});
  const accountsConnection = await selectXeroConnection(env, connection.tenant_id);
  const accounts = await xeroAccountingRequest(env, accountsConnection, '/Accounts', {});
  const taxConnection = await selectXeroConnection(env, connection.tenant_id);
  const taxRates = await xeroAccountingRequest(env, taxConnection, '/TaxRates', {});
  return json({
    contacts: (contacts?.Contacts || []).filter((item) => item.ContactID && item.IsCustomer !== false).map((item) => ({ id: text(item.ContactID, '', 100), name: text(item.Name, '', 500), email: text(item.EmailAddress, '', 320) })),
    accounts: (accounts?.Accounts || []).filter((item) => item.Code && item.Status !== 'ARCHIVED').map((item) => ({ code: text(item.Code, '', 40), name: text(item.Name, '', 500), type: text(item.Type, '', 80), status: text(item.Status, '', 40) })),
    tax_rates: (taxRates?.TaxRates || []).filter((item) => item.TaxType && item.Status !== 'ARCHIVED').map((item) => ({ type: text(item.TaxType, '', 80), name: text(item.Name, '', 160), rate: Number(item.EffectiveRate) || 0 })),
    tenant: { tenant_id: connection.tenant_id, tenant_name: connection.tenant_name },
    api_base: `${settings.apiUrl}/api.xro/2.0`
  }, 200, origin || '');
}

async function validateXeroRecordLinks(env, recordIds) {
  const ids = [...new Set((Array.isArray(recordIds) ? recordIds : []).map((id) => text(id, '', MAX_RECORD_ID)).filter(Boolean))];
  if (ids.length > 20) throw Object.assign(new Error('An invoice can link to at most 20 GMT records'), { status: 400 });
  const records = [];
  for (const id of ids) {
    const row = await env.DB.prepare('SELECT record_id, kind, status FROM records WHERE record_id = ?').bind(id).first();
    if (!row || row.status === 'Deleted' || !['estimates', 'job-cards'].includes(row.kind)) throw Object.assign(new Error('Choose an active estimate or job card to link'), { status: 400 });
    records.push(row);
  }
  return records;
}

async function writeXeroInvoiceAudit(env, connection, invoiceId, action, beforeStatus, afterStatus, identity) {
  await env.DB.prepare(`INSERT INTO xero_invoice_audit (audit_id, tenant_id, invoice_id, action, before_status, after_status, actor_upn, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(randomBase64Url(18), connection.tenant_id, invoiceId, action, beforeStatus || '', afterStatus || '', identity.upn, now()).run();
}

async function storeXeroInvoiceLinks(env, connection, invoiceId, records, identity) {
  for (const record of records) {
    await env.DB.prepare(`INSERT OR IGNORE INTO xero_invoice_links (tenant_id, invoice_id, record_id, record_kind, linked_by_upn, linked_at)
      VALUES (?, ?, ?, ?, ?, ?)`).bind(connection.tenant_id, invoiceId, record.record_id, record.kind, identity.upn, now()).run();
  }
}

async function createXeroInvoice(request, env, identity, origin) {
  requireXeroAdmin(identity);
  const body = await readJson(request);
  const records = await validateXeroRecordLinks(env, body.recordIds || body.record_ids || []);
  const invoiceInput = xeroInvoicePayload(body.invoice || body);
  const connection = await selectXeroConnection(env, body.tenantId || body.tenant_id || '');
  const result = await xeroAccountingRequest(env, connection, '/Invoices', { method: 'POST', body: { Invoices: [invoiceInput] } });
  const invoice = result?.Invoices?.[0];
  if (!invoice?.InvoiceID) throw Object.assign(new Error('Xero did not return the created invoice'), { status: 502 });
  await storeXeroInvoiceLinks(env, connection, invoice.InvoiceID, records, identity);
  await writeXeroInvoiceAudit(env, connection, invoice.InvoiceID, 'created', '', invoice.Status || 'DRAFT', identity);
  return json({ ok: true, invoice: xeroInvoiceProjection(invoice) }, 201, origin || '');
}

async function updateXeroInvoice(request, env, identity, origin, invoiceId) {
  requireXeroAdmin(identity);
  const body = await readJson(request);
  const tenantId = body.tenantId || body.tenant_id || new URL(request.url).searchParams.get('tenantId') || '';
  const current = await getXeroInvoice(env, tenantId, invoiceId);
  const policy = xeroInvoiceMutationPolicy(current.invoice);
  if (!policy.canEdit) return json({ error: 'Only unpaid draft invoices can be edited here. Change authorised invoices in Xero.' }, 409, origin || '');
  const invoiceInput = xeroInvoicePayload(body.invoice || body, invoiceId);
  const records = await validateXeroRecordLinks(env, body.recordIds || body.record_ids || []);
  const result = await xeroAccountingRequest(env, current.connection, '/Invoices', { method: 'POST', body: { Invoices: [invoiceInput] } });
  const invoice = result?.Invoices?.[0];
  if (!invoice?.InvoiceID) throw Object.assign(new Error('Xero did not return the updated invoice'), { status: 502 });
  await env.DB.prepare('DELETE FROM xero_invoice_links WHERE tenant_id = ? AND invoice_id = ?').bind(current.connection.tenant_id, invoiceId).run();
  await storeXeroInvoiceLinks(env, current.connection, invoiceId, records, identity);
  await writeXeroInvoiceAudit(env, current.connection, invoiceId, 'edited', current.invoice.Status || '', invoice.Status || '', identity);
  return json({ ok: true, invoice: xeroInvoiceProjection(invoice) }, 200, origin || '');
}

async function sendXeroInvoice(request, env, identity, origin, invoiceId) {
  requireXeroAdmin(identity);
  const body = await readJson(request);
  const current = await getXeroInvoice(env, body.tenantId || body.tenant_id || '', invoiceId);
  if (!xeroInvoiceMutationPolicy(current.invoice).canSend) return json({ error: 'Only unpaid draft or authorised invoices that have not already been sent can be emailed from here' }, 409, origin || '');
  let beforeStatus = current.invoice.Status || '';
  if (beforeStatus !== 'AUTHORISED') {
    const approved = await xeroAccountingRequest(env, current.connection, '/Invoices', { method: 'POST', body: { Invoices: [{ InvoiceID: invoiceId, Status: 'AUTHORISED' }] } });
    const approvedInvoice = approved?.Invoices?.[0];
    if (!approvedInvoice || approvedInvoice.Status !== 'AUTHORISED') throw Object.assign(new Error('Xero did not authorise this invoice; check its validation errors in Xero'), { status: 422 });
    await writeXeroInvoiceAudit(env, current.connection, invoiceId, 'approved-for-send', beforeStatus, approvedInvoice.Status, identity);
    beforeStatus = approvedInvoice.Status;
  }
  const sendConnection = await selectXeroConnection(env, current.connection.tenant_id);
  const result = await xeroAccountingRequest(env, sendConnection, `/Invoices/${encodeURIComponent(invoiceId)}/Email`, { method: 'POST', body: {} });
  const refreshed = await getXeroInvoice(env, sendConnection.tenant_id, invoiceId);
  await writeXeroInvoiceAudit(env, sendConnection, invoiceId, 'sent', beforeStatus, refreshed.invoice.Status || '', identity);
  return json({ ok: true, result, invoice: xeroInvoiceProjection(refreshed.invoice) }, 200, origin || '');
}

async function deleteXeroInvoice(request, env, identity, origin, invoiceId) {
  requireXeroAdmin(identity);
  const body = await readJson(request);
  const current = await getXeroInvoice(env, body.tenantId || body.tenant_id || '', invoiceId);
  const policy = xeroInvoiceMutationPolicy(current.invoice);
  if (!policy.canDelete) return json({ error: 'Paid, part-paid, voided, or deleted invoices cannot be removed here. Correct those in Xero.' }, 409, origin || '');
  const status = policy.deleteAction === 'void' ? 'VOIDED' : 'DELETED';
  const result = await xeroAccountingRequest(env, current.connection, `/Invoices/${encodeURIComponent(invoiceId)}`, { method: 'POST', body: { InvoiceID: invoiceId, Status: status } });
  const invoice = result?.Invoices?.[0] || { ...current.invoice, Status: status };
  await writeXeroInvoiceAudit(env, current.connection, invoiceId, status === 'VOIDED' ? 'voided' : 'deleted', current.invoice.Status || '', status, identity);
  return json({ ok: true, invoice: xeroInvoiceProjection(invoice) }, 200, origin || '');
}

async function linkXeroInvoice(request, env, identity, origin, invoiceId) {
  requireXeroAdmin(identity);
  const body = await readJson(request);
  const current = await getXeroInvoice(env, body.tenantId || body.tenant_id || '', invoiceId);
  const records = await validateXeroRecordLinks(env, body.recordIds || body.record_ids || (body.recordId ? [body.recordId] : []));
  await env.DB.prepare('DELETE FROM xero_invoice_links WHERE tenant_id = ? AND invoice_id = ?').bind(current.connection.tenant_id, invoiceId).run();
  await storeXeroInvoiceLinks(env, current.connection, invoiceId, records, identity);
  await writeXeroInvoiceAudit(env, current.connection, invoiceId, 'links-updated', current.invoice.Status || '', current.invoice.Status || '', identity);
  return json({ ok: true, linked_count: records.length }, 200, origin || '');
}

async function syncXeroJobCard(request, env, identity, origin, recordId, lookup = lookupXeroInvoice) {
  requireXeroAdmin(identity);
  const existing = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
  if (!existing) return json({ error: 'Record not found' }, 404, origin || '');
  if (existing.kind !== 'job-cards') return json({ error: 'Only job cards can be linked to Xero invoices' }, 400, origin || '');
  if (existing.status === 'Deleted') return json({ error: 'Record has been deleted' }, 410, origin || '');
  const body = await readJson(request);
  const payload = payloadObject(existing);
  const invoiceNumber = text(body.invoiceNumber || body.invoice_number || payload.invoiceNumber, '', 255);
  if (!invoiceNumber) return json({ error: 'Invoice number is required before linking a job card to Xero' }, 400, origin || '');
  const result = await lookup(env, body.tenantId || body.tenant_id, invoiceNumber);
  if (!result.invoice) return json({ error: `No Xero invoice matched ${invoiceNumber}`, tenant: result.tenant }, 404, origin || '');
  if (result.invoices.length !== 1) return json({ error: 'Multiple invoices matched that number. Check the number before linking.' }, 409, origin || '');
  const invoice = result.invoice;
  const mergedPayload = {
    ...payload,
    invoiceNumber,
    xeroReference: invoice.invoice_number || invoice.invoice_id || payload.xeroReference || '',
    xeroInvoiceId: invoice.invoice_id,
    xeroInvoiceStatus: invoice.status,
    xeroInvoiceUrl: invoice.url,
    xeroInvoiceTotal: invoice.total,
    xeroInvoiceAmountDue: invoice.amount_due,
    xeroInvoiceCurrency: invoice.currency,
    xeroLastSyncedAt: result.refreshed_at
  };
  const input = normaliseInput({
    recordId,
    kind: 'job-cards',
    action: existing.action,
    status: existing.status,
    employeeName: existing.employee_name,
    employeeEmail: existing.owner_upn,
    recordDate: existing.record_date,
    submittedAt: existing.submitted_at,
    payload: mergedPayload
  }, { ...identity, name: existing.employee_name }, existing);
  await saveRecord(env, input, identity, existing);
  await storeXeroInvoiceLinks(env, result.tenant, invoice.invoice_id, [existing], identity);
  const updated = await env.DB.prepare(`SELECT r.*, q.status AS dispatch_status, q.attempts AS dispatch_attempts,
      q.queued_at AS dispatch_queued_at, q.last_sent_at AS dispatch_last_sent_at,
      q.last_error AS dispatch_last_error FROM records r LEFT JOIN dispatch_queue q ON q.record_id = r.record_id
      WHERE r.record_id = ?`).bind(recordId).first();
  return json({ ok: true, record: projectRow(updated, true, env), invoice }, 200, origin || '');
}

// D1 is authoritative for portal task IDs. Suppress provider copies of those
// IDs even when the current user cannot see the D1 row; otherwise an older
// unmarked provider copy could reintroduce a private task into all-history.
async function removeShadowedUpstreamTasks(env, records) {
  const items = Array.isArray(records) ? records : [];
  const ids = [...new Set(items.filter(row => canonicalKind(row?.kind || row?.action) === 'tasks')
    .map(row => text(row.source_record_id || row.record_id, '', MAX_RECORD_ID)).filter(Boolean))];
  const localIds = new Set();
  for (let start = 0; start < ids.length; start += 50) {
    const batch = ids.slice(start, start + 50);
    const placeholders = batch.map(() => '?').join(',');
    const result = await env.DB.prepare(`SELECT record_id FROM records WHERE kind = 'tasks' AND record_id IN (${placeholders})`).bind(...batch).all();
    for (const row of result.results || []) localIds.add(row.record_id);
  }
  return items.filter(row => canonicalKind(row?.kind || row?.action) !== 'tasks' || !localIds.has(text(row.source_record_id || row.record_id, '', MAX_RECORD_ID)));
}

async function listRecords(request, env, identity, payPeriods = defaultPayPeriods()) {
  const url = new URL(request.url);
  const sourceProbe = url.searchParams.get('source') === 'sharepoint-check';
  if (sourceProbe && identity.isSubmissionAdmin !== true) throw Object.assign(new Error('History source diagnostics require submission admin access'), { status: 403 });
  const requestedKind = url.searchParams.get('kind') || 'all';
  const kind = requestedKind === 'all' ? '' : canonicalKind(requestedKind);
  if (kind && !ALLOWED_KINDS.has(kind)) throw Object.assign(new Error('Record category is not supported'), { status: 400 });
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 200), 1), 1000);
  const offset = Math.min(Math.max(Number(url.searchParams.get('offset') || 0), 0), 1000000);
  const taskCreatedOrder = kind === 'tasks' && url.searchParams.get('task_order') === 'created';
  const taskAfter = url.searchParams.get('task_after');
  let taskCursor = null;
  if (taskAfter !== null) {
    if (!taskCreatedOrder || offset !== 0) throw Object.assign(new Error('Invalid task history cursor'), { status: 400 });
    try { taskCursor = JSON.parse(taskAfter); } catch (_) { throw Object.assign(new Error('Invalid task history cursor'), { status: 400 }); }
    if (!Array.isArray(taskCursor) || taskCursor.length !== 2 || typeof taskCursor[0] !== 'string' || taskCursor[0].length > 100 || typeof taskCursor[1] !== 'string' || !taskCursor[1] || taskCursor[1].length > MAX_RECORD_ID) throw Object.assign(new Error('Invalid task history cursor'), { status: 400 });
  }
  const payMonth = String(url.searchParams.get('payMonth') || '').trim();
  if (payMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(payMonth)) throw Object.assign(new Error('Pay month must use YYYY-MM format'), { status: 400 });
  const monthPeriod = payMonth && payPeriods && typeof payPeriods.periodForMonth === 'function'
    ? payPeriods.periodForMonth(payMonth)
    : null;
  if (payMonth && !monthPeriod) throw Object.assign(new Error('Pay month is not available'), { status: 400 });
  const projection = `SELECT r.*, q.status AS dispatch_status, q.attempts AS dispatch_attempts,
      q.queued_at AS dispatch_queued_at, q.last_sent_at AS dispatch_last_sent_at,
      q.last_error AS dispatch_last_error
    FROM records r LEFT JOIN dispatch_queue q ON q.record_id = r.record_id`;
  const viewAll = Boolean(kind) && canViewAllRecords(identity, kind);
  const isTimesheetViewer = identity.isTimesheetViewer === true;
  const isSubmissionAdmin = identity.isSubmissionAdmin === true;
  const timesheetViewerAcrossKinds = !kind && isTimesheetViewer && !identity.isAdmin;
  const operationsAdminAcrossKinds = !kind && identity.isOperationsAdmin && !identity.isAdmin;
  const hrAdminAcrossKinds = !kind && identity.isHrAdmin && !identity.isAdmin && !identity.isOperationsAdmin;
  const jobCardAdminAcrossKinds = !kind && identity.isJobCardAdmin && !identity.isAdmin;
  const ownRecords = "(r.owner_oid = ? OR (r.kind = 'timesheets' AND r.action = 'pay_month_correction' AND lower(r.owner_upn) = ?))";
  const sharedRecordKinds = "r.kind IN ('job-cards')";
  const sql = !kind && isSubmissionAdmin
    ? `${projection} WHERE r.status <> 'Deleted' ORDER BY r.updated_at DESC LIMIT ?`
    : !kind && identity.isAdmin
    ? (isTimesheetViewer
      ? `${projection} WHERE r.status <> 'Deleted' ORDER BY r.updated_at DESC LIMIT ?`
      : `${projection} WHERE r.status <> 'Deleted' AND (r.kind NOT IN ('timesheets', 'clock') OR ${ownRecords}) ORDER BY r.updated_at DESC LIMIT ?`)
    : timesheetViewerAcrossKinds
      ? (identity.isOperationsAdmin
        ? `${projection} WHERE r.status <> 'Deleted' ORDER BY r.updated_at DESC LIMIT ?`
        : identity.isHrAdmin
          ? `${projection} WHERE r.status <> 'Deleted' AND (r.kind IN ('timesheets', 'clock', 'calendar') OR ${ownRecords}) ORDER BY r.updated_at DESC LIMIT ?`
          : `${projection} WHERE r.status <> 'Deleted' AND (r.kind IN ('timesheets', 'clock') OR ${ownRecords} OR ${sharedRecordKinds}) ORDER BY r.updated_at DESC LIMIT ?`)
    : operationsAdminAcrossKinds
      ? `${projection} WHERE r.status <> 'Deleted' AND (r.kind NOT IN ('timesheets', 'clock') OR ${ownRecords}) ORDER BY r.updated_at DESC LIMIT ?`
    : hrAdminAcrossKinds
      ? `${projection} WHERE r.status <> 'Deleted' AND (r.kind = 'calendar' OR ${ownRecords}) ORDER BY r.updated_at DESC LIMIT ?`
    : viewAll
      ? `${projection} WHERE r.status <> 'Deleted' AND r.kind = ? ORDER BY r.updated_at DESC LIMIT ?`
    : jobCardAdminAcrossKinds
        ? `${projection} WHERE r.status <> 'Deleted' AND (${ownRecords} OR ${sharedRecordKinds}) ORDER BY r.updated_at DESC LIMIT ?`
        : (kind
          ? (viewAll ? `${projection} WHERE r.status <> 'Deleted' AND r.kind = ? ORDER BY r.updated_at DESC LIMIT ?` : `${projection} WHERE ${ownRecords} AND r.status <> 'Deleted' AND r.kind = ? ORDER BY r.updated_at DESC LIMIT ?`)
          : `${projection} WHERE (${ownRecords} OR ${sharedRecordKinds}) AND r.status <> 'Deleted' ORDER BY r.updated_at DESC LIMIT ?`);
  const bindings = !kind && isSubmissionAdmin
    ? [limit]
    : !kind && identity.isAdmin
    ? (isTimesheetViewer ? [limit] : [identity.oid, identity.upn, limit])
    : timesheetViewerAcrossKinds
      ? (identity.isOperationsAdmin ? [limit] : [identity.oid, identity.upn, limit])
    : operationsAdminAcrossKinds
      ? [identity.oid, identity.upn, limit]
    : hrAdminAcrossKinds
      ? [identity.oid, identity.upn, limit]
    : viewAll
      ? [kind || 'job-cards', limit]
      : jobCardAdminAcrossKinds
        ? [identity.oid, identity.upn, limit]
        : (kind ? (viewAll ? [kind, limit] : [identity.oid, identity.upn, kind, limit]) : [identity.oid, identity.upn, limit]);
  const scopedBindings = bindings.slice();
  let scopedSql = sql;
  // Include assigned and shared new tasks in otherwise owner-scoped queries.
  // Then filter every role's results before pagination, including managers.
  if (scopedSql.includes(ownRecords)) {
    const sharedScope = sharedTaskScopePredicate(identity, identity.taskStaffUpns);
    const at = scopedSql.indexOf(ownRecords);
    const bindingIndex = (scopedSql.slice(0, at).match(/\?/g) || []).length + 2;
    scopedSql = scopedSql.replace(ownRecords, `(${ownRecords} OR ${sharedScope.sql})`);
    scopedBindings.splice(bindingIndex, 0, ...sharedScope.bindings);
  }
  const visibility = taskVisibilityPredicate(identity, identity.taskStaffUpns);
  scopedSql = scopedSql.replace(' ORDER BY r.updated_at', ` AND ${visibility.sql} ORDER BY r.updated_at`);
  scopedBindings.splice(scopedBindings.length - 1, 0, ...visibility.bindings);
  let pagedSql = scopedSql.replace(/ORDER BY r\.updated_at DESC LIMIT \?/g, 'ORDER BY r.updated_at DESC, r.record_id ASC LIMIT ? OFFSET ?');
  if (kind === 'job-cards' && url.searchParams.get('excludeArchiveImports') === '1') {
    pagedSql = pagedSql.replace(' ORDER BY r.updated_at', " AND COALESCE(r.action, '') <> 'archive_import' ORDER BY r.updated_at");
  }
  const queryBindings = scopedBindings.slice(0, -1);
  if (taskCreatedOrder) {
    if (taskCursor) {
      pagedSql = pagedSql.replace(' ORDER BY r.updated_at', " AND (COALESCE(r.submitted_at,'') < ? OR (COALESCE(r.submitted_at,'') = ? AND r.record_id > ?)) ORDER BY r.updated_at");
      queryBindings.push(taskCursor[0], taskCursor[0], taskCursor[1]);
    }
    pagedSql = pagedSql.replace('ORDER BY r.updated_at DESC, r.record_id ASC', "ORDER BY COALESCE(r.submitted_at,'') DESC, r.record_id ASC");
  }
  if (monthPeriod) {
    const cycleStart = String(monthPeriod.start || '');
    const cycleEnd = String(monthPeriod.cycleEnd || monthPeriod.end || '');
    const orderIndex = pagedSql.indexOf(' ORDER BY');
    if (orderIndex < 0 || !cycleStart || !cycleEnd) throw Object.assign(new Error('Pay-month history range is unavailable'), { status: 400 });
    pagedSql = pagedSql.slice(0, orderIndex) + ' AND ((r.record_date >= ? AND r.record_date <= ?) OR (r.start_date <= ? AND r.end_date >= ?))' + pagedSql.slice(orderIndex);
    queryBindings.push(cycleStart, cycleEnd, cycleEnd, cycleStart);
  }
  queryBindings.push(limit + 1, offset);
  const result = await env.DB.prepare(pagedSql).bind(...queryBindings).all();
  const includeSynthetic = identity.isAdmin && url.searchParams.get('includeSynthetic') === '1';
  const pageRows = result.results || [];
  const hasMoreLocalRecords = pageRows.length > limit;
  const projectedLocalRecords = pageRows.slice(0, limit).map((row) => ({ ...projectRow(row, true, env, payPeriods), ...(row.kind === 'tasks' ? { can_update_progress: canUpdateTaskProgress(identity, row), can_update_assignment: canUpdateTaskAssignment(identity, row), can_manage_task: canManageTask(identity, row), assigned_to_me: taskAssignedToIdentity(identity, row), task_body_truncated: typeof payloadObject(row).taskBody === 'string' && payloadObject(row).taskBody.trim().length > TASK_BODY_PREVIEW_CHARS } : {}) }));
  // The latest outbox receipt is the only basis for saying Microsoft 365
  // confirmed a task. Old rows without an operation remain untracked.
  const taskIds = projectedLocalRecords.filter(row => row.kind === 'tasks' && row.task_visibility).map(row => row.source_record_id);
  if (taskIds.length && taskSyncProvider(env, () => sharePointGraphToken(env))) {
    const states = new Map();
    for (let i=0; i<taskIds.length; i+=75) {
      const batch = taskIds.slice(i,i+75);
      const marks = batch.map(() => '?').join(',');
      const syncRows = await env.DB.prepare(`SELECT o.record_id,o.state FROM task_sync_outbox o WHERE o.record_id IN (${marks}) AND o.id = (SELECT MAX(latest.id) FROM task_sync_outbox latest WHERE latest.record_id=o.record_id)`).bind(...batch).all();
      for (const row of syncRows.results || []) states.set(row.record_id,row.state);
    }
    for (const row of projectedLocalRecords) if (row.kind === 'tasks' && row.task_visibility) row.task_sync_status = states.get(row.source_record_id) || 'untracked';
  }
  const syntheticRecordCount = projectedLocalRecords.filter((row) => row.synthetic).length;
  let records = includeSynthetic ? projectedLocalRecords : projectedLocalRecords.filter((row) => !row.synthetic);
  const localRecordCount = records.length;
  let upstream = 'not-configured';
  let upstreamRecordCount = 0;
  let upstreamSourceRowCount = 0;
  let upstreamNormalisedRecordCount = 0;
  let upstreamEmployeeMatchedRecordCount = 0;
  const upstreamUrl = text(env.HISTORY_UPSTREAM_URL, '', 2000);
  const upstreamEnabledForKind = !kind || kind === 'timesheets' || kind === 'clock';
  const useSecureHistory = text(env.HISTORY_SOURCE, '', 40).toLowerCase() === 'sharepoint';
  if ((sourceProbe || useSecureHistory) && upstreamEnabledForKind) {
    let result;
    try {
      result = await readSharePointHistory(env, identity);
    } catch (error) {
      if (!sourceProbe) {
        upstream = 'sharepoint-unavailable';
      } else {
        const known = ['Shared archive content access is not configured', 'Shared archive content authentication failed', 'SharePoint history is not configured', 'SharePoint history pagination is incomplete', 'Invalid SharePoint history continuation', 'Invalid SharePoint history response'];
        const safeStage = ['authentication', 'continuation', 'request', 'response', 'mapping'].includes(error?.historyStage) ? error.historyStage : 'unknown';
        const safeName = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'URIError'].includes(error?.name) ? error.name : 'Error';
        const errorText = String(error?.message || '');
        const safeReason = /redirect/i.test(errorText) ? ', redirect' : (/fetch|network|dns|connect|socket/i.test(errorText) ? ', network' : '');
        const detail = error?.publicMessage || (known.includes(error?.message) ? error.message : `History source processing failed at ${safeStage} (${safeName}${safeReason})`);
        throw Object.assign(new Error(detail), { status: 503, publicMessage: detail });
      }
    }
    if (result) {
      upstreamSourceRowCount = result.records.length;
      upstreamNormalisedRecordCount = result.records.length;
      upstreamEmployeeMatchedRecordCount = result.records.length;
      const upstreamRecords = await removeShadowedUpstreamTasks(env, result.records.filter((row) => !kind || canonicalKind(row.kind || row.action) === kind || (kind === 'timesheets' && canonicalKind(row.action) === 'submission')));
      upstreamRecordCount = upstreamRecords.length;
      const merged = deduplicateProviderRecords([...records, ...upstreamRecords]);
      const fingerprints = new Set();
      records = removeStaleAbsenceRows(merged.filter((row) => {
        const fingerprint = historyRecordFingerprint(row);
        if (!fingerprint || fingerprints.has(fingerprint)) return false;
        fingerprints.add(fingerprint);
        return true;
      }));
      upstream = 'ok';
    }
  } else if (upstreamUrl && upstreamEnabledForKind) {
    const upstreamAuth = await verifiedUpstreamToken(request, env, identity);
    if (!upstreamAuth.token) {
      upstream = upstreamAuth.status;
    } else {
      try {
        const upstreamResponse = await fetchUpstreamHistory(upstreamUrl, upstreamAuth.token, kind, identity);
        if (upstreamResponse.ok) {
          const body = await upstreamResponse.json();
          const sourceRows = Array.isArray(body)
            ? body
            : body && Array.isArray(body.records)
              ? body.records
            : body && Array.isArray(body.value)
              ? body.value
              : body && Array.isArray(body.data)
                ? body.data
                : null;
          if (sourceRows) {
            upstreamSourceRowCount = sourceRows.length;
            const normalisedRows = sourceRows.map((row) => normaliseUpstreamRecord(row, identity, env));
            upstreamNormalisedRecordCount = normalisedRows.filter(Boolean).length;
            const employeeMatchedRows = normalisedRows.filter((row) => canReadHistoryRecord(identity, row));
            upstreamEmployeeMatchedRecordCount = employeeMatchedRows.length;
            const upstreamRecords = employeeMatchedRows.filter((row) => !kind || canonicalKind(row.kind || row.action) === kind || (kind === 'timesheets' && canonicalKind(row.action) === 'submission'));
            const visibleUpstreamRecords = await removeShadowedUpstreamTasks(env, includeSynthetic ? upstreamRecords : upstreamRecords.filter((row) => !row.synthetic));
            upstreamRecordCount = visibleUpstreamRecords.length;
            // Merge corrected copies that share a source ID. A later partial
            // correction must not erase valid days from an earlier copy.
            const merged = deduplicateProviderRecords([...records, ...visibleUpstreamRecords])
              .sort((left, right) => String(right.updated_at || right.submitted_at || '').localeCompare(String(left.updated_at || left.submitted_at || '')));
            const fingerprints = new Set();
            records = removeStaleAbsenceRows(merged.filter((row) => {
              const fingerprint = historyRecordFingerprint(row);
              if (!fingerprint || fingerprints.has(fingerprint)) return false;
              fingerprints.add(fingerprint);
              return true;
            }));
            upstream = 'ok';
          } else upstream = 'invalid-response';
        } else upstream = `http-${upstreamResponse.status}`;
      } catch (_) {
        upstream = 'unavailable';
      }
    }
  } else if (upstreamUrl && !upstreamEnabledForKind) {
    upstream = 'not-requested-for-category';
  }
  if (monthPeriod) {
    const start = String(monthPeriod.start || '');
    const end = String(monthPeriod.cycleEnd || monthPeriod.end || '');
    const intersectsMonth = (record) => {
      const payload = record && record.payload && typeof record.payload === 'object' ? record.payload : {};
      const rows = payload.rows || payload.dailyRows || payload.daily_rows || record.rows || record.daily_rows || record.dailyRows;
      if (Array.isArray(rows) && rows.some((row) => {
        const date = String(row && (row.date || row.record_date || row.recordDate || row.workDate || row.Date) || '').slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= start && date <= end;
      })) return true;
      const recordDate = String(record && (record.record_date || record.recordDate || record.event_date || record.completed_at || record.completedAt || record.created_at || record.submitted_at || record.updated_at) || payload.recordDate || payload.record_date || payload.date || payload.completedAt || payload.completed_at || payload.createdAt || payload.submittedAt || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(recordDate) && recordDate >= start && recordDate <= end) return true;
      const rangeStart = String(record && (record.start_date || record.startDate) || payload.startDate || payload.start_date || '').slice(0, 10);
      const rangeEnd = String(record && (record.end_date || record.endDate) || payload.endDate || payload.end_date || '').slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(rangeStart) && /^\d{4}-\d{2}-\d{2}$/.test(rangeEnd) && rangeStart <= end && rangeEnd >= start;
    };
    records = records.filter(intersectsMonth);
  }
  const canViewAllTimesheets = identity.isTimesheetViewer === true || identity.isSubmissionAdmin === true;
  records = records.map((record) => ({
    ...record,
    can_edit_record: canEditRecord(identity, record, new Date(), payPeriods),
    can_edit: ['timesheets', 'clock'].includes(canonicalKind(record.kind || record.action))
      ? canEditRecord(identity, record, new Date(), payPeriods)
      : record.can_edit === true
  }));
  const completion = canViewAllTimesheets && (!kind || kind === 'timesheets')
    ? completionSummary(records, env)
    : null;
  // Cursor pages are already in the same creation order used by the D1
  // boundary. Re-sorting each page by updated_at gives the board a misleading
  // order and makes neighbouring pages appear out of sequence.
  if (!taskCreatedOrder) records.sort((a, b) => String(b.updated_at || b.submitted_at).localeCompare(String(a.updated_at || a.submitted_at)));
  return {
    records,
    meta: {
      upstream,
      local_record_count: localRecordCount,
      upstream_record_count: upstreamRecordCount,
      upstream_source_row_count: upstreamSourceRowCount,
      upstream_normalized_record_count: upstreamNormalisedRecordCount,
      upstream_employee_matched_record_count: upstreamEmployeeMatchedRecordCount,
      synthetic_record_count: syntheticRecordCount,
      synthetic_included: includeSynthetic,
      history_pagination: {
        limit,
        offset,
        has_more: hasMoreLocalRecords,
        next_offset: hasMoreLocalRecords ? offset + limit : null,
        next_task_cursor: taskCreatedOrder && hasMoreLocalRecords && pageRows[limit - 1] ? [String(pageRows[limit - 1].submitted_at || ''), String(pageRows[limit - 1].record_id)] : null,
        pay_month: payMonth || null
      },
      role: identity.isAdmin ? 'accounts-admin' : (identity.isSubmissionAdmin ? 'submissions-manager' : (identity.isHrAdmin ? 'accounts-hr' : (identity.isOperationsAdmin ? 'operations-admin' : (identity.isJobCardAdmin ? 'job-card-admin' : 'employee')))),
      is_admin: identity.isAdmin,
      is_hr_admin: identity.isHrAdmin,
      is_submission_admin: isSubmissionAdmin,
      can_view_all_timesheets: canViewAllTimesheets,
      is_xero_admin: identity.isXeroAdmin,
      is_operations_admin: identity.isOperationsAdmin,
      is_job_card_admin: identity.isJobCardAdmin,
      editable_pay_months: identity.isAdmin ? editablePayCycleKeys(new Date(), 'Europe/London', payPeriods) : currentPayCycleKeys(new Date(), 'Europe/London', payPeriods),
      self_editable_pay_months: currentPayCycleKeys(new Date(), 'Europe/London', payPeriods),
      visible_scope: isSubmissionAdmin
        ? 'all submissions and all employee timesheets and clock records; My Submissions edit access'
        : identity.isTimesheetViewer
        ? 'all employee timesheets and clock records'
        : identity.isAdmin
          ? 'all non-timesheet submissions; this account timesheets and clock records'
          : identity.isHrAdmin
            ? 'shared calendar requests and this account submissions'
            : identity.isOperationsAdmin
              ? 'all non-timesheet submissions; this account timesheets and clock records'
              : identity.isJobCardAdmin
                ? 'all job cards; this account submissions for other categories'
                : 'this account submissions',
      completion
    }
  };
}

async function handle(request, env, ctx) {
  const origin = allowedOrigin(request, env);
  if (origin === null) return json({ error: 'Origin is not allowed' }, 403);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin || '') });
  }
  const url = new URL(request.url);
  if (url.pathname === '/api/health' && request.method === 'GET') return json({ ok: true, service: 'gmt-portal-api', version: 1 }, 200, origin || '');
  if (url.pathname === '/api/integrations/timesheet-delivery-receipts' && request.method === 'POST') {
    return timesheetDeliveryReceiptEndpoint(request, env, origin || '');
  }
  if (url.pathname === '/api/xero/callback' && request.method === 'GET') {
    if (!env.DB) return xeroRedirectResponse(xeroSettings(env).returnUrl, 'error', 'storage-not-configured');
    return completeXeroConnection(request, env);
  }
  if (url.pathname === '/api/archive/sync/estimates' && request.method === 'POST') {
    return estimateArchiveIngestEndpoint(request, env, origin || '');
  }
  if (url.pathname === '/api/public/announcement' && request.method === 'GET') {
    if (!env.DB) throw Object.assign(new Error('Storage is not configured'), { status: 503 });
    return json({ announcement: await currentAnnouncement(env.DB) }, 200, origin || '');
  }
  if (url.pathname === '/api/public/appearance' && request.method === 'GET') {
    if (!env.DB) throw Object.assign(new Error('Storage is not configured'), {status:503});
    const appearance = await readAppearance(env.DB);
    const pages = Object.fromEntries(Object.entries(appearance.settings.pages).filter(([id]) => id.startsWith('public-')));
    return json({theme: appearance.settings.theme, pages}, 200, origin || '');
  }
  const identity = await authenticate(request, env);
  // Resolve the signed-in object ID to the active Entra directory for task
  // access. A directory outage fails task access closed, without changing
  // authorization for unrelated portal records.
  if (env.TASK_DIRECTORY_FROM_ENTRA === 'true' && (url.pathname.startsWith('/api/tasks/') || url.pathname === '/api/history' || url.pathname === '/api/records' || url.pathname.startsWith('/api/records/'))) {
    try { applyTaskDirectory(identity, await loadTaskDirectory(env, () => sharePointGraphToken(env))); }
    catch (_) { identity.taskDirectoryVerified = false; identity.taskUpn = ''; identity.taskStaffUpns = []; }
  }
  if (!env.DB) throw Object.assign(new Error('Protected storage is not configured'), { status: 503 });

  if (url.pathname === '/api/tasks/legacy' && request.method === 'GET') {
    if (!identity.isAdmin || identity.taskDirectoryVerified === false) throw Object.assign(new Error('Legacy task reconciliation is restricted to administrators'),{status:403});
    const rows = await env.DB.prepare("SELECT r.*,m.assignee_upn AS management_assignee_upn,m.progress AS management_progress,m.version AS management_version FROM records r LEFT JOIN portal_task_management m ON m.record_id=r.record_id WHERE r.kind='tasks' AND r.status<>'Deleted' AND CASE WHEN json_valid(r.payload_json) AND json_type(r.payload_json)='object' THEN json_type(r.payload_json,'$.taskVisibility') IS NULL ELSE 0 END ORDER BY r.record_id LIMIT 101").all();
    const values = rows.results || [];
    const tasks = await Promise.all(values.slice(0,100).map(async row => ({record_id:row.record_id,title:text(payloadObject(row).title,'',500),assignee:text(payloadObject(row).assignee,'',320),management_assignee_upn:row.management_assignee_upn || '',management_progress:row.management_progress || '',management_version:row.management_version ?? null,revision:await taskRevision(row)})));
    return json({tasks,has_more:values.length>100},200,origin || '');
  }
  if (url.pathname === '/api/tasks/legacy' && request.method === 'POST') {
    return json({ok:true,...await migrateLegacyTask(env,identity,await readBoundedJson(request,4096))},200,origin || '');
  }

  if (url.pathname === '/api/tasks/sync' && request.method === 'GET') {
    if (!identity.isAdmin) throw Object.assign(new Error('Task synchronization is restricted to administrators'), {status:403});
    const provider = taskSyncProvider(env, () => sharePointGraphToken(env));
    const attention = await env.DB.prepare("SELECT id,record_id,operation,state,updated_at,last_error FROM task_sync_outbox WHERE state IN ('unknown','failed','dispatching') ORDER BY id LIMIT 50").all();
    return json({configured:Boolean(provider), counts:await taskSyncSummary(env.DB),attention:attention.results || []}, 200, origin || '');
  }
  if (url.pathname === '/api/tasks/sync/run' && request.method === 'POST') {
    if (!identity.isAdmin) throw Object.assign(new Error('Task synchronization is restricted to administrators'), {status:403});
    const provider = taskSyncProvider(env, () => sharePointGraphToken(env));
    if (!provider) throw Object.assign(new Error('Task synchronization is not configured'), {status:503});
    return json({ok:true,...await drainTaskSync(env.DB,provider)}, 200, origin || '');
  }
  if (url.pathname === '/api/tasks/sync/retry' && request.method === 'POST') {
    if (!identity.isAdmin) throw Object.assign(new Error('Task synchronization is restricted to administrators'), {status:403});
    const input = await readBoundedJson(request,4096);
    return json({ok:true,...await retryFailedTaskSync(env.DB,input?.operationId)},200,origin || '');
  }
  if (url.pathname === '/api/tasks/sync/reconcile' && request.method === 'POST') {
    if (!identity.isAdmin) throw Object.assign(new Error('Task synchronization is restricted to administrators'), {status:403});
    const input = await readBoundedJson(request,4096);
    const provider = taskSyncProvider(env, () => sharePointGraphToken(env));
    return json({ok:true,...await reconcileTaskSyncOperation(env.DB,provider,input?.operationId)},200,origin || '');
  }

  if (url.pathname === '/api/enquiries/intake/queue/retry' && request.method === 'POST') {
    if (!identity.isAdmin && !identity.isSubmissionAdmin) throw Object.assign(new Error('Enquiry queue is restricted to Accounts'), { status: 403 });
    const result = await processEnquiryTaskQueue(env, [...csvSet(env.TASK_STAFF_UPNS)]);
    if (!result.configured) throw Object.assign(new Error('Enquiry task conversion is not configured'), { status: 503 });
    return json({ok:true,processed:result.processed,failed:result.failed},200,origin || '');
  }

  if (url.pathname === '/api/enquiries/intake/queue' && request.method === 'GET') {
    if (!identity.isAdmin && !identity.isSubmissionAdmin) throw Object.assign(new Error('Enquiry queue is restricted to Accounts'), { status: 403 });
    const totals = await env.DB.prepare("SELECT state,COUNT(*) AS count FROM enquiry_task_queue GROUP BY state").all();
    const pending = await env.DB.prepare("SELECT enquiry_id,queued_at,attempts,last_attempt_at,last_error FROM enquiry_task_queue WHERE state='pending' ORDER BY queued_at,enquiry_id LIMIT 50").all();
    const attentionRows = await env.DB.prepare("SELECT COUNT(*) AS failed, SUM(CASE WHEN last_error='Message exceeds task body limit' THEN 1 ELSE 0 END) AS oversized FROM enquiry_task_queue WHERE state='pending' AND last_error IS NOT NULL AND last_error<>''").all();
    const attention = attentionRows.results?.[0];
    const counts = {pending:0,created:0};
    for (const item of totals.results || []) if (Object.hasOwn(counts,item.state)) counts[item.state] = Number(item.count || 0);
    return json({counts,pending:pending.results || [],attention:{failed:Number(attention?.failed || 0),oversized:Number(attention?.oversized || 0)},has_more:counts.pending > 50,configured:enquiryTaskQueueConfig(env,[...csvSet(env.TASK_STAFF_UPNS)]).configured},200,origin || '');
  }

  if (url.pathname === '/api/enquiries/intake' && request.method === 'POST') {
    const result = await ingestFlowEnquiry(request, env, identity, req => readBoundedJson(req, MAX_BODY_BYTES));
    if (ctx && typeof ctx.waitUntil === 'function' && ['private','all_staff'].includes(env.ENQUIRY_TASK_VISIBILITY)) ctx.waitUntil(processEnquiryTaskQueue(env, [...csvSet(env.TASK_STAFF_UPNS)]).catch(() => null));
    return json({ok:true,...result},result.created ? 201 : 200,origin || '');
  }

  if (url.pathname === '/api/appearance' && request.method === 'GET') {
    return json({settings:await effectivePersonalAppearance(env.DB,identity)}, 200, origin || '');
  }
  if (url.pathname === '/api/personal-portal-design' && request.method === 'GET') return json(await readPersonalDesign(env.DB,identity), 200, origin || '');
  if (url.pathname === '/api/personal-portal-design' && request.method === 'POST') return json(await savePersonalDesign(env.DB,identity,await readBoundedJson(request,4096)), 200, origin || '');
  if (url.pathname === '/api/access' && request.method === 'GET') {
    return json({ cacheOwner: identity.oid, isAdmin: identity.isAdmin, engineerAppearanceAvailable: csvSet(env.ENGINEER_GROUP_IDS).size > 0, isHrAdmin: identity.isHrAdmin, isXeroAdmin: identity.isXeroAdmin,
      isOperationsAdmin: identity.isOperationsAdmin, isJobCardAdmin: identity.isJobCardAdmin,
      canManageSubmissions: identity.isSubmissionAdmin === true,
      canReviewRequests: identity.canReviewRequests === true,
      canReviewOffsite: identity.canReviewOffsite === true,
      canManagePayMonthStarts: identity.canManagePayMonthStarts,
      roles: identity.assignedRoles || [] }, 200, origin || '');
  }
  const sharePointTaskTimesheet = url.pathname.match(/^\/api\/tasks\/timesheet-history\/([^/]+)$/);
  let delegatedSharePointVerifier;
  const prepareSharePointVerifier = () => (delegatedSharePointVerifier ||= createDelegatedSharePointVerifier({token:bearerToken(request,'X-GMT-SharePoint-Authorization'),viewerOid:identity.oid,siteId:env.SHAREPOINT_SITE_ID,listId:env.SHAREPOINT_TIMESHEET_LIST_ID}));
  const verifySharePointItem = async itemId => {
    return (await prepareSharePointVerifier())(itemId);
  };
  if (sharePointTaskTimesheet && request.method === 'GET') {
    if (!(identity.taskStaffUpns || []).includes(identity.taskUpn === undefined ? identity.upn : identity.taskUpn)) throw Object.assign(new Error('Task records are restricted to staff'),{status:403});
    const sourceId=decodeURIComponent(sharePointTaskTimesheet[1]);
    const match=/^sharepoint-item-([1-9]\d{0,19})$/.exec(sourceId);
    if (!match) throw Object.assign(new Error('Invalid SharePoint item'),{status:400});
    await verifySharePointItem(match[1]);
    const row=findSharePointTimesheet((await readSharePointHistory(env,identity,{itemId:match[1]})).records,sourceId);
    return json({record:row,linked_reference_id:row.task_source_id},200,origin || '');
  }
  const indexedTaskEstimate = url.pathname.match(/^\/api\/tasks\/estimate-index\/([^/]+)$/);
  if (indexedTaskEstimate && request.method === 'GET') {
    requireEstimateArchiveAccess(identity);
    const ref=decodeURIComponent(indexedTaskEstimate[1]);
    if (!isEstimateIndexReference(ref)) throw Object.assign(new Error('Invalid estimate reference'),{status:400});
    const row=await env.DB.prepare('SELECT i.canonical_id,i.estimate_number,i.client,i.client_email,i.reference,i.estimate_date,i.source,i.correlation_status FROM estimate_index i JOIN task_estimate_refs t ON t.canonical_id=i.canonical_id WHERE t.reference = ?').bind(ref).first();
    if (row && await estimateIndexReference(row.canonical_id)!==ref) throw Object.assign(new Error('Invalid estimate reference'),{status:409});
    if (!row) throw Object.assign(new Error('Indexed estimate not found'),{status:404});
    const {canonical_id: ignored, ...safeRecord}=row;
    return json({record:safeRecord,linked_reference_id:ref},200,origin || '');
  }
  if (url.pathname === '/api/tasks/link-candidates' && request.method === 'GET') return json(await taskLinkCandidates(request, env, identity, verifySharePointItem, prepareSharePointVerifier), 200, origin || '');
  const authorizeTaskRelated = (recordId, actor, write) => authorizeManagedTaskForRelatedRecord(env, actor, recordId, write);
  const taskAttachmentResult = await taskAttachmentsEndpoint(request, env, identity, authorizeTaskRelated, origin || '');
  if (taskAttachmentResult) return taskAttachmentResult;
  // Cache each exact item only within this request, never across users.
  const taskHistoryPromises = new Map();
  let taskHistoryTokenPromise;
  const taskHistory = (config, actor, options) => {
    const key=options?.itemId || '';
    if (!taskHistoryPromises.has(key)) {
      taskHistoryTokenPromise ||= sharePointGraphToken(config);
      taskHistoryPromises.set(key,readSharePointHistory(config,actor,{...options,tokenPromise:taskHistoryTokenPromise}));
    }
    return taskHistoryPromises.get(key);
  };
  const taskInvoiceLookup=createTaskInvoiceLookup(getXeroInvoice,refreshXeroAccessToken);
  const taskLinksResult = await taskRecordLinksEndpoint(request, env, identity, authorizeTaskRelated,
    (actor, ref) => resolveTaskLinkedSource(env, actor, ref, taskInvoiceLookup, taskHistory, verifySharePointItem), readJson, origin || '');
  if (taskLinksResult) return taskLinksResult;
  const taskAssignmentMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/assignment$/);
  if (taskAssignmentMatch && request.method === 'POST') {
    const taskId = decodeURIComponent(taskAssignmentMatch[1]);
    const result = await updateTaskAssignment(env, identity, taskId, await readJson(request));
    return json(result, 200, origin || '');
  }
  const taskProgressMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/progress$/);
  if (taskProgressMatch && request.method === 'POST') {
    const taskId = decodeURIComponent(taskProgressMatch[1]);
    const result = await updateTaskProgress(env, identity, taskId, await readJson(request));
    return json(result, 200, origin || '');
  }
  if (url.pathname === '/api/tasks/staff' && request.method === 'GET') {
    const staffUpns = identity.taskStaffUpns || [];
    if (!staffUpns.length) throw Object.assign(new Error('Task staff directory is not configured'), { status: 503 });
    if (!staffUpns.includes(identity.taskUpn === undefined ? identity.upn : identity.taskUpn)) throw Object.assign(new Error('Task staff directory is restricted to staff'), { status: 403 });
    const knownNames = new Map((identity.taskDirectory || staffDirectory(env)).filter(entry => entry.upn).map(entry => [entry.upn, entry.name]));
    const staff = staffUpns.map(upn => ({ upn, name: knownNames.get(upn) || upn })).sort((a, b) => a.name.localeCompare(b.name));
    return json({ staff }, 200, origin || '');
  }
  const appointmentResponse = await offsiteAppointmentsEndpoint(request, env, identity, readJson);
  if (appointmentResponse) return json(appointmentResponse.body, appointmentResponse.status, origin || '');
  const requestApprovalResponse = await requestApprovalsEndpoint(request, env, identity, readJson);
  if (requestApprovalResponse) return json(requestApprovalResponse.body, requestApprovalResponse.status, origin || '');
  const taskResponse = await portalTaskManagementEndpoint(request, env, identity, readJson, taskStaffDirectory(env));
  if (taskResponse) return json(taskResponse.body, taskResponse.status, origin || '');
  const offsiteClockResponse = await offsiteClockEndpoint(request, env, identity, readJson);
  if (offsiteClockResponse) return json(offsiteClockResponse.body, offsiteClockResponse.status, origin || '');
  if (url.pathname === '/api/pay-month-starts' && ['GET', 'POST'].includes(request.method)) {
    return payMonthStartsEndpoint(request, env, identity, origin || '');
  }
  if (url.pathname === '/api/admin/appearance' && ['GET', 'POST'].includes(request.method)) return json(await manageAppearance(request, env, identity, readJson), 200, origin || '');
  if (url.pathname === '/api/admin/announcement' && ['GET', 'POST'].includes(request.method)) return json(await manageAnnouncement(request, env, identity, readJson), 200, origin || '');
  if (url.pathname === '/api/admin/users' && ['GET', 'POST'].includes(request.method)) return adminUsersEndpoint(request, env, identity, origin || '');

  if (url.pathname === '/api/admin/job-card-batches/start' && request.method === 'POST') return jobCardBatchStartEndpoint(request, env, identity, origin || '');
  if (url.pathname === '/api/job-cards/archive/access' && request.method === 'GET') {
    return json({ canImport: Boolean(identity.isAdmin || identity.isJobCardAdmin) }, 200, origin || '');
  }
  const jobCardBatchStatusMatch = url.pathname.match(/^\/api\/admin\/job-card-batches\/([^/]+)\/status$/);
  if (jobCardBatchStatusMatch && request.method === 'GET') {
    return jobCardBatchStatusEndpoint(env, identity, decodeURIComponent(jobCardBatchStatusMatch[1]), origin || '');
  }
  if (url.pathname === '/api/admin/job-card-upload-sessions' && request.method === 'POST') return jobCardUploadSessionEndpoint(request, env, identity, origin || '');
  if (url.pathname === '/api/admin/job-card-batches/complete' && request.method === 'POST') return jobCardBatchCompleteEndpoint(request, env, identity, origin || '');
  if (url.pathname === '/api/admin/job-cards/import' && request.method === 'POST') return jobCardImportEndpoint(request, env, identity, origin || '');
  if (url.pathname === '/api/job-cards/archive/search' && request.method === 'GET') return listJobCardArchiveEndpoint(request, env, identity, origin || '');
  const jobCardInvoiceLinkMatch = url.pathname.match(/^\/api\/job-cards\/archive\/([^/]+)\/invoice-link$/);
  if (jobCardInvoiceLinkMatch && request.method === 'POST') {
    return jobCardArchiveInvoiceLinkEndpoint(request, env, identity, origin || '', decodeURIComponent(jobCardInvoiceLinkMatch[1]));
  }
  const jobCardArchiveContentMatch = url.pathname.match(/^\/api\/job-cards\/archive\/([^/]+)\/content$/);
  if (jobCardArchiveContentMatch && request.method === 'GET') {
    return jobCardArchiveContentEndpoint(env, identity, decodeURIComponent(jobCardArchiveContentMatch[1]), origin || '');
  }
  const jobCardArchiveReviewMatch = url.pathname.match(/^\/api\/job-cards\/archive\/([^/]+)\/review$/);
  if (jobCardArchiveReviewMatch && request.method === 'PATCH') {
    return jobCardArchiveReviewEndpoint(request, env, identity, decodeURIComponent(jobCardArchiveReviewMatch[1]), origin || '');
  }
  const jobCardArchiveDetailMatch = url.pathname.match(/^\/api\/job-cards\/archive\/([^/]+)$/);
  if (jobCardArchiveDetailMatch && request.method === 'GET') {
    return jobCardArchiveDetailEndpoint(env, identity, decodeURIComponent(jobCardArchiveDetailMatch[1]), origin || '');
  }

  if (url.pathname === '/api/archive/estimates' && request.method === 'GET') { requireEstimateArchiveAccess(identity); return listEstimateArchiveEndpoint(request, env, origin || ''); }
  if (url.pathname === '/api/archive/estimates/app' && request.method === 'POST') { requireEstimateArchiveAccess(identity); return createAppEstimateEndpoint(request, env, identity, origin || ''); }
  if (url.pathname === '/api/estimates/send' && request.method === 'POST') return sendClientEstimateEndpoint(request, env, identity, origin || '');
  const archiveContentMatch = url.pathname.match(/^\/api\/archive\/estimates\/([^/]+)\/content\/([^/]+)$/);
  if (archiveContentMatch && request.method === 'GET') {
    requireEstimateArchiveAccess(identity);
    return estimateArchiveContentEndpoint(env, decodeURIComponent(archiveContentMatch[1]), decodeURIComponent(archiveContentMatch[2]), origin || '');
  }
  const archiveDetailMatch = url.pathname.match(/^\/api\/archive\/estimates\/([^/]+)$/);
  if (archiveDetailMatch && request.method === 'GET') { requireEstimateArchiveAccess(identity); return estimateArchiveDetailEndpoint(env, origin || '', decodeURIComponent(archiveDetailMatch[1])); }

  if (url.pathname === '/api/xero/connect' && request.method === 'POST') return startXeroConnection(request, env, identity, origin || '');
  if (url.pathname === '/api/xero/receivables/shared-cache' && ['GET','POST'].includes(request.method)) return sharedReceivablesEndpoint(request,env,identity,origin || '');
  if (url.pathname === '/api/xero/receivables/cell-records' && request.method === 'GET') {
    requireXeroAdmin(identity);
    const connection = await selectXeroConnection(env, url.searchParams.get('tenantId') || '');
    return json({tenant_id:connection.tenant_id, version:2, records:await listCellRecords(env.DB, connection.tenant_id)},200,origin || '');
  }
  const cellImageMatch = url.pathname.match(/^\/api\/xero\/receivables\/cell-records\/([0-9a-f-]{36})\/image$/i);
  if (cellImageMatch && request.method === 'GET') {
    requireXeroAdmin(identity);
    const connection = await selectXeroConnection(env, url.searchParams.get('tenantId') || '');
    const record = await env.DB.prepare('SELECT image_path, image_type FROM receivables_cell_records WHERE tenant_id=? AND id=? AND deleted_at IS NULL').bind(connection.tenant_id,cellImageMatch[1]).first();
    if (!record?.image_path || !record.image_path.startsWith(`Invoices/Xero/${archiveFilename(connection.tenant_id)}/Receivables/CellImages/`)) throw Object.assign(new Error('Image not found'),{status:404});
    const response = await graphSharePointRequest(env, `/root:/${encodeDrivePath(record.image_path)}:/content`);
    if (!response.ok) throw Object.assign(new Error('Image could not be loaded from SharePoint'),{status:503});
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 2_000_000) throw Object.assign(new Error('Image exceeds the size limit'),{status:413});
    let binary = ''; for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
    return json({image_type:record.image_type, data:btoa(binary)},200,origin || '');
  }
  const cellRecordMatch = url.pathname.match(/^\/api\/xero\/receivables\/cell-records\/([^/]+)$/);
  if (cellRecordMatch && request.method === 'DELETE') {
    requireXeroAdmin(identity);
    const tenant = url.searchParams.get('tenantId') || '';
    if (!tenant) throw Object.assign(new Error('Xero organisation is required'),{status:400});
    const connection = await selectXeroConnection(env,tenant);
    await removeCellRecord(env.DB,connection.tenant_id,decodeURIComponent(cellRecordMatch[1]),identity.upn);
    return json({removed:true},200,origin || '');
  }
  if (cellRecordMatch && request.method === 'PUT') {
    requireXeroAdmin(identity);
    const body=await readBoundedJson(request,16_000), tenant=url.searchParams.get('tenantId') || body.tenant_id || '';
    if (!tenant || body.tenant_id !== tenant) throw Object.assign(new Error('Xero organisation is required'),{status:400});
    const connection=await selectXeroConnection(env,tenant);
    const record=await updateCellRecord(env.DB,{tenant:connection.tenant_id,id:decodeURIComponent(cellRecordMatch[1]),title:body.title,message:body.message,actor:identity.upn,expectedUpdatedAt:body.updated_at || ''});
    return json({record},200,origin || '');
  }
  if (cellRecordMatch && request.method === 'POST') {
    requireXeroAdmin(identity);
    const body = await readBoundedJson(request, 2_700_000);
    if (!body.tenant_id || typeof body.tenant_id !== 'string') throw Object.assign(new Error('Xero organisation is required'),{status:400});
    const connection = await selectXeroConnection(env, body.tenant_id);
    const input = {tenant:connection.tenant_id,invoice:decodeURIComponent(cellRecordMatch[1]),field:body.field,title:body.title || '',message:body.message || '',actor:identity.upn,id:body.id,imagePath:'',imageType:body.image_type || ''};
    const image = body.image_data || '';
    if (typeof image !== 'string' || image.length > 2_666_668) throw Object.assign(new Error('Image must be at most 2 MB'),{status:413});
    if (!image) input.imageType = '';
    validateCellRecord({...input,imagePath:image ? 'pending-image' : ''});
    const imageHashBytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(image)));
    input.imageHash = Array.from(new Uint8Array(imageHashBytes), n=>n.toString(16).padStart(2,'0')).join('');
    const existing = await env.DB.prepare('SELECT id,tenant_id,invoice_id,field,title,message,image_type,image_hash,created_at,created_by,deleted_at FROM receivables_cell_records WHERE id=?').bind(input.id).first();
    if (existing) {
      if (existing.deleted_at) throw Object.assign(new Error('This entry has been removed; start a new entry'),{status:409});
      if (existing.tenant_id!==input.tenant || existing.invoice_id!==input.invoice || existing.field!==input.field || existing.title!==input.title.trim() || existing.message!==String(input.message).trim() || existing.image_type!==input.imageType || existing.image_hash!==input.imageHash) throw Object.assign(new Error('This entry was already saved with different content. Close and start a new entry.'),{status:409});
      return json({record:{id:existing.id,invoice_id:existing.invoice_id,field:existing.field,title:existing.title,message:existing.message,image_type:existing.image_type,created_at:existing.created_at,created_by:existing.created_by}},200,origin || '');
    }

    if (image) {
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image)) throw Object.assign(new Error('Invalid image'),{status:400});
      let raw; try { raw=atob(image); } catch (_) { throw Object.assign(new Error('Invalid image'),{status:400}); }
      const bytes = Uint8Array.from(raw, c=>c.charCodeAt(0));
      const valid = input.imageType === 'image/png' ? bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v) : input.imageType === 'image/jpeg' ? bytes.length >= 3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255 : input.imageType === 'image/webp' ? bytes.length>=12 && String.fromCharCode(...bytes.slice(0,4))==='RIFF' && String.fromCharCode(...bytes.slice(8,12))==='WEBP' : false;
      if (!valid || !bytes.length || bytes.length>2_000_000) throw Object.assign(new Error('Choose a PNG, JPEG or WebP image of at most 2 MB'),{status:400});
      const folder = `Invoices/Xero/${archiveFilename(connection.tenant_id)}/Receivables/CellImages`;
      input.imagePath = `${folder}/${crypto.randomUUID()}`;
      validateCellRecord(input);
      await ensureSharePointFolder(env,folder);
      const uploaded = await graphSharePointRequest(env, `/root:/${encodeDrivePath(input.imagePath)}:/content`, {method:'PUT',headers:{'content-type':input.imageType},body:bytes});
      if (!uploaded.ok) throw Object.assign(new Error('Image could not be saved to SharePoint'),{status:503});
    }
    return json({record:await addCellRecord(env.DB,input)},201,origin || '');
  }
  if (url.pathname === '/api/xero/receivables/followups' && request.method === 'GET') {
    requireXeroAdmin(identity);
    const connection = await selectXeroConnection(env, url.searchParams.get('tenantId') || '');
    return json({ tenant_id: connection.tenant_id, followups: await listFollowups(env.DB, connection.tenant_id) }, 200, origin || '');
  }
  const reconciliationMatch = url.pathname.match(/^\/api\/xero\/receivables\/reconciliation\/([0-9a-f-]{36})$/i);
  if (reconciliationMatch && request.method === 'GET') {
    return receivablesReconciliationEndpoint(request,env,identity,reconciliationMatch[1],origin || '');
  }
  const followupMatch = url.pathname.match(/^\/api\/xero\/receivables\/followups\/([^/]+)$/);
  if (followupMatch && request.method === 'PUT') {
    requireXeroAdmin(identity);
    const body = await readBoundedJson(request, 40000);
    if (!body.tenant_id || typeof body.tenant_id !== 'string') throw Object.assign(new Error('Xero organisation is required'), { status: 400 });
    const connection = await selectXeroConnection(env, body.tenant_id);
    const result = await saveFollowup(env.DB, connection.tenant_id, decodeURIComponent(followupMatch[1]), body, identity.upn);
    return json({ followup: result }, 200, origin || '');
  }
  if (url.pathname === '/api/xero/status' && request.method === 'GET') return xeroStatus(env, identity, origin || '', fetch, url.searchParams.get('verify') !== '0');
  if (url.pathname === '/api/estimates/index' && ['GET', 'POST'].includes(request.method)) { requireEstimateArchiveAccess(identity); return request.method === 'GET' ? estimateIndexListEndpoint(request, env, identity, origin || '') : estimateIndexUpsertEndpoint(request, env, identity, origin || ''); }
  if (url.pathname === '/api/xero/setup-data' && request.method === 'GET') return xeroSetupDataEndpoint(request, env, identity, origin || '');
  if (url.pathname === '/api/xero/records' && request.method === 'GET') return xeroInvoiceRecords(request, env, identity, origin || '');
  if (url.pathname === '/api/xero/invoices' && request.method === 'GET') return listXeroInvoicesEndpoint(request, env, identity, origin || '');
  if (url.pathname === '/api/xero/invoices' && request.method === 'POST') return createXeroInvoice(request, env, identity, origin || '');
  if (url.pathname === '/api/xero/invoices/lookup' && request.method === 'POST') return lookupXeroInvoiceEndpoint(request, env, identity, origin || '');
  const xeroInvoiceLinksMatch = url.pathname.match(/^\/api\/xero\/invoices\/([^/]+)\/links$/);
  if (xeroInvoiceLinksMatch && request.method === 'GET') return xeroInvoiceLinksEndpoint(request, env, identity, origin || '', decodeURIComponent(xeroInvoiceLinksMatch[1]));
  const xeroInvoiceActionMatch = url.pathname.match(/^\/api\/xero\/invoices\/([^/]+)\/(send|delete|links)$/);
  if (xeroInvoiceActionMatch && request.method === 'POST') {
    const invoiceId = decodeURIComponent(xeroInvoiceActionMatch[1]);
    if (xeroInvoiceActionMatch[2] === 'send') return sendXeroInvoice(request, env, identity, origin || '', invoiceId);
    if (xeroInvoiceActionMatch[2] === 'delete') return deleteXeroInvoice(request, env, identity, origin || '', invoiceId);
    return linkXeroInvoice(request, env, identity, origin || '', invoiceId);
  }
  const xeroInvoiceMatch = url.pathname.match(/^\/api\/xero\/invoices\/([^/]+)$/);
  if (xeroInvoiceMatch && request.method === 'GET') return xeroInvoiceDetailEndpoint(request, env, identity, origin || '', decodeURIComponent(xeroInvoiceMatch[1]));
  if (xeroInvoiceMatch && request.method === 'PATCH') return updateXeroInvoice(request, env, identity, origin || '', decodeURIComponent(xeroInvoiceMatch[1]));
  const submittedJobInvoiceLinkMatch = url.pathname.match(/^\/api\/records\/job-cards\/([^/]+)\/invoice-link$/);
  if (submittedJobInvoiceLinkMatch && request.method === 'POST') {
    requireXeroAdmin(identity);
    const body = await readJson(request);
    const result = await linkSubmittedJobCardInvoice(env, decodeURIComponent(submittedJobInvoiceLinkMatch[1]), body.invoiceNumber, identity, number => lookupXeroInvoice(env, body.tenantId || '', number));
    return json(result, 200, origin || '');
  }
  const recordInvoiceLinksMatch = url.pathname.match(/^\/api\/records\/([^/]+)\/([^/]+)\/invoices$/);
  if (recordInvoiceLinksMatch && request.method === 'GET') return recordInvoiceLinksEndpoint(request, env, identity, origin || '', decodeURIComponent(recordInvoiceLinksMatch[1]), decodeURIComponent(recordInvoiceLinksMatch[2]));
  const xeroJobSyncMatch = url.pathname.match(/^\/api\/xero\/job-cards\/([^/]+)\/sync$/);
  if (xeroJobSyncMatch && request.method === 'POST') return syncXeroJobCard(request, env, identity, origin || '', decodeURIComponent(xeroJobSyncMatch[1]));

  if (url.pathname === '/api/profile' && request.method === 'GET') {
    return json({ profile: await getProfileSettings(env, identity) }, 200, origin || '');
  }
  if (url.pathname === '/api/profile' && (request.method === 'PUT' || request.method === 'POST')) {
    const body = await readJson(request);
    return json({ ok: true, profile: await saveProfileSettings(env, identity, body) }, 200, origin || '');
  }

  if (url.pathname === '/api/admin/dispatch-queue' && request.method === 'POST') {
    if (!identity.isAdmin) throw Object.assign(new Error('Correction replay is restricted to Accounts'), { status: 403 });
    const body = await readJson(request);
    return json(await adminDispatchQueued(env, identity, { dryRun: body.dryRun === true }), 200, origin || '');
  }
  if (url.pathname === '/api/admin/dispatch-queue' && request.method === 'GET') {
    return json(await adminQueueStatus(env, identity), 200, origin || '');
  }

  if (url.pathname === '/api/history' && request.method === 'GET') {
    const payPeriods = await loadPayPeriods(env);
    return json(await listRecords(request, env, identity, payPeriods), 200, origin || '');
  }

  if (url.pathname === '/api/records' && request.method === 'POST') {
    const payPeriods = await loadPayPeriods(env);
    const body = upgradeLegacyTaskCreation(await readJson(request), identity, env);
    if (body.action === 'pay_month_correction') validatePayMonthCorrection(body, new Date(), payPeriods, identity);
    const recordId = text(body.recordId || body.sourceRecordId || body.source_record_id || body.gmt_record_id, '', MAX_RECORD_ID);
    const existing = recordId ? await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first() : null;
    if (existing && existing.status === 'Deleted') throw Object.assign(new Error('This record has been deleted'), { status: 409 });
    if (!existing && canonicalKind(body.kind || body.type) === 'tasks') {
      const roster = identity.taskStaffUpns || [];
      if (!roster.length) throw Object.assign(new Error('Task staff directory is not configured'), { status: 503 });
      if (!roster.includes(identity.taskUpn === undefined ? identity.upn : identity.taskUpn)) throw Object.assign(new Error('Task creation is restricted to staff'), { status: 403 });
      if (!body.payload || !Object.hasOwn(body.payload, 'taskVisibility')) throw Object.assign(new Error('Task visibility is required'), { status: 400 });
    }
    const managedCreateRetry = existing && canonicalKind(existing.kind) === 'tasks' && canonicalKind(body.kind) === 'tasks'
      && body.action === 'create_request' && Object.hasOwn(body.payload || {}, 'taskVisibility');
    if (managedCreateRetry) {
      if (existing.owner_oid !== identity.oid) throw Object.assign(new Error('This record is read-only for your account'), { status: 403 });
      validatePortalRequestMutation(body, null, identity);
      const proposed = normaliseInput(body, identity, null, env, payPeriods);
      if (existing.payload_json !== proposed.payloadJson || (existing.record_date || '') !== proposed.recordDate) {
        throw Object.assign(new Error('This task ID is already in use with different details. Refresh before trying again.'), { status: 409 });
      }
      return json({ ok: true, record_id: existing.record_id, created: false, replayed: true }, 200, origin || '');
    }
    if (existing && !canEditRecord(identity, existing, new Date(), payPeriods)) throw Object.assign(new Error('This record is read-only for your account'), { status: 403 });
    if (existing?.action === 'archive_import') throw Object.assign(new Error('Scanned job-card records are managed through Accounts review'), { status: 409 });
    if (existing && existing.action === 'pay_month_correction' && body.action !== 'pay_month_correction') throw Object.assign(new Error('A pay-month correction cannot change record type'), { status: 400 });
    validatePortalRequestMutation(body, existing, identity);
    const input = normaliseInput(body, existing && (identity.isAdmin || identity.isSubmissionAdmin || (identity.isOperationsAdmin && existing.kind !== 'timesheets' && existing.kind !== 'clock') || (existing.kind === 'job-cards' && identity.isJobCardAdmin)) ? { ...identity, name: existing.employee_name } : identity, existing, env, payPeriods);
    const result = await saveRecord(env, input, identity, existing);
    if (result.created && input.kind === 'enquiries' && ctx && typeof ctx.waitUntil === 'function' && ['private','all_staff'].includes(env.ENQUIRY_TASK_VISIBILITY)) {
      ctx.waitUntil(processEnquiryTaskQueue(env, [...csvSet(env.TASK_STAFF_UPNS)]).catch(() => null));
    }
    return json({ ok: true, record_id: input.recordId, ...result }, result.created ? 201 : 200, origin || '');
  }

  const attachmentContentMatch = url.pathname.match(/^\/api\/records\/([^/]+)\/attachments\/([^/]+)\/content$/);
  if (attachmentContentMatch) {
    const recordId = decodeURIComponent(attachmentContentMatch[1]);
    const attachmentId = decodeURIComponent(attachmentContentMatch[2]);
    if (request.method === 'GET') return jobCardAttachmentContentEndpoint(env, identity, recordId, attachmentId, origin || '');
    if (request.method === 'PUT') return jobCardAttachmentUploadEndpoint(request, env, identity, recordId, attachmentId, origin || '');
  }
  const attachmentCompleteMatch = url.pathname.match(/^\/api\/records\/([^/]+)\/attachments\/([^/]+)\/complete$/);
  if (attachmentCompleteMatch && request.method === 'POST') {
    return jobCardAttachmentCompleteEndpoint(env, identity, decodeURIComponent(attachmentCompleteMatch[1]), decodeURIComponent(attachmentCompleteMatch[2]), origin || '');
  }
  const attachmentMatch = url.pathname.match(/^\/api\/records\/([^/]+)\/attachments$/);
  if (attachmentMatch && ['GET', 'POST'].includes(request.method)) {
    const recordId = decodeURIComponent(attachmentMatch[1]);
    const existing = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
    if (!existing) return json({ error: 'Record not found' }, 404, origin || '');
    if (existing.kind === 'job-cards') {
      if (request.method === 'GET') {
        await jobCardRecordForAttachment(env, identity, recordId);
        return json({ attachments: await listJobCardAttachments(env, recordId) }, 200, origin || '');
      }
      return jobCardAttachmentStartEndpoint(request, env, identity, recordId, origin || '');
    }
    if (request.method !== 'POST') return json({ error: 'Attachments are only available for job cards' }, 400, origin || '');
    const payPeriods = await loadPayPeriods(env);
    if (!canEditRecord(identity, existing, new Date(), payPeriods)) return json({ error: 'Record access is not permitted' }, 403, origin || '');
    if (existing.status === 'Deleted') return json({ error: 'Record has been deleted' }, 410, origin || '');
    if (existing.kind !== 'timesheets') return json({ error: 'Only timesheet corrections can be queued' }, 400, origin || '');
    const body = await readJson(request);
    const result = await queueRecordAttachments(env, existing, body);
    if (result.skipped) {
      const timestamp = now();
      await env.DB.prepare("UPDATE records SET status = 'Test - not sent', issue = '', updated_at = ? WHERE record_id = ?").bind(timestamp, recordId).run();
      return json({ ok: true, record_id: recordId, ...result }, 200, origin || '');
    }
    // Saving a correction should start delivery automatically. Keep this
    // scoped to the just-saved record; provider-gated pay-month corrections
    // remain queued until the Microsoft 365 route is certified.
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(dispatchQueued(env, { limit: 1, recordId }).catch(() => null));
    }
    return json({ ok: true, record_id: recordId, ...result }, 202, origin || '');
  }

  const detailMatch = url.pathname.match(/^\/api\/records\/([^/]+)$/);
  if (detailMatch) {
    const recordId = decodeURIComponent(detailMatch[1]);
    const existing = await env.DB.prepare(`SELECT r.*, q.status AS dispatch_status, q.attempts AS dispatch_attempts,
        q.queued_at AS dispatch_queued_at, q.last_sent_at AS dispatch_last_sent_at,
        q.last_error AS dispatch_last_error
      FROM records r LEFT JOIN dispatch_queue q ON q.record_id = r.record_id WHERE r.record_id = ?`).bind(recordId).first();
    if (!existing) return json({ error: 'Record not found' }, 404, origin || '');
    if (!canAccessRecord(identity, existing)) return json({ error: 'Record access is not permitted' }, 403, origin || '');
    if (existing.status === 'Deleted') return json({ error: 'Record has been deleted' }, 410, origin || '');
    if (request.method === 'GET') {
      const payPeriods = await loadPayPeriods(env);
      const record = projectRow(existing, true, env, payPeriods);
      record.can_edit = ['timesheets', 'clock'].includes(canonicalKind(existing.kind)) && canEditRecord(identity, existing, new Date(), payPeriods);
      record.can_edit_record = canEditRecord(identity, existing, new Date(), payPeriods);
      if (existing.kind === 'tasks') { record.can_update_progress = canUpdateTaskProgress(identity, existing); record.can_update_assignment = canUpdateTaskAssignment(identity, existing); if (canManageTask(identity, existing)) record.task_revision = await taskRevision(existing); }
      return json({ record, payload: payloadObject(existing) }, 200, origin || '');
    }
    if (existing.action === 'archive_import' && (request.method === 'PATCH' || request.method === 'DELETE')) return json({ error: 'Scanned job-card records are managed through Accounts review' }, 409, origin || '');
    if (request.method === 'PATCH') {
      const payPeriods = await loadPayPeriods(env);
      if (!canEditRecord(identity, existing, new Date(), payPeriods)) return json({ error: 'This record is read-only for your account.' }, 403, origin || '');
      const body = await readJson(request);
      if (canonicalKind(existing.kind) === 'tasks' && Object.hasOwn(payloadObject(existing), 'taskVisibility') && Object.hasOwn(body, 'expectedTaskRevision') && (typeof body.expectedTaskRevision !== 'string' || body.expectedTaskRevision !== await taskRevision(existing))) return json({ error: 'Task changed. Refresh and try again.' }, 409, origin || '');
      if (existing.action === 'pay_month_correction' && body.action !== 'pay_month_correction') return json({ error: 'A pay-month correction cannot change record type' }, 400, origin || '');
      if (existing.action === 'pay_month_correction') validatePayMonthCorrection(body, new Date(), payPeriods, identity);
      validatePortalRequestMutation(body, existing, identity);
      const input = normaliseInput({ ...body, recordId }, (identity.isAdmin || identity.isSubmissionAdmin || (identity.isOperationsAdmin && existing.kind !== 'timesheets' && existing.kind !== 'clock') || (existing.kind === 'job-cards' && identity.isJobCardAdmin)) ? { ...identity, name: existing.employee_name } : identity, existing, env, payPeriods);
      const result = await saveRecord(env, input, identity, existing);
      return json({ ok: true, record_id: input.recordId, ...result }, 200, origin || '');
    }
    if (request.method === 'DELETE') {
      const managedTask = canonicalKind(existing.kind) === 'tasks' && Object.hasOwn(payloadObject(existing), 'taskVisibility');
      if (managedTask && url.searchParams.has('expectedTaskRevision') && url.searchParams.get('expectedTaskRevision') !== await taskRevision(existing)) return json({ error: 'Task changed. Refresh and try again.' }, 409, origin || '');
      if (!managedTask && identity.isSubmissionAdmin === true && !isOwnerRecord(identity, existing)) return json({ error: 'Submission managers can edit records but cannot delete another employee’s submission.' }, 403, origin || '');
      // The calendar passes ?day for a single-day action. The record-level
      // soft delete below must never turn that request into a weekly delete.
      if (url.searchParams.has('day') && (existing.kind === 'timesheets' || existing.kind === 'clock')) {
        return json({ error: 'Single-day deletion is not available from the calendar yet. Remove the day in the pay-month sheet editor.' }, 409, origin || '');
      }
      const result = await deleteRecord(env, existing, identity);
      return json({ ok: true, record_id: recordId, ...result }, 200, origin || '');
    }
  }
  return json({ error: 'Route not found' }, 404, origin || '');
}

export default {
  async fetch(request, env, ctx) {
    try {
      const response = await handle(request, env, ctx);
      // Task mutations only enqueue database operations. A bounded background
      // drain never holds up the user's save or implies provider confirmation.
      const path = new URL(request.url).pathname;
      const taskMutation = request.method !== 'GET' && response.ok &&
        (path === '/api/records' || path === '/api/tasks/legacy' || /^\/api\/records\/[^/]+$/.test(path) || /^\/api\/tasks\/[^/]+\/(?:progress|assignment)$/.test(path));
      if (taskMutation && env.DB && ctx?.waitUntil) {
        const provider = taskSyncProvider(env, () => sharePointGraphToken(env));
        if (provider) ctx.waitUntil(drainTaskSync(env.DB,provider).catch(() => null));
      }
      return response;
    } catch (error) {
      const status = Number(error && error.status) || 500;
      const message = error?.publicMessage || (status >= 500 ? 'GMT portal service is temporarily unavailable' : (error.message || 'Request failed'));
      const origin = allowedOrigin(request, env);
      return json({ error: message, ...(status === 429 && error?.retryAfter ? {retry_after_seconds:error.retryAfter} : {}) }, status, origin || '', status === 429 && error?.retryAfter ? {'retry-after':String(error.retryAfter)} : {});
    }
  },

  async scheduled(event, env, ctx) {
    const scheduledAt = new Date(Number(event?.scheduledTime || Date.now()));
    if (['private','all_staff'].includes(env.ENQUIRY_TASK_VISIBILITY)) ctx.waitUntil(processEnquiryTaskQueue(env, [...csvSet(env.TASK_STAFF_UPNS)]));
    const provider = taskSyncProvider(env, () => sharePointGraphToken(env));
    if (env.DB && provider) ctx.waitUntil(drainTaskSync(env.DB,provider).catch(() => null));
    if (shouldDispatchNow(scheduledAt, env)) ctx.waitUntil(dispatchQueued(env));
  }
};

export {
  receivablesReconciliationEndpoint,
  syncXeroJobCard,
  saveRecord,
  jobCardArchiveInvoiceLinkEndpoint,
  adminDispatchQueued,
  adminQueueStatus,
  normaliseInput,
  validatePortalRequestMutation,
  upgradeLegacyTaskCreation,
  migrateLegacyTask,
  validatePortalRequestDeletion,
  validateNoFutureWork,
  validatePayMonthCorrection,
  dispatchEndpoint,
  dispatchForm,
  dispatchQueued,
  parseQueuedAttachments,
  shouldDispatchNow,
  monthKeyInTimeZone,
  recordMonthKey,
  isCurrentPayMonthRecord,
  isCurrentMonthRecord,
  completionWeeks,
  completionSummary,
  staffDirectory,
  historyTitleDetails,
  normaliseUpstreamRecord,
  readSharePointHistory,
  historyRecordFingerprint,
  listRecords,
  removeShadowedUpstreamTasks,
  resolveTaskLinkedSource,
  projectRow,
  canViewAllRecords,
  canViewRecord,
  canAccessRecord,
  canReadHistoryRecord,
  upstreamHistoryScope,
  tokenIdentity,
  profileView,
  getProfileSettings,
  saveProfileSettings,
  xeroSettings,
  xeroOAuthStateMatches,
  xeroInvoiceProjection,
  xeroInvoicePayload,
  xeroInvoiceRecords,
  xeroInvoiceDeliveryStatus,
  xeroInvoicePaymentStatus,
  xeroInvoiceMutationPolicy,
  xeroAccountingRequest,
  refreshXeroAccessToken,
  listXeroInvoices,
  sharedReceivablesEndpoint,
  canonicalEstimateInput,
  correlateEstimateRecords,
  upsertEstimateIndex,
  listEstimateIndex,
  encryptXeroSecret,
  decryptXeroSecret
};
