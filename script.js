const CONFIG = window.GMT_APP_CONFIG || {};
const STORAGE_KEY = 'gmt_guest_timesheet_manual_draft_v2';
const DRAFT_CLEARED_KEY = 'gmt_guest_timesheet_draft_cleared_v1';
const HOLIDAY_PAID_MINUTES = 8 * 60;
const BASIC_DAY_MINUTES = 8 * 60;
const XLSX_SRC = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

const form = document.getElementById('timesheet-form');
const daysContainer = document.getElementById('days-container');
const summaryOutput = document.getElementById('summary-output');
const formError = document.getElementById('form-error');
const formToast = document.getElementById('form-toast');
const formToastMessage = document.getElementById('form-toast-message');
const formToastDashboard = document.getElementById('form-toast-dashboard');
const formToastDismiss = document.getElementById('form-toast-dismiss');
const timesheetPayMonthDisplay = document.getElementById('timesheet-pay-month-display');
const timesheetPeriodDisplay = document.getElementById('timesheet-period-display');
const addDayBtn = document.getElementById('add-day-btn');
const addWeekendBtn = document.getElementById('add-weekend-btn');
const generateDaysBtn = document.getElementById('generate-days-btn');
const includeWeekendsInput = document.getElementById('include-weekends');
const addAbsenceBtn = document.getElementById('add-absence-btn');
const absenceRangesEl = document.getElementById('absence-ranges');
const employeeName = document.getElementById('employee-name');
const employeeEmail = document.getElementById('employee-email');
const weekStart = document.getElementById('week-start');
const weekEnd = document.getElementById('week-end');
const absenceStart = document.getElementById('absence-start');
const absenceEnd = document.getElementById('absence-end');
const absenceReason = document.getElementById('absence-reason');
const saveDraftBtn = document.getElementById('save-draft-btn');
const clearDraftBtn = document.getElementById('clear-draft-btn');
const payloadInput = document.getElementById('timesheet-payload');
const calculatedSummaryInput = document.getElementById('calculated-summary');
const timesheetEntryTitle = document.getElementById('timesheet-entry-title');
const timesheetEntryCopy = document.getElementById('timesheet-entry-copy');
const timesheetEditStatus = document.getElementById('timesheet-edit-status');
const editSourceId = new URLSearchParams(window.location.search).get('edit') || '';
const requestedDay = (() => {
  const value = new URLSearchParams(window.location.search).get('day') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? '' : value;
})();

let dayCount = 0;
let absenceRanges = [];
let recalculateTimer = null;
let xlsxPromise = null;
let toastTimer = null;
let protectedEditLoaded = false;
let timesheetSubmitting = false;

function rowsForRequestedDay(rows) {
  const source = Array.isArray(rows) ? rows : [];
  if (!requestedDay || !source.length) return source;
  const hasRequestedDay = source.some((row) => String(row?.date || '').slice(0, 10) === requestedDay);
  if (!hasRequestedDay) return source;
  // Preserve every daily row in the pay-month submission, but expand only the
  // day that the user selected in the calendar. This also makes the behavior
  // deterministic when the editor is opened from a calendar label.
  return source.map((row) => ({ ...row, collapsed: String(row?.date || '').slice(0, 10) !== requestedDay }));
}

function applyPortalProfile(profile, force = false) {
  if (!profile || typeof profile !== 'object') return;
  // When Accounts opens an employee record, the employee fields are the
  // protected record's identity. A late auth/profile event must not replace
  // them with the editor's name or email.
  if (editSourceId && protectedEditLoaded) return;
  if (profile.name && (force || !employeeName.value.trim())) employeeName.value = profile.name;
  if ((profile.username || profile.notificationEmail) && (force || !employeeEmail.value.trim())) {
    employeeEmail.value = profile.username || profile.notificationEmail;
  }
  if (profile.name && timesheetEntryTitle && timesheetEntryCopy) {
    timesheetEntryTitle.textContent = 'Your timesheet';
    timesheetEntryCopy.textContent = 'Your GMT profile has filled in your name. Enter any dated timesheet; the app assigns each submission to the correct GMT pay-month workbook automatically.';
  }
}

function loadPortalProfile() {
  try {
    applyPortalProfile(JSON.parse(localStorage.getItem('gmt.portal.profile.v1') || '{}'));
  } catch {
    // A malformed local profile must not affect timesheet entry.
  }
}

function syncPortalProfileWhenReady() {
  // auth.js is deferred on this page, so the first profile read can happen
  // before the Entra redirect has restored the signed-in account. The auth
  // module dispatches gmtportalidentity as its primary signal; this promise
  // read is a second, race-safe pass for Safari page restores.
  const ready = window.GMT_PORTAL_AUTH_READY;
  if (ready && typeof ready.then === 'function') {
    ready.then(loadPortalProfile).catch(() => {});
  }
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function isoDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dateObj(value) {
  return value ? new Date(`${value}T00:00:00`) : null;
}

// Payroll routing is shared with the portal and clock forms. The 24 August
// cycle runs through Sunday 20 September 2026; payroll is processed Friday 18
// September (Pay Month 2026-09).
function payMonthKeyForDate(value) {
  const helper = window.GMTPayPeriods;
  return helper && typeof helper.payMonthKeyForDate === 'function'
    ? helper.payMonthKeyForDate(value)
    : String(value || '').slice(0, 7);
}

function payMonthKeyForWeek(weekStartValue, weekEndValue) {
  const helper = window.GMTPayPeriods;
  return helper && typeof helper.payMonthKeyForWeek === 'function'
    ? helper.payMonthKeyForWeek(weekStartValue, weekEndValue)
    : payMonthKeyForDate(weekStartValue || weekEndValue);
}

function currentPayMonthKey(value) {
  const date = value instanceof Date ? value : new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value || '';
  const month = parts.find((part) => part.type === 'month')?.value || '';
  const day = parts.find((part) => part.type === 'day')?.value || '';
  return year && month && day ? payMonthKeyForDate(`${year}-${month}-${day}`) : '';
}

function isCurrentPayMonthWeek(weekStartValue, weekEndValue, now) {
  const payMonth = payMonthKeyForWeek(weekStartValue, weekEndValue);
  return !!payMonth && payMonth === currentPayMonthKey(now);
}

function payMonthLabel(monthKey) {
  const date = dateObj(`${String(monthKey || '').slice(0, 7)}-01`);
  return date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(date)
    : 'Pay month';
}

function payPeriodLabelForDate(value) {
  const helper = window.GMTPayPeriods;
  return helper && typeof helper.periodLabelForDate === 'function'
    ? helper.periodLabelForDate(value)
    : '';
}

function dayName(value) {
  const date = dateObj(value);
  if (!date || Number.isNaN(date.getTime())) return '';
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][date.getDay()];
}

const timesheetRowPolicy = window.GMTTimesheetRows || {};

function isWeekendDate(value) {
  if (typeof timesheetRowPolicy.isWeekendDate === 'function') return timesheetRowPolicy.isWeekendDate(value);
  const date = dateObj(value);
  return !!date && !Number.isNaN(date.getTime()) && (date.getDay() === 0 || date.getDay() === 6);
}

function futureWorkDate(row) {
  return typeof timesheetRowPolicy.futureWorkDate === 'function'
    ? timesheetRowPolicy.futureWorkDate(row)
    : Boolean(row?.date && row.date > isoDate(new Date()) && !['Sick', 'Holiday', 'Un-Paid'].includes(row.absenceStatus));
}

function updateDayDateLimit(card) {
  const dateInput = card.querySelector('[data-field="date"]');
  const absence = card.querySelector('[data-field="absenceStatus"]')?.value || 'NA';
  if (!dateInput) return;
  if (absence === 'Sick' || absence === 'Holiday' || absence === 'Un-Paid') dateInput.removeAttribute('max');
  else dateInput.max = typeof timesheetRowPolicy.todayInLondon === 'function'
    ? timesheetRowPolicy.todayInLondon() : isoDate(new Date());
  card.classList.toggle('is-weekend', isWeekendDate(dateInput.value));
}

function isUntouchedWeekendRow(row) {
  if (typeof timesheetRowPolicy.isUntouchedWeekendRow === 'function') return timesheetRowPolicy.isUntouchedWeekendRow(row);
  if (!row || !isWeekendDate(row.date) || row.weekendEdited === true) return false;
  return (!row.start || row.start === '08:00' || (row.start === '09:00' && row.weekendEdited === false))
    && (row.finish || '17:00') === '17:00'
    && Number(row.lunchMinutes || 0) === 0
    && (row.absenceStatus || 'NA') === 'NA'
    && !String(row.description || '').trim();
}

function rangeIncludesWeekend(start, end) {
  if (typeof timesheetRowPolicy.rangeIncludesWeekend === 'function') return timesheetRowPolicy.rangeIncludesWeekend(start, end);
  const first = dateObj(start);
  const last = dateObj(end);
  if (!first || !last || first > last) return false;
  const cursor = new Date(first);
  while (cursor <= last) {
    if (cursor.getDay() === 0 || cursor.getDay() === 6) return true;
    cursor.setDate(cursor.getDate() + 1);
  }
  return false;
}

function parseTimeToMinutes(value) {
  if (!value) return null;
  const [hours, minutes] = String(value).split(':').map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return hours * 60 + minutes;
}

function normaliseBreakMinutes(value) {
  const minutes = Number(value || 0);
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440 ? minutes : 0;
}

function fmtMinutes(minutes) {
  const value = Math.round(Number(minutes || 0));
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}${Math.floor(abs / 60)}h ${pad(abs % 60)}m`;
}

function hours(minutes) {
  return Number((Number(minutes || 0) / 60).toFixed(2));
}

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function isFullDayAbsence(row) {
  return row.absenceStatus === 'Sick' || row.absenceStatus === 'Holiday' || row.absenceStatus === 'Un-Paid';
}

function breakLabel(minutes) {
  const value = normaliseBreakMinutes(minutes);
  return value ? `${value} minutes deducted` : 'No break';
}

function dateInRange(date, start, end) {
  return !!date && !!start && !!end && date >= start && date <= end;
}

function absenceForDate(date) {
  return absenceRanges.find((range) => dateInRange(date, range.start, range.end))?.reason || 'NA';
}

function hideToast() {
  window.clearTimeout(toastTimer);
  toastTimer = null;
  if (!formToast) return;
  formToast.hidden = true;
  formToast.classList.remove('portal-toast-success', 'portal-toast-error');
}

function showToast(message, success) {
  if (!formToast || !formToastMessage) return;
  window.clearTimeout(toastTimer);
  formToastMessage.textContent = message;
  formToast.classList.toggle('portal-toast-success', Boolean(success));
  formToast.classList.toggle('portal-toast-error', !success);
  if (formToastDashboard) formToastDashboard.hidden = !success;
  formToast.hidden = false;
  // Keep feedback visible long enough to read, then clear it automatically so
  // the form is not permanently covered by a stale status banner.
  toastTimer = window.setTimeout(hideToast, 3500);
}

function clearMessage() {
  formError.textContent = '';
  // Feedback is presented through the transient toast. Keep the legacy
  // inline node in the DOM for older integrations, but never leave a stale
  // banner in the form after the toast has disappeared.
  formError.hidden = true;
  formError.classList.add('hidden');
  formError.classList.remove('success');
  formError.classList.add('banner');
  hideToast();
}

function showError(message) {
  formError.textContent = message;
  formError.hidden = true;
  formError.classList.add('hidden');
  formError.classList.remove('success');
  formError.classList.add('banner');
  showToast(message, false);
}

function showSuccess(message) {
  formError.textContent = message;
  formError.hidden = true;
  formError.classList.add('hidden');
  formError.classList.remove('success', 'banner');
  showToast(message, true);
}

function periodDateLabel(value) {
  const date = dateObj(value);
  if (!date || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

function updatePeriodSummary() {
  const anchorDate = weekStart.value || isoDate(new Date());
  const payMonth = payMonthKeyForDate(anchorDate);
  const period = window.GMTPayPeriods && typeof window.GMTPayPeriods.periodForDate === 'function'
    ? window.GMTPayPeriods.periodForDate(anchorDate)
    : null;
  if (timesheetPayMonthDisplay) {
    timesheetPayMonthDisplay.textContent = payMonthLabel(payMonth);
  }
  if (timesheetPeriodDisplay) {
    const payrollFriday = period && (period.payrollFriday || period.payrollEnd || period.end);
    timesheetPeriodDisplay.textContent = period
      ? `Cycle start: ${period.start}. Cycle end: ${period.cycleEnd}. Payroll Friday: ${payrollFriday}. Entry dates route to Pay Month ${payMonthLabel(payMonth)}.`
      : 'The cycle dates, payroll Friday and pay month are assigned automatically from the dates you enter.';
  }
}

function defaultDateForNextDay() {
  const rows = [...daysContainer.querySelectorAll('.day-card')]
    .map((card) => card.querySelector('[data-field="date"]')?.value || '')
    .filter(Boolean)
    .sort();
  const candidate = rows.length ? dateObj(rows[rows.length - 1]) : dateObj(weekStart.value);
  if (!candidate) return '';
  if (rows.length) candidate.setDate(candidate.getDate() + 1);
  const includeWeekend = Boolean(includeWeekendsInput?.checked);
  while (!includeWeekend && isWeekendDate(isoDate(candidate))) candidate.setDate(candidate.getDate() + 1);
  return isoDate(candidate);
}

function nextWeekendDate() {
  const existing = new Set([...daysContainer.querySelectorAll('[data-field="date"]')].map((input) => input.value).filter(Boolean));
  const first = dateObj(weekStart.value) || new Date();
  const candidate = new Date(first);
  for (let offset = 0; offset < 370; offset += 1) {
    const value = isoDate(candidate);
    if (isWeekendDate(value) && !existing.has(value)) return value;
    candidate.setDate(candidate.getDate() + 1);
  }
  return '';
}

function initialiseWeekDates() {
  if (weekStart.value && weekEnd.value) {
    updatePeriodSummary();
    return;
  }
  const todayKey = typeof timesheetRowPolicy.todayInLondon === 'function' ? timesheetRowPolicy.todayInLondon() : isoDate(new Date());
  const today = dateObj(todayKey) || new Date();
  const mondayOffset = (today.getDay() + 6) % 7;
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  monday.setDate(monday.getDate() - mondayOffset);
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  if (!weekStart.value) weekStart.value = isoDate(monday);
  if (!weekEnd.value) weekEnd.value = isoDate(sunday);
  updatePeriodSummary();
}

function initialiseAbsenceDates() {
  const defaultDate = requestedDay || (typeof timesheetRowPolicy.todayInLondon === 'function' ? timesheetRowPolicy.todayInLondon() : isoDate(new Date()));
  if (!absenceStart.value) absenceStart.value = defaultDate;
  if (!absenceEnd.value) absenceEnd.value = defaultDate;
}

function applyRequestedDayPeriod() {
  if (!requestedDay) return;
  const selected = dateObj(requestedDay);
  if (!selected || Number.isNaN(selected.getTime())) return;
  const mondayOffset = (selected.getDay() + 6) % 7;
  const monday = new Date(selected);
  monday.setDate(monday.getDate() - mondayOffset);
  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);
  weekStart.value = isoDate(monday);
  weekEnd.value = isoDate(sunday);
  updatePeriodSummary();
}

function focusRequestedDay() {
  if (!requestedDay || !daysContainer) return;
  const card = daysContainer.querySelector(`[data-day-date="${requestedDay}"]`) || daysContainer.querySelector(`#day-${requestedDay}`);
  if (!card) return;
  card.classList.add('is-requested-day');
  const dateInput = card.querySelector('[data-field="date"]');
  try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) { card.scrollIntoView(); }
  if (dateInput && typeof dateInput.focus === 'function') dateInput.focus({ preventScroll: true });
}

function renderAbsenceRanges() {
  if (!absenceRanges.length) {
    absenceRangesEl.innerHTML = '<p class="small-text">No absence periods marked.</p>';
    return;
  }
  absenceRangesEl.innerHTML = absenceRanges.map((range, index) => `
    <div class="absence-chip absence-chip-${range.reason.toLowerCase().replace(/\s+/g, '-')}">
      <span>${escapeHtml(range.reason)}: ${escapeHtml(range.start)} to ${escapeHtml(range.end)}</span>
      <button type="button" data-remove-absence="${index}" aria-label="Remove absence period">Remove</button>
    </div>
  `).join('');
}

function renderRows(rows) {
  daysContainer.innerHTML = '';
  dayCount = 0;
  rows.forEach(addDay);
  recalculate();
}

function addDay(data = {}) {
  dayCount += 1;
  const index = dayCount;
  const dateValue = data.date || defaultDateForNextDay();
  const weekendEdited = isWeekendDate(dateValue)
    && (data.weekendEdited === true || (data.weekendEdited !== false && !isUntouchedWeekendRow({ ...data, date: dateValue })));
  const absenceStatus = data.absenceStatus || 'NA';
  const startValue = data.start ?? '09:00';
  const finishValue = data.finish ?? '17:00';
  const breakMinutes = normaliseBreakMinutes(data.lunchMinutes);
  const card = document.createElement('article');
  card.className = data.collapsed ? 'day-card is-collapsed' : 'day-card';
  card.dataset.dayIndex = String(index);
  card.dataset.weekendEdited = weekendEdited ? 'true' : 'false';
  if (dateValue) {
    card.dataset.dayDate = String(dateValue);
    card.id = `day-${String(dateValue)}`;
  }
  card.innerHTML = `
    <div class="day-card-header">
      <button type="button" class="collapse-day" aria-expanded="${data.collapsed ? 'false' : 'true'}" aria-controls="day_body_${index}">
        <span class="collapse-icon" aria-hidden="true">${data.collapsed ? '+' : '^'}</span>
        <span class="sr-only">Toggle day ${index}</span>
      </button>
      <div class="day-title-block">
        <h3>Day ${index}</h3>
        <p class="day-mini-summary">Not filled in yet</p>
      </div>
      <button type="button" class="icon-btn remove-day" aria-label="Remove day ${index}">Remove</button>
    </div>
    <div class="day-card-body" id="day_body_${index}">
      <div class="form-grid day-grid compact-grid core-fields">
        <label>Date
          <input type="date" name="day_${index}_date" data-field="date" value="${escapeHtml(dateValue)}">
        </label>
        <label>Start
          <input type="time" name="day_${index}_start" data-field="start" value="${escapeHtml(startValue)}">
        </label>
        <label>Finish
          <input type="time" name="day_${index}_finish" data-field="finish" value="${escapeHtml(finishValue)}">
        </label>
        <label>Break (minutes)
          <input type="number" name="day_${index}_break" data-field="lunchHad" min="0" max="1440" step="1" inputmode="numeric" value="${breakMinutes}">
        </label>
        <label>Absence reason
          <select name="day_${index}_absence_status" data-field="absenceStatus">
            <option value="NA" ${absenceStatus === 'NA' ? 'selected' : ''}>NA</option>
            <option value="Sick" ${absenceStatus === 'Sick' ? 'selected' : ''}>Sick</option>
            <option value="Holiday" ${absenceStatus === 'Holiday' ? 'selected' : ''}>Holiday</option>
            <option value="Time Off" ${absenceStatus === 'Time Off' ? 'selected' : ''}>Time Off</option>
            <option value="Un-Paid" ${absenceStatus === 'Un-Paid' ? 'selected' : ''}>Un-Paid</option>
          </select>
        </label>
      </div>
      <label class="finish-next-day-option">Finish is next day
        <input type="checkbox" name="day_${index}_finish_next_day" data-field="finishNextDay" ${data.finishNextDay === true ? 'checked' : ''}>
      </label>
      <details class="additional-fields">
        <summary>Additional fields <span>optional</span></summary>
        <div class="additional-fields-body">
          <p class="small-text absence-help">Holiday pays 8h basic. Sick is recorded for payroll/admin. Time Off can only be used when worked time is less than 8h.</p>
          <label>Notes
            <textarea data-field="description" name="day_${index}_description" rows="3" placeholder="Optional notes">${escapeHtml(data.description || '')}</textarea>
          </label>
        </div>
      </details>
    </div>
    <div class="day-result" aria-live="polite"></div>
  `;
  daysContainer.appendChild(card);
  applyAbsenceState(card);
  updateDayDateLimit(card);
  syncCardCollapse(card);
}

function syncCardCollapse(card) {
  const collapsed = card.classList.contains('is-collapsed');
  const body = card.querySelector('.day-card-body');
  const result = card.querySelector('.day-result');
  const button = card.querySelector('.collapse-day');
  const icon = card.querySelector('.collapse-icon');
  if (body) body.hidden = collapsed;
  if (result) result.hidden = collapsed;
  if (button) button.setAttribute('aria-expanded', String(!collapsed));
  if (icon) icon.textContent = collapsed ? '+' : '^';
}

function toggleDayCard(card, forceCollapsed = null) {
  const collapsed = forceCollapsed === null ? !card.classList.contains('is-collapsed') : forceCollapsed;
  card.classList.toggle('is-collapsed', collapsed);
  syncCardCollapse(card);
}

function applyAbsenceState(card) {
  const status = card.querySelector('[data-field="absenceStatus"]')?.value || 'NA';
  const locked = status === 'Sick' || status === 'Holiday';
  card.classList.toggle('is-absence', status !== 'NA');
  card.classList.remove('absence-sick', 'absence-holiday', 'absence-time-off');
  if (status !== 'NA') card.classList.add(`absence-${status.toLowerCase().replace(/\s+/g, '-')}`);
  updateDayDateLimit(card);
  ['start', 'finish', 'lunchHad'].forEach((field) => {
    const input = card.querySelector(`[data-field="${field}"]`);
    if (!input) return;
    input.disabled = locked;
    if (locked) input.value = field === 'lunchHad' ? '0' : '';
  });
}

function rowFromCard(card, index) {
    const get = (field) => card.querySelector(`[data-field="${field}"]`);
    const lunchMinutes = normaliseBreakMinutes(get('lunchHad')?.value);
    return {
      label: `Day ${index + 1}`,
      collapsed: card.classList.contains('is-collapsed'),
      weekendEdited: card.dataset.weekendEdited === 'true',
      date: get('date')?.value || '',
      start: get('start')?.value || '',
      finish: get('finish')?.value || '',
      finishNextDay: Boolean(get('finishNextDay')?.checked),
      lunchHad: lunchMinutes > 0,
      lunchMinutes,
      absenceStatus: get('absenceStatus')?.value || 'NA',
      description: get('description')?.value || ''
    };
}

function getRows() {
  return [...daysContainer.querySelectorAll('.day-card')].map(rowFromCard);
}

function effectiveWeekEnd(rows = getRows()) {
  const dates = (Array.isArray(rows) ? rows : []).map((row) => row.date).filter(Boolean).sort();
  return dates[dates.length - 1] || weekEnd.value || '';
}

function pruneUntouchedWeekendCards() {
  const removable = [...daysContainer.querySelectorAll('.day-card')]
    .filter((card, index) => isUntouchedWeekendRow(rowFromCard(card, index)));
  removable.forEach((card) => card.remove());
  return removable.length;
}

function clockTime(minutes) {
  const value = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function resolveFinishTime(row) {
  const start = parseTimeToMinutes(row.start);
  const finish = parseTimeToMinutes(row.finish);
  if (start === null || finish === null) return { minutes: finish, finish: row.finish, correction: '', nextDay: false };
  if (row.finishNextDay === true) return { minutes: finish + 1440, finish: row.finish, correction: '', nextDay: true };
  if (finish >= start) return { minutes: finish, finish: row.finish, correction: row.finishCorrection || '', nextDay: false };

  // Older entries often used a 12-hour clock without an AM/PM marker. Treat
  // the finish as PM only when that gives a plausible same-day shift of at
  // most 16 hours. Longer ambiguous entries remain next-day shifts.
  const pmEquivalent = finish + 12 * 60;
  if (pmEquivalent > start && pmEquivalent < 1440 && pmEquivalent - start <= 16 * 60) {
    return { minutes: pmEquivalent, finish: clockTime(pmEquivalent), correction: 'PM equivalent', nextDay: false };
  }
  return { minutes: finish + 1440, finish: row.finish, correction: '', nextDay: true };
}

function rawShiftMinutes(row) {
  const start = parseTimeToMinutes(row.start);
  const finish = resolveFinishTime(row).minutes;
  if (start === null || finish === null) return null;
  return finish - start;
}

function workedMinutes(row) {
  if (isFullDayAbsence(row)) return 0;
  const raw = rawShiftMinutes(row);
  if (raw === null) return null;
  const total = raw - normaliseBreakMinutes(row.lunchMinutes);
  return total >= 0 ? total : null;
}

function splitSaturday(row) {
  const start = parseTimeToMinutes(row.start);
  let finish = resolveFinishTime(row).minutes;
  if (start === null || finish === null) return { basic: 0, ot15: 0, ot20: 0, total: null, workedActual: null };
  const cutoff = 13 * 60;
  let before = Math.max(0, Math.min(finish, cutoff) - start);
  let after = Math.max(0, finish - Math.max(start, cutoff));
  let lunch = normaliseBreakMinutes(row.lunchMinutes);
  const fromAfter = Math.min(after, lunch);
  after -= fromAfter;
  lunch -= fromAfter;
  before -= Math.min(before, lunch);
  return { basic: 0, ot15: before, ot20: after, total: before + after, workedActual: before + after };
}

function calculateRows(rows) {
  return rows.map((row) => {
    const finishResolution = resolveFinishTime(row);
    const calculatedRow = {
      ...row,
      ...(finishResolution.correction === 'PM equivalent' ? { sourceFinish: row.sourceFinish || row.finish } : {}),
      finish: finishResolution.finish,
      finishCorrection: finishResolution.correction,
      finishNextDay: finishResolution.nextDay
    };
    const day = dayName(row.date);
    if (futureWorkDate(row)) {
      return { ...calculatedRow, dayName: day, workedActual: null, total: null, basic: 0, ot15: 0, ot20: 0, absent: false, error: `${row.date} is in the future. Only Sick, Holiday or Un-Paid can be entered ahead of time.` };
    }
    if (row.absenceStatus === 'Un-Paid') {
      const numeric = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
      const sourceHours = numeric(row.reportedWorkedHours) ? Number(row.reportedWorkedHours)
        : numeric(row.workedHours) ? Number(row.workedHours) : null;
      const clockMinutes = rawShiftMinutes(row);
      const sourceMinutes = numeric(row.reportedWorkedMinutes) ? Number(row.reportedWorkedMinutes)
        : numeric(row.workedMinutes) ? Number(row.workedMinutes)
          : clockMinutes === null ? (sourceHours === null ? null : sourceHours * 60)
            : Math.max(0, clockMinutes - normaliseBreakMinutes(row.lunchMinutes));
      const reportedWorkedHours = sourceHours === null && sourceMinutes !== null ? sourceMinutes / 60 : sourceHours;
      return { ...calculatedRow, dayName: day, reportedWorkedMinutes: sourceMinutes, reportedWorkedHours, workedMinutes: 0, workedHours: 0, totalMinutes: 0, workedActual: 0, total: 0, basic: 0, basicHours: 0, ot15: 0, ot15Hours: 0, ot20: 0, ot20Hours: 0, weightedHours: 0, appliedBasic: 0, appliedOt15: 0, appliedOt20: 0, appliedTotal: 0, absent: true, note: 'Un-Paid time off records zero payable hours.' };
    }
    if (row.absenceStatus === 'Holiday') {
      return { ...calculatedRow, dayName: day, workedActual: 0, total: HOLIDAY_PAID_MINUTES, basic: HOLIDAY_PAID_MINUTES, ot15: 0, ot20: 0, absent: true, note: 'Holiday counts as 8h basic.' };
    }
    if (row.absenceStatus === 'Sick') {
      return { ...calculatedRow, dayName: day, workedActual: 0, total: 0, basic: 0, ot15: 0, ot20: 0, absent: true, note: 'Sick day recorded. Sick entitlement must be handled by admin/payroll.' };
    }
    const startMinutes = parseTimeToMinutes(row.start);
    const finishMinutes = finishResolution.minutes;
    if (startMinutes !== null && finishMinutes !== null && startMinutes === finishMinutes) {
      return { ...calculatedRow, dayName: day, workedActual: null, total: null, basic: 0, ot15: 0, ot20: 0, absent: false, error: 'Start and finish cannot be the same time.' };
    }
    const actual = workedMinutes(row);
    if (actual === null) {
      return { ...calculatedRow, dayName: day, workedActual: null, total: null, basic: 0, ot15: 0, ot20: 0, absent: false, error: 'Start and finish are required unless absence reason is Sick or Holiday.' };
    }
    if (row.absenceStatus === 'Time Off') {
      return { ...calculatedRow, dayName: day, workedActual: actual, total: actual, basic: actual, ot15: 0, ot20: 0, absent: false, note: 'Time Off records the completed worked hours only.' };
    }
    if (day === 'Sunday') return { ...calculatedRow, dayName: day, workedActual: actual, total: actual, basic: 0, ot15: 0, ot20: actual, absent: false, note: 'Sunday is OT x2.0.' };
    if (day === 'Saturday') return { ...calculatedRow, dayName: day, ...splitSaturday(row), absent: false, note: 'Saturday before 1pm is OT x1.5; after 1pm is OT x2.0.' };
    const basic = Math.min(actual, BASIC_DAY_MINUTES);
    const ot15 = Math.max(0, actual - BASIC_DAY_MINUTES);
    return { ...calculatedRow, dayName: day, workedActual: actual, total: actual, basic, ot15, ot20: 0, absent: false, note: ot15 ? 'Weekday: up to 8h basic plus daily excess as OT x1.5.' : 'Weekday hours equal finish minus start and break.' };
  });
}

function applyWeeklyOvertimeThreshold(rows) {
  const weekdayNames = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
  const weekdayBasic = rows.reduce((sum, row) => sum + (weekdayNames.has(row.dayName) ? (row.basic || 0) : 0), 0);
  const allowOvertime = weekdayBasic >= 40 * 60;
  return rows.map((row) => {
    const potentialOt15 = row.ot15 || 0;
    const potentialOt20 = row.ot20 || 0;
    const appliedOt15 = allowOvertime ? potentialOt15 : 0;
    const appliedOt20 = allowOvertime ? potentialOt20 : 0;
    const appliedBasic = (row.basic || 0) + (allowOvertime ? 0 : potentialOt15 + potentialOt20);
    const overtimeHeld = !allowOvertime && (potentialOt15 > 0 || potentialOt20 > 0);
    return {
      ...row,
      weekdayBasicThreshold: weekdayBasic,
      appliedBasic,
      appliedOt15,
      appliedOt20,
      appliedTotal: appliedBasic + appliedOt15 + appliedOt20,
      overtimeHeld
    };
  });
}

function totalsFor(rows) {
  return rows.reduce((acc, row) => {
    acc.workedActual += row.workedActual || 0;
    acc.total += row.appliedTotal ?? row.total ?? 0;
    acc.basic += row.appliedBasic ?? row.basic ?? 0;
    acc.ot15 += row.appliedOt15 ?? row.ot15 ?? 0;
    acc.ot20 += row.appliedOt20 ?? row.ot20 ?? 0;
    if (row.absent) acc.absent += 1;
    if (row.absenceStatus === 'Holiday') acc.holiday += 1;
    if (row.absenceStatus === 'Sick') acc.sick += 1;
    if (row.absenceStatus === 'Time Off') acc.timeOff += 1;
    if (row.absenceStatus === 'Un-Paid') acc.unpaid += 1;
    if (row.error) acc.errors.push(`${row.label}: ${row.error}`);
    return acc;
  }, { workedActual: 0, total: 0, basic: 0, ot15: 0, ot20: 0, absent: 0, holiday: 0, sick: 0, timeOff: 0, unpaid: 0, errors: [] });
}

function statusFor(row) {
  if (row.error) return 'Check';
  if (row.absenceStatus === 'Sick' || row.absenceStatus === 'Holiday' || row.absenceStatus === 'Un-Paid') return 'Absent';
  return 'Recorded';
}

function categoryFor(row) {
  if (row.error) return 'Issue';
  if (row.absenceStatus === 'Holiday') return 'Holiday';
  if (row.absenceStatus === 'Sick') return 'Sick';
  if (row.absenceStatus === 'Time Off') return 'Time Off';
  if (row.absenceStatus === 'Un-Paid') return 'Un-Paid';
  if (row.dayName === 'Sunday') return 'Sunday OT x2.0';
  if (row.dayName === 'Saturday') return 'Saturday OT';
  if ((row.ot15 || 0) > 0) return 'Weekday OT x1.5';
  return 'Basic day';
}

function weightedFor(row) {
  return hours(row.appliedBasic ?? row.basic) + hours(row.appliedOt15 ?? row.ot15) * 1.5 + hours(row.appliedOt20 ?? row.ot20) * 2;
}

function updateMiniSummary(card, row) {
  const summary = card.querySelector('.day-mini-summary');
  const bits = [];
  if (row.dayName) bits.push(row.dayName);
  if (row.date) bits.push(row.date);
  if (row.absenceStatus !== 'NA') bits.push(row.absenceStatus);
  if (!isFullDayAbsence(row) && (row.start || row.finish)) bits.push(`${row.start || '?'}-${row.finish || '?'}${row.finishNextDay ? ' next day' : ''}`);
  if (!isFullDayAbsence(row) && row.lunchMinutes) bits.push(breakLabel(row.lunchMinutes));
  summary.textContent = bits.length ? bits.join(' · ') : 'Not filled in yet';
}

function resultPill(label, minutes, className = '') {
  const classAttr = className ? ` class="${className}"` : '';
  return `<span${classAttr}>${escapeHtml(label)} - ${fmtMinutes(minutes)}</span>`;
}

function resultPills(row) {
  const finishNote = row.finishCorrection === 'PM equivalent'
    ? `<span class="pill warn">Finish treated as ${escapeHtml(row.finish)} (PM equivalent)</span>`
    : row.finishNextDay
      ? '<span class="pill warn">Finish is next day</span>'
      : '';
  return [
    finishNote,
    resultPill('Worked', row.workedActual),
    resultPill('Basic', row.appliedBasic ?? row.basic),
    resultPill('OT 1.5', row.appliedOt15 ?? row.ot15),
    resultPill('OT 2.0', row.appliedOt20 ?? row.ot20)
  ].join('');
}

function recalculate() {
  const calculated = applyWeeklyOvertimeThreshold(calculateRows(getRows()));
  const totals = totalsFor(calculated);
  calculated.forEach((row, index) => {
    const card = daysContainer.querySelectorAll('.day-card')[index];
    if (!card) return;
    const output = card.querySelector('.day-result');
    updateMiniSummary(card, row);
    if (row.error) output.innerHTML = `<span class="pill bad">${escapeHtml(row.error)}</span>`;
    else if (row.absenceStatus === 'Holiday') output.innerHTML = `<span class="pill warn">Holiday</span>${resultPills(row)}`;
    else if (row.absenceStatus === 'Sick') output.innerHTML = `<span class="pill warn">Sick</span>${resultPills(row)}`;
    else output.innerHTML = `<span class="pill">${escapeHtml(row.dayName || 'No date')}</span>${resultPills(row)}`;
  });
  const weighted = totals.basic / 60 + (totals.ot15 / 60) * 1.5 + (totals.ot20 / 60) * 2;
  summaryOutput.innerHTML = `
    <div><strong>Worked hours</strong><span>${fmtMinutes(totals.workedActual)}</span></div>
    <div><strong>Basic</strong><span>${fmtMinutes(totals.basic)}</span></div>
    <div><strong>OT x1.5</strong><span>${fmtMinutes(totals.ot15)}</span></div>
    <div><strong>OT x2.0</strong><span>${fmtMinutes(totals.ot20)}</span></div>
    <div><strong>Weighted hours</strong><span>${weighted.toFixed(2)}h</span></div>
    <div><strong>Holiday days</strong><span>${totals.holiday}</span></div>
    <div><strong>Sick days</strong><span>${totals.sick}</span></div>
    <div><strong>Time Off days</strong><span>${totals.timeOff}</span></div>
    <div><strong>Un-Paid days</strong><span>${totals.unpaid}</span></div>
  `;
  const payload = { employeeName: employeeName.value.trim(), employeeEmail: employeeEmail.value.trim(), weekStart: weekStart.value, weekEnd: weekEnd.value, absenceRanges, totals: { ...totals, weightedHours: weighted }, rows: calculated };
  payloadInput.value = JSON.stringify(payload);
  calculatedSummaryInput.value = `Worked ${fmtMinutes(totals.workedActual)} | Basic ${fmtMinutes(totals.basic)} | OT x1.5 ${fmtMinutes(totals.ot15)} | OT x2.0 ${fmtMinutes(totals.ot20)} | Weighted ${weighted.toFixed(2)}h | Holiday ${totals.holiday} | Sick ${totals.sick} | Time Off ${totals.timeOff} | Un-Paid ${totals.unpaid}`;
  return { calculated, totals, weighted };
}

function scheduleRecalculate() {
  window.clearTimeout(recalculateTimer);
  recalculateTimer = window.setTimeout(recalculate, 120);
}

function addAbsenceRange() {
  clearMessage();
  if (!absenceStart.value || !absenceEnd.value) return showError('Choose an absence start and end date.');
  if (dateObj(absenceStart.value) > dateObj(absenceEnd.value)) return showError('Absence start must be before or equal to absence end.');
  absenceRanges.push({ start: absenceStart.value, end: absenceEnd.value, reason: absenceReason.value });
  renderAbsenceRanges();
  generateDaysFromRange(true);
}

function generateDaysFromRange(preserveRows = false) {
  clearMessage();
  if (!weekStart.value || !weekEnd.value) initialiseWeekDates();
  if (!weekStart.value || !weekEnd.value) return showError('The current pay-month period could not be generated. Refresh and try again.');
  const start = dateObj(weekStart.value);
  const end = dateObj(weekEnd.value);
  if (start > end) return showError('Week starting must be before or equal to week ending.');
  const existing = preserveRows ? new Map(getRows().map((row) => [row.date, row])) : new Map();
  const keepEditedWeekend = [...existing.values()].some((row) => isWeekendDate(row.date) && !isUntouchedWeekendRow(row));
  const markedWeekendAbsence = absenceRanges.some((range) => rangeIncludesWeekend(range.start, range.end));
  const includeWeekend = Boolean(includeWeekendsInput?.checked) || keepEditedWeekend || markedWeekendAbsence;
  const generatedDates = typeof timesheetRowPolicy.weekDates === 'function'
    ? timesheetRowPolicy.weekDates(weekStart.value, includeWeekend)
    : (() => {
      const dates = [];
      const cursor = new Date(start);
      const count = includeWeekend ? 7 : 5;
      for (let index = 0; index < count; index += 1) {
        dates.push(isoDate(cursor));
        cursor.setDate(cursor.getDate() + 1);
      }
      return dates;
    })();
  const today = typeof timesheetRowPolicy.todayInLondon === 'function' ? timesheetRowPolicy.todayInLondon() : isoDate(new Date());
  const visibleDates = generatedDates.filter((date) => date <= today || ['Sick', 'Holiday'].includes(absenceForDate(date)) || existing.has(date));
  const preferredDate = visibleDates.includes(requestedDay) ? requestedDay : (visibleDates.includes(today) ? today : visibleDates[0]);
  const rows = visibleDates.map((date) => {
    const reason = absenceForDate(date);
    const previous = existing.get(date);
    return { ...(previous || {}), date, absenceStatus: reason, collapsed: previous ? previous.collapsed : date !== preferredDate };
  });
  renderRows(rows);
  updatePeriodSummary();
}

function ensureXlsxLoaded() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxPromise) {
    const script = document.createElement('script');
    script.src = XLSX_SRC;
    script.async = true;
    xlsxPromise = new Promise((resolve, reject) => {
      script.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error('Excel generator loaded but was not available.'));
      script.onerror = () => reject(new Error('Could not load Excel generator. Please check the connection and try again.'));
      document.head.appendChild(script);
    }).catch((error) => {
      script.remove();
      xlsxPromise = null;
      throw error;
    });
  }
  return xlsxPromise;
}

function allRowsForExport(calculated) {
  const { startDate, endDate } = submittedDateBounds(calculated);
  const payMonth = payMonthKeyForWeek(startDate, endDate);
  return calculated.map((row) => ({
    Status: statusFor(row),
    Category: categoryFor(row),
    'Pay month': payMonth,
    'Week start': startDate,
    'Week end': endDate,
    Day: row.label,
    Date: row.date,
    Weekday: row.dayName,
    Start: row.start,
    Finish: row.finish,
    Break: breakLabel(row.lunchMinutes),
    'Absence reason': row.absenceStatus || 'NA',
    'Worked hours': hours(row.workedActual),
    'Basic hours': hours(row.appliedBasic ?? row.basic),
    'OT x1.5 hours': hours(row.appliedOt15 ?? row.ot15),
    'OT x2.0 hours': hours(row.appliedOt20 ?? row.ot20),
    'Weighted hours': Number(weightedFor(row).toFixed(2)),
    Note: [
      row.finishCorrection === 'PM equivalent' ? `Finish ${row.sourceFinish || '?'} interpreted as ${row.finish} (PM equivalent).` : '',
      row.finishNextDay ? 'Finish is on the next day.' : '',
      row.note || row.error || row.description || '',
      row.overtimeHeld ? 'Overtime calculated on this day but counted as basic because Monday-Friday basic total is below 40h.' : ''
    ].filter(Boolean).join(' ')
  }));
}

function buildWorkbook(calculated, totals, weighted) {
  const { startDate, endDate } = submittedDateBounds(calculated);
  const payMonth = payMonthKeyForWeek(startDate, endDate);
  const period = window.GMTPayPeriods && typeof window.GMTPayPeriods.periodForDate === 'function'
    ? window.GMTPayPeriods.periodForDate(startDate || endDate)
    : null;
  const allRows = allRowsForExport(calculated);
  const totalsRows = [
    ['GMT Pay-month Timesheet Submission'],
    [],
    ['Employee', employeeName.value.trim()],
    ['Employee email', employeeEmail.value.trim()],
    ['Pay month', payMonth],
    ['Pay month label', payMonthLabel(payMonth)],
    ['Timesheet cycle start', period?.start || ''],
    ['Timesheet cycle end', period?.cycleEnd || ''],
    ['Payroll Friday (Accounts processing date)', period?.payrollFriday || period?.payrollEnd || period?.end || ''],
    ['Week start', startDate],
    ['Week end', endDate],
    [],
    ['Metric', 'Hours / Count'],
    ['Worked hours', hours(totals.workedActual)],
    ['Basic hours', hours(totals.basic)],
    ['OT x1.5 hours', hours(totals.ot15)],
    ['OT x2.0 hours', hours(totals.ot20)],
    ['Weighted hours', Number(weighted.toFixed(2))],
    ['Holiday days', totals.holiday],
    ['Sick days', totals.sick],
    ['Time Off days', totals.timeOff]
  ];
  const notesRows = [
    ['GMT Timesheet Notes'],
    [],
    ['Day', 'Date', 'Weekday', 'Category', 'Absence reason', 'Break', 'Note', 'Issue'],
    ...calculated.filter((row) => row.note || row.error || row.description || row.absenceStatus !== 'NA').map((row) => [
      row.label,
      row.date,
      row.dayName,
      categoryFor(row),
      row.absenceStatus || 'NA',
      breakLabel(row.lunchMinutes),
      row.description || row.note || '',
      row.error || ''
    ])
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(allRows), 'All');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(totalsRows), 'Totals');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(notesRows), 'Notes');
  const array = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  return new File([array], `GMT Timesheet - ${employeeName.value.trim() || 'Employee'} - Pay Month ${payMonth || 'unspecified'} - Week ${startDate || 'unspecified'}.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

function buildCsvFile(calculated, submissionId) {
  const rows = allRowsForExport(calculated).map((row) => ({
    Employee: employeeName.value.trim(),
    'Employee email': employeeEmail.value.trim(),
    ...row,
    'Source record ID': `${submissionId}|${row.Date}`
  }));
  const header = Object.keys(rows[0] || {});
  const csv = [header, ...rows.map((row) => header.map((key) => row[key]))].map((row) => row.map(csvEscape).join(',')).join('\r\n');
  const { startDate, endDate } = submittedDateBounds(calculated);
  const payMonth = payMonthKeyForWeek(startDate, endDate);
  return new File([csv], `GMT Timesheet - ${employeeName.value.trim() || 'Employee'} - Pay Month ${payMonth || 'unspecified'} - Week ${startDate || 'unspecified'}.csv`, { type: 'text/csv' });
}

function setFileInputFiles(input, files) {
  const dataTransfer = new DataTransfer();
  files.forEach((file) => dataTransfer.items.add(file));
  input.files = dataTransfer.files;
}

function fileToBase64(file) {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  });
}

async function queueCorrectionAttachments(recordId, files) {
  if (!window.GMTPortalApi || typeof window.GMTPortalApi.queueAttachments !== 'function') {
    throw new Error('Protected correction queue is unavailable. Please try again or contact Accounts.');
  }
  const attachments = await Promise.all(files.map(async ({ fieldName, file }) => ({
    fieldName,
    fileName: file.name,
    contentType: file.type,
    sizeBytes: file.size,
    contentBase64: await fileToBase64(file)
  })));
  try {
    return await window.GMTPortalApi.queueAttachments(recordId, attachments);
  } catch (error) {
    // The durable protected record is the source of truth for portal edits.
    // Older Worker deployments do not expose the optional binary attachment
    // queue route; that must not turn a successfully saved correction into a
    // false delivery failure. A configured queue still propagates real errors.
    if (Number(error && error.status) === 404 || /route not found|attachment queue/i.test(String(error && error.message || ''))) {
      return { skipped: true, reason: 'attachment-queue-unavailable' };
    }
    throw error;
  }
}

function localPortalProfile() {
  try {
    const value = JSON.parse(localStorage.getItem('gmt.portal.profile.v1') || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function draftStorageKey() {
  const profile = localPortalProfile();
  const identity = profile.subject || profile.username || profile.notificationEmail || 'guest';
  return `${STORAGE_KEY}:${submissionKeyPart(identity)}`;
}

function legacyDraftStorageKey() {
  return 'gmt_guest_timesheet_manual_draft_v1';
}

function addDaysToIsoDate(value, days) {
  const date = dateObj(value);
  if (!date) return '';
  date.setDate(date.getDate() + days);
  return isoDate(date);
}

function groupedAbsenceCalendarEvents(rows, employee) {
  const absences = rows
    .filter((row) => row.date && ['Sick', 'Holiday', 'Time Off', 'Un-Paid'].includes(row.absenceStatus))
    .sort((left, right) => left.date.localeCompare(right.date));
  const groups = [];
  absences.forEach((row) => {
    const previous = groups[groups.length - 1];
    if (previous && previous.reason === row.absenceStatus && previous.lastDate === addDaysToIsoDate(row.date, -1)) {
      previous.lastDate = row.date;
      return;
    }
    groups.push({ reason: row.absenceStatus, start: row.date, lastDate: row.date });
  });
  return groups.map((group) => ({
    type: 'absence',
    absenceReason: group.reason,
    title: `${group.reason}: ${employee}`,
    startDate: group.start,
    endDateExclusive: addDaysToIsoDate(group.lastDate, 1),
    isAllDay: true
  }));
}

function submittedDateBounds(calculated) {
  const dates = calculated.map((row) => row.date).filter(Boolean).sort();
  return { startDate: dates[0] || '', endDate: dates[dates.length - 1] || '' };
}

function buildCalendarSync(calculated, totals) {
  const profile = localPortalProfile();
  const employee = employeeName.value.trim();
  const { startDate, endDate: lastDate } = submittedDateBounds(calculated);
  const payMonth = payMonthKeyForWeek(startDate, lastDate);
  const period = window.GMTPayPeriods && typeof window.GMTPayPeriods.periodForDate === 'function'
    ? window.GMTPayPeriods.periodForDate(startDate || lastDate)
    : null;
  const weeklyEvent = startDate && lastDate ? {
    type: 'timesheet',
    title: `Timesheet submitted: ${employee} | Week ${startDate}`,
    startDate,
    endDateExclusive: addDaysToIsoDate(lastDate, 1),
    isAllDay: true,
    workedHours: hours(totals.workedActual),
    basicHours: hours(totals.basic),
    ot15Hours: hours(totals.ot15),
    ot20Hours: hours(totals.ot20)
  } : null;
  const absences = groupedAbsenceCalendarEvents(calculated, employee);
  return {
    schemaVersion: 1,
    calendarName: 'GMT Operational Calendar',
    employee,
    employeeUpn: employeeEmail.value.trim() || profile.username || '',
    employeeEmail: employeeEmail.value.trim(),
    weekStart: startDate,
    weekEnd: lastDate,
    payMonth,
    cycleStart: period?.start || '',
    cycleEnd: period?.cycleEnd || '',
    payrollFriday: period?.payrollFriday || period?.payrollEnd || period?.end || '',
    submittedAt: new Date().toISOString(),
    events: [...(weeklyEvent ? [weeklyEvent] : []), ...absences]
  };
}

function buildCalendarSyncFile(calendarSync) {
  const fileName = `GMT Calendar Sync - ${employeeName.value.trim() || 'Employee'} - Pay Month ${calendarSync.payMonth || 'unspecified'} - Week ${calendarSync.weekStart || 'unspecified'}.json`;
  return new File([JSON.stringify(calendarSync, null, 2)], fileName, { type: 'application/json' });
}

function buildTimesheetRecordFile(calendarSync, calculated, submissionId) {
  const records = allRowsForExport(calculated).map((row) => {
  const record = {
    schemaVersion: 1,
    recordId: `${submissionId}|${row.Date}`,
    submissionId,
    employeeName: employeeName.value.trim(),
    employeeEmail: employeeEmail.value.trim(),
    employeeUpn: calendarSync.employeeUpn || '',
    weekStart: calendarSync.weekStart,
    weekEnd: calendarSync.weekEnd,
    payMonth: calendarSync.payMonth || payMonthKeyForWeek(calendarSync.weekStart, calendarSync.weekEnd),
    date: row.Date,
    action: 'submission',
    status: row.Status,
    startTime: row.Start,
    finishTime: row.Finish,
    absenceReason: row['Absence reason'],
    workedHours: row['Worked hours'],
    basicHours: row['Basic hours'],
    ot15Hours: row['OT x1.5 hours'],
    ot20Hours: row['OT x2.0 hours'],
    note: [row.Note, `Break: ${row.Break}`].filter(Boolean).join(' | '),
    submittedAt: calendarSync.submittedAt
  };
  return record;
  });
  const payload = records.length === 1 ? records[0] : records;
  const fileName = `GMT Timesheet Record - ${employeeName.value.trim() || 'Employee'} - Pay Month ${calendarSync.payMonth || 'unspecified'} - Week ${calendarSync.weekStart || 'unspecified'}.json`;
  return new File([JSON.stringify(payload, null, 2)], fileName, { type: 'application/json' });
}

function submissionKeyPart(value) {
  return String(value || 'unknown')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';
}

async function buildTimesheetSubmissionId(calendarSync, calculated) {
  const profile = localPortalProfile();
  const employeeIdentity = employeeEmail.value.trim() || profile.username || employeeName.value.trim();
  // The same employee/week/content submitted from another browser receives
  // the same idempotency key. Changed rows produce a new revision id.
  const canonicalRows = (calculated || []).map((row) => [row.date, row.start, row.finish, row.lunchMinutes, row.absenceStatus, row.description, row.note]);
  const canonical = [employeeIdentity.toLowerCase(), calendarSync.weekStart, calendarSync.weekEnd, canonicalRows].join('|');
  let digest = '';
  if (window.crypto && window.crypto.subtle && typeof TextEncoder === 'function') {
    const bytes = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    digest = Array.from(new Uint8Array(bytes)).slice(0, 12).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } else {
    let hash = 2166136261;
    for (let index = 0; index < canonical.length; index += 1) { hash ^= canonical.charCodeAt(index); hash = Math.imul(hash, 16777619); }
    digest = (hash >>> 0).toString(16).padStart(8, '0');
  }
  return `timesheet-${submissionKeyPart(employeeIdentity).slice(0, 48)}-${calendarSync.weekStart || 'unspecified'}-${digest}`;
}

function buildTimesheetWorkbookKey(calendarSync) {
  const profile = localPortalProfile();
  const employeeIdentity = employeeEmail.value.trim() || profile.username || employeeName.value.trim();
  const payMonth = calendarSync.payMonth || payMonthKeyForWeek(calendarSync.weekStart, calendarSync.weekEnd) || 'unspecified';
  return `timesheet-${submissionKeyPart(employeeIdentity)}-${payMonth}`;
}

function portalTimesheetRecord(calendarSync, calculated, totals, weighted, submissionId, status = 'Pending delivery', issue = '') {
  const profile = localPortalProfile();
  const testMode = /^TEST(?:[\s_-]|$)/i.test(employeeName.value.trim());
  const rows = calculated.map((row) => ({
    label: row.label,
    collapsed: !!row.collapsed,
    date: row.date,
    start: row.start,
    finish: row.finish,
    lunchHad: !!row.lunchHad,
    lunchMinutes: normaliseBreakMinutes(row.lunchMinutes),
    absenceStatus: row.absenceStatus || 'NA',
    description: row.description || ''
  }));
  return {
    recordId: submissionId,
    kind: 'timesheets',
    action: 'submission',
    status,
    issue,
    submittedAt: calendarSync.submittedAt,
    updatedAt: new Date().toISOString(),
    employeeName: employeeName.value.trim(),
    employeeEmail: employeeEmail.value.trim(),
    employeeUpn: calendarSync.employeeUpn || employeeEmail.value.trim() || profile.username || '',
    testMode,
    weekStart: calendarSync.weekStart,
    weekEnd: calendarSync.weekEnd,
    payMonth: calendarSync.payMonth || payMonthKeyForWeek(calendarSync.weekStart, calendarSync.weekEnd),
    payload: {
      schemaVersion: 2,
      employeeName: employeeName.value.trim(),
      employeeEmail: employeeEmail.value.trim(),
      employeeUpn: calendarSync.employeeUpn || employeeEmail.value.trim() || profile.username || '',
      testMode,
      weekStart: calendarSync.weekStart,
      weekEnd: calendarSync.weekEnd,
      payMonth: calendarSync.payMonth || payMonthKeyForWeek(calendarSync.weekStart, calendarSync.weekEnd),
      rows,
      totals: {
        workedActual: totals.workedActual,
        total: totals.total,
        basic: totals.basic,
        ot15: totals.ot15,
        ot20: totals.ot20,
        absent: totals.absent,
        holiday: totals.holiday,
        sick: totals.sick,
        timeOff: totals.timeOff,
        errors: totals.errors
      },
      weightedHours: weighted,
      ...(editSourceId && protectedEditLoaded ? {
        editNote: editAuditNote(),
        editedBy: profile.name || profile.username || 'authorised GMT user',
        editedByEmail: profile.username || '',
        editedAt: new Date().toISOString(),
        editedOnBehalfOf: employeeName.value.trim()
      } : {}),
      absenceRanges,
      calendarSync
    }
  };
}

function editAuditNote() {
  const profile = localPortalProfile();
  const actor = String(profile.name || profile.username || 'authorised GMT user').trim();
  return `Edited on behalf of ${employeeName.value.trim() || 'employee'} by ${actor}.`;
}

function portalApiEnabled() {
  return !!(window.GMTPortalApi && typeof window.GMTPortalApi.enabled === 'function' && window.GMTPortalApi.enabled());
}

function submittedDraftStorageKey(sourceId) {
  return `gmt.timesheet.submitted.v1:${submissionKeyPart(sourceId)}`;
}

function saveSubmittedDraft(sourceId) {
  if (!sourceId) return;
  try {
    localStorage.setItem(submittedDraftStorageKey(sourceId), JSON.stringify({
      schemaVersion: 1,
      savedAt: new Date().toISOString(),
      employeeName: employeeName.value,
      employeeEmail: employeeEmail.value,
      weekStart: weekStart.value,
      weekEnd: weekEnd.value,
      absenceRanges,
      rows: getRows()
    }));
  } catch {
    // A browser storage restriction must not prevent delivery.
  }
}

function loadSubmittedDraft() {
  if (!editSourceId) return false;
  if (timesheetEntryTitle) timesheetEntryTitle.textContent = 'Edit your timesheet';
  if (timesheetEntryCopy) timesheetEntryCopy.textContent = 'Correct the saved copy, recalculate, then submit the updated timesheet to Accounts.';
  try {
    const raw = localStorage.getItem(submittedDraftStorageKey(editSourceId));
    if (!raw) {
      if (timesheetEditStatus) {
        timesheetEditStatus.hidden = false;
        timesheetEditStatus.textContent = 'This submission is not stored on this browser. A protected Microsoft 365 detail route is required to edit it here.';
      }
      return false;
    }
    const draft = JSON.parse(raw);
    if (!draft || !Array.isArray(draft.rows) || !draft.rows.length) return false;
    employeeName.value = String(draft.employeeName || employeeName.value || '');
    employeeEmail.value = String(draft.employeeEmail || employeeEmail.value || '');
    weekStart.value = String(draft.weekStart || '');
    weekEnd.value = String(draft.weekEnd || '');
    initialiseWeekDates();
    absenceRanges = Array.isArray(draft.absenceRanges) ? draft.absenceRanges : [];
    renderAbsenceRanges();
    protectedEditLoaded = true;
    renderRows(rowsForRequestedDay(draft.rows.slice(0, 45)));
    if (timesheetEditStatus) {
      timesheetEditStatus.hidden = false;
      timesheetEditStatus.textContent = 'A browser-saved copy was loaded. Submitting will create a corrected version with the same source submission ID.';
    }
    showSuccess('Saved submission copy loaded for editing.');
    return true;
  } catch {
    if (timesheetEditStatus) {
      timesheetEditStatus.hidden = false;
      timesheetEditStatus.textContent = 'The saved submission copy could not be read. Contact Accounts for a protected edit link.';
    }
    return false;
  }
}

async function loadProtectedSubmittedDraft() {
  if (!editSourceId) return false;
  // portal-api.js is loaded synchronously but auth.js is deferred on this
  // page.  The initial editor script therefore runs before the authentication
  // module has created GMT_PORTAL_AUTH_READY.  Wait for that module to publish
  // its promise before trying the protected detail route; otherwise the form
  // falls back to a generated week and silently loses the selected employee.
  const waitForAuthReady = async () => {
    const deadline = Date.now() + 10000;
    while (!window.GMT_PORTAL_AUTH_READY && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 25));
    }
    const ready = window.GMT_PORTAL_AUTH_READY;
    if (ready && typeof ready.then === 'function') await ready;
  };
  try {
    await waitForAuthReady();
  } catch (_) {
    // The request below will report the protected access failure if auth did
    // not finish.  Do not replace a useful form state with a generic error.
  }
  if (!portalApiEnabled()) return false;
  try {
    if (localStorage.getItem(submittedDraftStorageKey(editSourceId))) return false;
  } catch (_) {
    // Continue with the protected route when browser storage is unavailable.
  }
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await window.GMTPortalApi.getRecord(editSourceId);
      const record = result && result.record;
      const payload = result && result.payload;
      const rows = payload && Array.isArray(payload.rows) ? payload.rows : [];
      if (!rows.length) throw new Error('The protected record does not contain editable daily rows.');
      employeeName.value = String(payload.employeeName || record?.employee_name || employeeName.value || '');
      employeeEmail.value = String(payload.employeeEmail || record?.employee_upn || employeeEmail.value || '');
      weekStart.value = String(payload.weekStart || record?.start_date || '');
      weekEnd.value = String(payload.weekEnd || record?.end_date || '');
      initialiseWeekDates();
      absenceRanges = Array.isArray(payload.absenceRanges) ? payload.absenceRanges : [];
      renderAbsenceRanges();
      protectedEditLoaded = true;
      renderRows(rowsForRequestedDay(rows.slice(0, 45)));
      if (timesheetEditStatus) {
        timesheetEditStatus.hidden = false;
        timesheetEditStatus.textContent = 'The protected submission was loaded. Submit the correction to update the same record.';
      }
      showSuccess('Protected submission loaded for editing.');
      return true;
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise((resolve) => window.setTimeout(resolve, 250));
    }
  }
  if (timesheetEditStatus) {
    timesheetEditStatus.hidden = false;
    const detail = lastError && lastError.message ? ` (${lastError.message})` : '';
    timesheetEditStatus.textContent = `This submission could not be loaded from protected history${detail} Return to your submissions and try again, or contact Accounts.`;
  }
  return false;
}

function addCalendarEventKeys(calendarSync, submissionId) {
  return {
    ...calendarSync,
    submissionId,
    events: calendarSync.events.map((event, index) => ({
      ...event,
      syncEventId: `${submissionId}-${event.type === 'absence' ? submissionKeyPart(event.absenceReason) : 'weekly'}-${event.startDate}-${index + 1}`
    }))
  };
}

function cleanFormSubmitEndpoint(value) {
  return String(value || '').trim();
}

function taggedFormSubmitEndpoint(tag) {
  const base = cleanFormSubmitEndpoint(CONFIG.formSubmitEndpoint);
  if (!base) return cleanFormSubmitEndpoint(CONFIG.fallbackFormSubmitEndpoint);
  return base.replace(/([^/?#/@]+)@([^/?#]+)/, (_, local, domain) => `${local.split('+')[0]}+${tag}@${domain}`);
}

function formSubmitEndpoint() {
  return ajaxFormSubmitEndpoint(cleanFormSubmitEndpoint(CONFIG.timesheetFormSubmitEndpoint || CONFIG.formSubmitTimesheetEndpoint)
    || taggedFormSubmitEndpoint('timesheets'));
}

function ajaxFormSubmitEndpoint(endpoint) {
  const clean = cleanFormSubmitEndpoint(endpoint);
  if (!clean) return '';
  return /^https:\/\/formsubmit\.co\/ajax\//i.test(clean)
    ? clean
    : clean.replace('https://formsubmit.co/', 'https://formsubmit.co/ajax/');
}

async function submitMultipartForm(emailForm) {
  // FormSubmit's AJAX endpoint accepts FormData but silently drops file
  // inputs. Weekly submissions always include generated source attachments,
  // so use the same native multipart transport as the daily clock form.
  const transport = window.GMTClockTransport;
  if (transport && typeof transport.shouldUseNativeFallback === 'function'
      && transport.shouldUseNativeFallback(emailForm.action, emailForm)) {
    return transport.submitNativeForm(emailForm, ensureTimesheetSubmitFrame(), {
      location: window.location,
      document,
      htmlForm: HTMLFormElement
    });
  }

  try {
    const response = await fetch(emailForm.action, {
      method: 'POST',
      body: new FormData(emailForm),
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      // FormSubmit rejects requests without a Referer. The site-wide policy
      // suppresses it cross-origin, so send only our origin (never the path).
      referrerPolicy: 'strict-origin-when-cross-origin'
    });
    const responseText = await response.text();
    let result = null;
    try { result = responseText ? JSON.parse(responseText) : null; } catch (_) {}
    if (!response.ok) {
      throw new Error(`Timesheet delivery failed (${response.status}). Please try again or contact Accounts.`);
    }
    if (result && (result.success === false || result.success === 'false')) {
      throw new Error(result.message || 'Timesheet delivery was rejected. Please try again or contact Accounts.');
    }
    return result;
  } catch (error) {
    // Safari can reject a cross-origin multipart fetch after the attachments
    // have been generated. A native fallback must return to our success page
    // before it can count as accepted; a generic iframe load can be an error.
    const action = String(emailForm.action || '');
    const message = String(error && error.message || '');
    const isFormSubmit = /^https:\/\/formsubmit\.co\//i.test(action);
    const isBrowserTransportFailure = /failed to fetch|load failed|cors|web server|network/i.test(message);
    if (!isFormSubmit || !isBrowserTransportFailure) throw error;

    const frame = ensureTimesheetSubmitFrame();
    const previousAction = emailForm.action;
    const previousTarget = emailForm.target;
    const nativeAction = action.replace('https://formsubmit.co/ajax/', 'https://formsubmit.co/');
    const next = document.createElement('input');
    next.type = 'hidden';
    next.name = '_next';
    next.value = `${window.location.origin}/timesheets/submit-success.html?gmt_formsubmit=success`;
    emailForm.appendChild(next);
    emailForm.action = nativeAction;
    emailForm.target = frame.name;
    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const timeout = window.setTimeout(() => finish(new Error('Timesheet delivery timed out. Please try again or contact Accounts.')), 30000);
        const finish = (failure) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          frame.removeEventListener('load', onLoad);
          frame.removeEventListener('error', onError);
          if (failure) reject(failure); else resolve();
        };
        const onLoad = () => {
          try {
            const destination = new URL(frame.contentWindow.location.href);
            if (destination.origin !== window.location.origin) return;
            if (destination.pathname.endsWith('/timesheets/submit-success.html') && destination.searchParams.get('gmt_formsubmit') === 'success') finish();
            else finish(new Error('Timesheet delivery was rejected. Please try again or contact Accounts.'));
          } catch (_) { /* The provider may still be on its cross-origin response. */ }
        };
        const onError = () => finish(new Error('Timesheet delivery failed. Please try again or contact Accounts.'));
        frame.addEventListener('load', onLoad);
        frame.addEventListener('error', onError);
        try { HTMLFormElement.prototype.submit.call(emailForm); } catch (submitError) { finish(submitError); }
      });
    } finally {
      emailForm.action = previousAction;
      emailForm.target = previousTarget;
      next.remove();
    }
    return { success: true, transport: 'native-form' };
  }
}

function ensureTimesheetSubmitFrame() {
  const existing = document.getElementById('gmt-timesheet-submit-frame');
  if (existing) return existing;
  const frame = document.createElement('iframe');
  frame.id = 'gmt-timesheet-submit-frame';
  frame.name = 'gmt-timesheet-submit-frame';
  frame.title = 'Timesheet submission response';
  frame.hidden = true;
  document.body.appendChild(frame);
  return frame;
}

function createEmailForm() {
  const emailForm = document.createElement('form');
  emailForm.method = 'POST';
  emailForm.enctype = 'multipart/form-data';
  emailForm.referrerPolicy = 'strict-origin-when-cross-origin';
  emailForm.hidden = true;
  emailForm.innerHTML = `
    <input type="hidden" name="_subject" data-clean-field="subject">
    <input type="hidden" name="_template" value="box">
    <input type="hidden" name="_captcha" value="false">
    <input type="hidden" name="_url" data-clean-field="url">
    <input type="hidden" name="_replyto" data-clean-field="replyto">
    <input type="hidden" name="_cc" data-clean-field="cc">
    <input type="hidden" name="employee_name" data-clean-field="employeeName">
    <input type="hidden" name="email" data-clean-field="employeeEmail">
    <input type="hidden" name="gmt_type" data-clean-field="gmtType">
    <input type="hidden" name="gmt_action" data-clean-field="gmtAction">
    <input type="hidden" name="gmt_schema_version" data-clean-field="gmtSchemaVersion">
    <input type="hidden" name="gmt_record_id" data-clean-field="gmtRecordId">
    <input type="hidden" name="gmt_submission_id" data-clean-field="gmtSubmissionId">
    <input type="hidden" name="gmt_workbook_key" data-clean-field="gmtWorkbookKey">
    <input type="hidden" name="gmt_filing_mode" data-clean-field="gmtFilingMode">
    <input type="hidden" name="gmt_employee" data-clean-field="gmtEmployee">
    <input type="hidden" name="gmt_employee_upn" data-clean-field="gmtEmployeeUpn">
    <input type="hidden" name="gmt_week_start" data-clean-field="gmtWeekStart">
    <input type="hidden" name="gmt_week_end" data-clean-field="gmtWeekEnd">
    <input type="hidden" name="gmt_pay_month" data-clean-field="gmtPayMonth">
    <input type="hidden" name="gmt_cycle_start" data-clean-field="gmtCycleStart">
    <input type="hidden" name="gmt_cycle_end" data-clean-field="gmtCycleEnd">
    <input type="hidden" name="gmt_payroll_friday" data-clean-field="gmtPayrollFriday">
    <input type="hidden" name="gmt_year" data-clean-field="gmtYear">
    <input type="hidden" name="gmt_month" data-clean-field="gmtMonth">
    <input type="hidden" name="gmt_worked_hours" data-clean-field="gmtWorkedHours">
    <input type="hidden" name="gmt_basic_hours" data-clean-field="gmtBasicHours">
    <input type="hidden" name="gmt_ot15_hours" data-clean-field="gmtOt15Hours">
    <input type="hidden" name="gmt_ot20_hours" data-clean-field="gmtOt20Hours">
    <input type="hidden" name="gmt_absence_count" data-clean-field="gmtAbsenceCount">
    <input type="hidden" name="gmt_calendar_sync" data-clean-field="gmtCalendarSync">
    <input type="hidden" name="gmt_calendar_name" data-clean-field="gmtCalendarName">
    <input type="hidden" name="gmt_calendar_event_count" data-clean-field="gmtCalendarEventCount">
    <input type="hidden" name="gmt_daily_rows" data-clean-field="gmtDailyRows">
    <input type="hidden" name="gmt_calendar_sync_payload" data-clean-field="gmtCalendarSyncPayload">
    <input type="hidden" name="gmt_attachment_manifest" data-clean-field="gmtAttachmentManifest">
    <input type="hidden" name="gmt_submitted_at" data-clean-field="gmtSubmittedAt">
    <input type="hidden" name="summary" data-clean-field="summary">
    <input type="hidden" name="message" data-clean-field="message">
    <input type="file" name="attachment_record" data-clean-field="recordJson">
    <input type="file" name="attachment" data-clean-field="xlsx">
    <input type="file" name="attachment_csv" data-clean-field="csv">
    <input type="file" name="attachment_calendar_sync" data-clean-field="calendarSyncJson">
  `;
  document.body.appendChild(emailForm);
  return emailForm;
}

async function submitTimesheet(event) {
  event.preventDefault();
  if (timesheetSubmitting) return;
  clearMessage();
  // Weekend cards are opt-in. If a generated Saturday or Sunday was never
  // changed, remove it before totals, files, calendar sync, and submission so
  // it cannot create a false worked day in the pay-month workbook.
  pruneUntouchedWeekendCards();
  const { calculated, totals, weighted } = recalculate();
  if (!employeeName.value.trim()) return showError('Please enter your full name before submitting.');
  if (!employeeEmail.value.trim()) return showError('Your GMT email could not be detected. Sign in again or enter the address linked to your GMT account.');
  if (!calculated.length) return showError('Please add at least one day.');
  if (totals.errors.length) return showError(totals.errors.join(' '));
  // A submission is always accepted. The pay-period helper assigns the
  // workbook key from the entered dates, so a late or early timesheet is
  // filed to its correct payroll workbook instead of being rejected by the
  // browser because it falls outside the current calendar month.
  const deferCorrection = Boolean(editSourceId && portalApiEnabled());
  if (!deferCorrection && !formSubmitEndpoint()) return showError('FormSubmit is not configured yet.');
  timesheetSubmitting = true;
  const submitButton = form.querySelector('[type="submit"]');
  if (submitButton) { submitButton.disabled = true; submitButton.dataset.originalText = submitButton.textContent; submitButton.textContent = 'Submitting…'; }
  let protectedRecord = null;
  let protectedRecordSaved = false;
  let portalSyncIssue = '';
  try {
    await ensureXlsxLoaded();
    const xlsxFile = buildWorkbook(calculated, totals, weighted);
    const calendarSync = buildCalendarSync(calculated, totals);
    // Preserve the source ID when this form was opened from protected history.
    // That makes a correction update the existing record instead of creating a
    // second submission for the same employee and week.
    const submissionId = editSourceId || await buildTimesheetSubmissionId(calendarSync, calculated);
    const csvFile = buildCsvFile(calculated, submissionId);
    const workbookKey = buildTimesheetWorkbookKey(calendarSync);
    const calendarSyncWithIds = addCalendarEventKeys(calendarSync, submissionId);
    // Send machine-readable envelopes with every submission. The intake flow
    // archives the human XLSX/CSV pair and uses these files to populate daily
    // rows and calendar events without parsing binary spreadsheets.
    const calendarSyncFile = buildCalendarSyncFile(calendarSyncWithIds);
    const recordFile = buildTimesheetRecordFile(calendarSyncWithIds, calculated, submissionId);
    saveSubmittedDraft(submissionId);
    if (portalApiEnabled()) {
      protectedRecord = portalTimesheetRecord(calendarSyncWithIds, calculated, totals, weighted, submissionId, deferCorrection ? 'Submitted' : 'Pending delivery');
      try {
        await window.GMTPortalApi.saveRecord(protectedRecord);
        protectedRecordSaved = true;
      } catch (portalError) {
        // A portal history outage must not prevent an otherwise valid filing
        // through the approved Accounts email route.
        portalSyncIssue = portalError && portalError.message ? portalError.message : 'Portal history could not be saved.';
      }
    }
    if (deferCorrection) {
      if (!protectedRecordSaved) throw new Error('The correction could not be saved to protected history, so it has not been queued. Retry when portal access is available.');
      const queued = await queueCorrectionAttachments(submissionId, [
        { fieldName: 'attachment_record', file: recordFile },
        { fieldName: 'attachment', file: xlsxFile },
        { fieldName: 'attachment_csv', file: csvFile },
        { fieldName: 'attachment_calendar_sync', file: calendarSyncFile }
      ]);
      if (queued && queued.skipped) {
        if (timesheetEditStatus) {
          timesheetEditStatus.hidden = false;
          timesheetEditStatus.textContent = 'Correction saved to the protected portal record. Binary attachments were not queued because the optional attachment route is not configured.';
        }
        showSuccess('Correction saved. The protected employee record and calendar data were updated.');
      } else {
        if (timesheetEditStatus) {
          timesheetEditStatus.hidden = false;
          timesheetEditStatus.textContent = 'Correction queued for the next scheduled Accounts filing run.';
        }
        showSuccess('Correction saved. It will be sent to Accounts during the next scheduled filing run.');
      }
      return;
    }
    const emailForm = createEmailForm();
    const field = (name) => emailForm.querySelector(`[data-clean-field="${name}"]`);
    const userEmail = employeeEmail.value.trim();
    emailForm.action = formSubmitEndpoint();
    field('subject').value = `[GMT][TIMESHEET][SUBMISSION] ${employeeName.value.trim()} | Week ${calendarSync.weekStart || 'unspecified'}`;
    field('url').value = window.location.href;
    field('replyto').value = userEmail;
    const personalCopy = window.GMTNotificationPreferences ? await window.GMTNotificationPreferences.personalCopyEmail(window.GMTPortalApi) : "";
    field('cc').value = [CONFIG.formSubmitCc, userEmail, personalCopy].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join(',');
    field('employeeName').value = employeeName.value.trim();
    field('employeeEmail').value = userEmail;
    field('gmtType').value = 'timesheet';
    field('gmtAction').value = 'submission';
    field('gmtSchemaVersion').value = '1';
    field('gmtRecordId').value = submissionId;
    field('gmtSubmissionId').value = submissionId;
    field('gmtWorkbookKey').value = workbookKey;
    field('gmtFilingMode').value = 'monthly-upsert';
    field('gmtEmployee').value = employeeName.value.trim();
    field('gmtEmployeeUpn').value = calendarSyncWithIds.employeeUpn;
    field('gmtWeekStart').value = calendarSyncWithIds.weekStart;
    field('gmtWeekEnd').value = calendarSyncWithIds.weekEnd;
    field('gmtCycleStart').value = calendarSyncWithIds.cycleStart || '';
    field('gmtCycleEnd').value = calendarSyncWithIds.cycleEnd || '';
    field('gmtPayrollFriday').value = calendarSyncWithIds.payrollFriday || '';
    const payMonth = calendarSyncWithIds.payMonth || payMonthKeyForWeek(calendarSyncWithIds.weekStart, calendarSyncWithIds.weekEnd);
    const coverage = window.GMTTimesheetCoverage && await window.GMTTimesheetCoverage.fromPortal(
      window.GMTPortalApi, window.GMTPayPeriods, payMonth, userEmail, calculated
    );
    field('gmtPayMonth').value = payMonth;
    field('gmtYear').value = payMonth.slice(0, 4);
    field('gmtMonth').value = payMonth.slice(5, 7);
    field('gmtWorkedHours').value = String(hours(totals.workedActual));
    field('gmtBasicHours').value = String(hours(totals.basic));
    field('gmtOt15Hours').value = String(hours(totals.ot15));
    field('gmtOt20Hours').value = String(hours(totals.ot20));
    field('gmtAbsenceCount').value = String(calendarSyncWithIds.events.filter((entry) => entry.type === 'absence').length);
    field('gmtCalendarSync').value = 'requested';
    field('gmtCalendarName').value = calendarSyncWithIds.calendarName;
    field('gmtCalendarEventCount').value = String(calendarSyncWithIds.events.length);
    field('gmtDailyRows').value = JSON.stringify(calculated.map((row) => ({
      label: row.label,
      date: row.date,
      weekday: row.dayName,
      startTime: row.start,
      finishTime: row.finish,
      lunchHad: !!row.lunchHad,
      lunchMinutes: normaliseBreakMinutes(row.lunchMinutes),
      absenceStatus: row.absenceStatus || 'NA',
      workedMinutes: row.workedActual,
      workedHours: hours(row.workedActual),
      basicHours: hours(row.appliedBasic ?? row.basic),
      ot15Hours: hours(row.appliedOt15 ?? row.ot15),
      ot20Hours: hours(row.appliedOt20 ?? row.ot20),
      weightedHours: Number(weightedFor(row).toFixed(2)),
      status: statusFor(row),
      category: categoryFor(row),
      note: [row.note || '', row.description || ''].filter(Boolean).join(' ')
    })));
    field('gmtCalendarSyncPayload').value = JSON.stringify(calendarSyncWithIds);
    field('gmtAttachmentManifest').value = 'record-json,xlsx,csv,calendar-sync-json';
    field('gmtSubmittedAt').value = calendarSync.submittedAt;
    const submittedDetails = calculated.map((row) => `${row.date}: ${row.absenceStatus && row.absenceStatus !== 'NA' ? row.absenceStatus : `${row.start || 'start missing'}–${row.finish || 'finish missing'}, ${normaliseBreakMinutes(row.lunchMinutes)} minute break`}`).join('; ');
    const remainingDetails = window.GMTTimesheetCoverage
      ? window.GMTTimesheetCoverage.receiptText(coverage)
      : 'Pay-month coverage could not be checked. Open Submitted documents to review your remaining days.';
    field('summary').value = `Submitted: ${submittedDetails}. ${remainingDetails}`;
    field('message').value = `Timesheet receipt for ${employeeName.value.trim()}. ${field('summary').value} Structured daily record, calendar-sync JSON, XLSX and CSV attachments are included.`;
    emailForm.querySelectorAll('[data-daily-record]').forEach((input) => input.remove());
    setFileInputFiles(field('recordJson'), [recordFile]);
    setFileInputFiles(field('xlsx'), [xlsxFile]);
    setFileInputFiles(field('csv'), [csvFile]);
    setFileInputFiles(field('calendarSyncJson'), [calendarSyncFile]);
    await submitMultipartForm(emailForm);
    if (portalApiEnabled() && protectedRecord && protectedRecordSaved) {
      protectedRecord = { ...protectedRecord, status: 'Submitted', updatedAt: new Date().toISOString(), issue: '' };
      try { await window.GMTPortalApi.updateRecord(submissionId, protectedRecord); }
      catch (portalError) { portalSyncIssue = portalError && portalError.message ? portalError.message : 'Portal history status could not be updated.'; }
    }
    emailForm.remove();
    showSuccess(portalSyncIssue
      ? 'Timesheet email was accepted by Accounts, but portal history could not be confirmed. Check Submitted documents before retrying to avoid a duplicate.'
      : (portalApiEnabled()
        ? 'Timesheet submitted successfully. Your daily record, calendar sync and XLSX/CSV attachments were saved for Accounts.'
        : 'Timesheet submitted successfully. Your XLSX and CSV attachments were sent to Accounts.'));
  } catch (error) {
    if (portalApiEnabled() && protectedRecord && protectedRecordSaved) {
      try {
        await window.GMTPortalApi.updateRecord(protectedRecord.recordId, { ...protectedRecord, status: 'Delivery failed', issue: error.message || 'Timesheet delivery failed', updatedAt: new Date().toISOString() });
      } catch (_) {
        // Keep the original delivery error visible; the protected service can be retried from history.
      }
    }
    showError(error.message || 'Submission failed.');
  } finally {
    timesheetSubmitting = false;
    if (submitButton) { submitButton.disabled = false; submitButton.textContent = submitButton.dataset.originalText || 'Submit timesheet'; delete submitButton.dataset.originalText; }
  }
}

function saveDraftManually() {
  try {
    localStorage.removeItem(DRAFT_CLEARED_KEY);
    localStorage.setItem(draftStorageKey(), JSON.stringify({
      schemaVersion: 2,
      savedAt: new Date().toISOString(),
      employeeName: employeeName.value,
      employeeEmail: employeeEmail.value,
      weekStart: weekStart.value,
      weekEnd: weekEnd.value,
      absenceRanges,
      rows: getRows()
    }));
    showSuccess('Draft saved on this device. It will be restored when you return on this browser.');
  } catch {
    showError('Draft could not be saved on this device. The form can still be submitted.');
  }
}

function loadSavedDraft() {
  try {
    // Keep an explicit clear effective across reloads. Older versions could
    // leave a profile-scoped key behind when the signed-in identity changed.
    if (localStorage.getItem(DRAFT_CLEARED_KEY) === '1') return false;
    const currentKey = draftStorageKey();
    const legacyKey = legacyDraftStorageKey();
    const raw = localStorage.getItem(currentKey) || localStorage.getItem(legacyKey);
    if (!raw) return false;
    const draft = JSON.parse(raw);
    if (!draft || typeof draft !== 'object' || !Array.isArray(draft.rows)) {
      localStorage.removeItem(draftStorageKey());
      return false;
    }
    if (typeof draft.employeeName === 'string') employeeName.value = draft.employeeName;
    if (typeof draft.employeeEmail === 'string') employeeEmail.value = draft.employeeEmail;
    if (typeof draft.weekStart === 'string') weekStart.value = draft.weekStart;
    if (typeof draft.weekEnd === 'string') weekEnd.value = draft.weekEnd;
    initialiseWeekDates();
    absenceRanges = Array.isArray(draft.absenceRanges)
      ? draft.absenceRanges.filter((range) => range && range.start && range.end && range.reason)
      : [];
    if (!localStorage.getItem(currentKey) && localStorage.getItem(legacyKey)) {
      localStorage.setItem(currentKey, JSON.stringify({ ...draft, schemaVersion: 2, migratedAt: new Date().toISOString() }));
    }
    renderAbsenceRanges();
    renderRows(draft.rows.slice(0, 45));
    showSuccess('Saved draft restored from this device.');
    return true;
  } catch {
    localStorage.removeItem(draftStorageKey());
    return false;
  }
}

function clearDraft() {
  // Remove both the profile-scoped draft and the pre-profile legacy key. The
  // latter is still present on devices that saved a draft before sign-in and
  // would otherwise be restored again on the next load.
  localStorage.removeItem(draftStorageKey());
  localStorage.removeItem(legacyDraftStorageKey());
  Object.keys(localStorage).filter((key) => key.startsWith(`${STORAGE_KEY}:`)).forEach((key) => localStorage.removeItem(key));
  localStorage.setItem(DRAFT_CLEARED_KEY, '1');
  showSuccess('Saved draft cleared on this device.');
}

function updateWeekendControlLabels() {
  const includeWeekend = Boolean(includeWeekendsInput?.checked);
  if (generateDaysBtn) generateDaysBtn.textContent = includeWeekend ? 'Generate full week' : 'Generate weekday cards';
  if (addDayBtn) {
    addDayBtn.textContent = includeWeekend ? '+ Add next day' : '+ Add weekday';
    addDayBtn.setAttribute('aria-label', includeWeekend ? 'Add next day' : 'Add next weekday');
  }
}

form.addEventListener('input', (event) => {
  clearMessage();
  const card = event.target.closest('.day-card');
  if (card) {
    const date = card.querySelector('[data-field="date"]')?.value || '';
    if (event.target.matches('[data-field]') && isWeekendDate(date)) card.dataset.weekendEdited = 'true';
    scheduleRecalculate();
  }
});

form.addEventListener('change', (event) => {
  clearMessage();
  const target = event.target;
  const card = target.closest('.day-card');
  if (target === weekStart && weekStart.value && !weekEnd.value) {
    const end = dateObj(weekStart.value);
    end.setDate(end.getDate() + 6);
    weekEnd.value = isoDate(end);
  }
  if (card && target.matches('[data-field]')) {
    const date = card.querySelector('[data-field="date"]')?.value || '';
    if (isWeekendDate(date)) card.dataset.weekendEdited = 'true';
  }
  if (card && target.matches('[data-field="absenceStatus"]')) applyAbsenceState(card);
  if (card && target.matches('[data-field="date"]')) {
    const reason = absenceForDate(target.value);
    if (reason !== 'NA') {
      const select = card.querySelector('[data-field="absenceStatus"]');
      select.value = reason;
      applyAbsenceState(card);
    }
    updateDayDateLimit(card);
  }
  scheduleRecalculate();
});

function defaultEmptyDailyDate(event) {
  const input = event.target;
  if (!input || !input.matches('[data-field="date"]') || input.value) return;
  input.value = typeof timesheetRowPolicy.todayInLondon === 'function' ? timesheetRowPolicy.todayInLondon() : isoDate(new Date());
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

// Seed before the browser opens its native picker. Focus also covers keyboard
// access and browsers that do not emit pointer events for the date control.
daysContainer.addEventListener('pointerdown', defaultEmptyDailyDate);
daysContainer.addEventListener('focusin', defaultEmptyDailyDate);

daysContainer.addEventListener('click', (event) => {
  const collapseButton = event.target.closest('.collapse-day');
  if (collapseButton) {
    toggleDayCard(collapseButton.closest('.day-card'));
    return;
  }
  const removeButton = event.target.closest('.remove-day');
  if (removeButton) {
    removeButton.closest('.day-card').remove();
    recalculate();
  }
});

absenceRangesEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-remove-absence]');
  if (!button) return;
  absenceRanges.splice(Number(button.dataset.removeAbsence), 1);
  renderAbsenceRanges();
  generateDaysFromRange(true);
});

addDayBtn.addEventListener('click', () => {
  const nextDate = defaultDateForNextDay();
  const today = typeof timesheetRowPolicy.todayInLondon === 'function' ? timesheetRowPolicy.todayInLondon() : isoDate(new Date());
  if (nextDate > today && !['Sick', 'Holiday'].includes(absenceForDate(nextDate))) return showError('Future worked days cannot be added. Mark an absence, sick day or holiday if needed.');
  daysContainer.querySelectorAll('.day-card').forEach((card) => toggleDayCard(card, true));
  addDay({ date: nextDate, collapsed: false });
  recalculate();
  daysContainer.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

addWeekendBtn?.addEventListener('click', () => {
  const date = nextWeekendDate();
  if (!date) return showError('No weekend date could be added.');
  const today = typeof timesheetRowPolicy.todayInLondon === 'function' ? timesheetRowPolicy.todayInLondon() : isoDate(new Date());
  if (date > today && !['Sick', 'Holiday'].includes(absenceForDate(date))) return showError('Future weekend work cannot be added. Mark an absence, sick day or holiday if needed.');
  daysContainer.querySelectorAll('.day-card').forEach((card) => toggleDayCard(card, true));
  addDay({ date, collapsed: false });
  recalculate();
  daysContainer.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

includeWeekendsInput?.addEventListener('change', updateWeekendControlLabels);
updateWeekendControlLabels();

generateDaysBtn.addEventListener('click', () => generateDaysFromRange(true));
addAbsenceBtn.addEventListener('click', addAbsenceRange);
saveDraftBtn.addEventListener('click', saveDraftManually);
clearDraftBtn.addEventListener('click', clearDraft);
form.addEventListener('submit', submitTimesheet);
formToastDismiss?.addEventListener('click', hideToast);
document.addEventListener('gmtportalidentity', (event) => applyPortalProfile(event.detail, true));
document.addEventListener('gmtportalprofile', (event) => applyPortalProfile(event.detail, true));

async function startTimesheetPage() {
  if (window.GMTPayPeriods && window.GMTPayPeriods.ready) await window.GMTPayPeriods.ready;
  loadPortalProfile();
  syncPortalProfileWhenReady();
  // Safari can visually restore native date controls while their DOM values are blank.
  // A concrete current-week default keeps the form state and visible controls aligned.
  initialiseWeekDates();
  initialiseAbsenceDates();
  const loadedSubmittedDraft = loadSubmittedDraft();
  const loadedSavedDraft = !loadedSubmittedDraft && !requestedDay && loadSavedDraft();
  if (!loadedSubmittedDraft && !loadedSavedDraft) {
    renderAbsenceRanges();
    // Start with the current Monday-to-Friday period so weekend work is opt-in.
    applyRequestedDayPeriod();
    generateDaysFromRange();
    window.setTimeout(focusRequestedDay, 0);
  }

  // A protected record can be edited from a different browser. The local copy
  // above remains the fast path; this route fills the form when only the durable
  // portal record is available.
  loadProtectedSubmittedDraft();

  if (requestedDay) window.setTimeout(focusRequestedDay, 100);
}

startTimesheetPage();

window.addEventListener('pageshow', async () => {
  if (window.GMTPayPeriods && window.GMTPayPeriods.ready) await window.GMTPayPeriods.ready;
  window.setTimeout(() => {
    const needsDateRecovery = !weekStart.value || !weekEnd.value || getRows().some((row) => !row.date);
    if (!needsDateRecovery) return;
    initialiseWeekDates();
    generateDaysFromRange(true);
  }, 0);
});
