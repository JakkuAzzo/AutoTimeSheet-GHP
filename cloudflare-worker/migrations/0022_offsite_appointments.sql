-- Appointment planning and attendance are independent of payroll clock records.
CREATE TABLE offsite_appointments (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
  created_by_oid TEXT NOT NULL, created_by_upn TEXT NOT NULL,
  work_date TEXT NOT NULL, eta TEXT NOT NULL, site TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '', job_card TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  assigned_upn TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX offsite_appointments_date ON offsite_appointments(work_date, eta);
CREATE INDEX offsite_appointments_assignee ON offsite_appointments(assigned_upn, work_date);
CREATE TABLE offsite_appointment_attendance (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
  appointment_id TEXT NOT NULL REFERENCES offsite_appointments(id),
  engineer_oid TEXT NOT NULL, engineer_upn TEXT NOT NULL, engineer_name TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('arrival','departure')), occurred_at TEXT NOT NULL,
  site TEXT NOT NULL, first_name TEXT NOT NULL, last_name TEXT NOT NULL, role TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX offsite_appointment_attendance_appointment ON offsite_appointment_attendance(appointment_id, created_at);
CREATE TABLE offsite_appointment_assignments (
  id TEXT PRIMARY KEY, appointment_id TEXT NOT NULL REFERENCES offsite_appointments(id),
  actor_oid TEXT NOT NULL, actor_upn TEXT NOT NULL, assigned_upn TEXT NOT NULL, created_at TEXT NOT NULL
);
