// For new tasks only. Callers must supply the verified staff directory and
// enforce this policy on every task, attachment and history read path.
const normalizedUpn = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const taskUser = identity => normalizedUpn(identity?.taskUpn === undefined ? identity?.upn : identity.taskUpn);
const staffSet = roster => new Set(Array.isArray(roster) ? roster.map(normalizedUpn).filter(Boolean) : []);

export function validateTaskAudience(payload, roster) {
  const visibility = payload?.taskVisibility;
  const assigneeUpn = normalizedUpn(payload?.assigneeUpn);
  if (!['private', 'all_staff'].includes(visibility)) throw new Error('Invalid task visibility');
  if (assigneeUpn && !staffSet(roster).has(assigneeUpn)) throw new Error('Assignee must be in the verified staff directory');
  return { taskVisibility: visibility, assigneeUpn };
}

export function canReadTask(identity, task, roster) {
  if (identity?.taskDirectoryVerified === false || !identity?.oid || !taskUser(identity) || !task?.owner_oid) return false;
  const payload = task.payload;
  if (!payload || !['private', 'all_staff'].includes(payload.taskVisibility)) return false;
  const user = taskUser(identity);
  if (identity.isAdmin === true) return true;
  if (identity.oid === task.owner_oid) return true;
  const isStaff = staffSet(roster).has(user);
  return isStaff;
}

// This predicate must be applied before LIMIT/OFFSET. Legacy rows without a
// visibility field remain subject to the existing owner/role scope; malformed
// or unrecognised new-task policies fail closed. Valid managed tasks are
// visible to verified staff, including older rows marked private.
export function taskVisibilityPredicate(identity, roster) {
  const user = identity?.taskDirectoryVerified === false ? '' : taskUser(identity);
  const oid = user && typeof identity?.oid === 'string' ? identity.oid : '';
  const isStaff = Boolean(oid && user && staffSet(roster).has(user));
  const isAdmin = Boolean(oid && user && identity?.isAdmin === true);
  return {
    sql: `(
      r.kind <> 'tasks' OR CASE WHEN json_valid(r.payload_json) AND json_type(r.payload_json) = 'object' THEN (
        json_type(r.payload_json, '$.taskVisibility') IS NULL OR
        (typeof(r.owner_oid) = 'text' AND length(r.owner_oid) > 0 AND json_extract(r.payload_json, '$.taskVisibility') IN ('private', 'all_staff') AND (
          ? = 1 OR (? <> '' AND r.owner_oid = ?) OR ? = 1
        ))
      ) ELSE 0 END
    )`,
    bindings: [isAdmin ? 1 : 0, oid, oid, isStaff ? 1 : 0]
  };
}

// OR this inclusion predicate into the existing owner scope, then AND the
// visibility predicate over the entire query, before applying pagination.
export function sharedTaskScopePredicate(identity, roster) {
  const user = identity?.taskDirectoryVerified === false ? '' : taskUser(identity);
  const isStaff = Boolean(identity?.oid && user && staffSet(roster).has(user));
  const isAdmin = Boolean(identity?.oid && user && identity?.isAdmin === true);
  return {
    sql: `(r.kind = 'tasks' AND typeof(r.owner_oid) = 'text' AND length(r.owner_oid) > 0 AND CASE WHEN json_valid(r.payload_json) AND json_type(r.payload_json) = 'object' THEN (
      json_extract(r.payload_json, '$.taskVisibility') IN ('private', 'all_staff') AND (? = 1 OR ? = 1)
    ) ELSE 0 END)`,
    bindings: [isAdmin ? 1 : 0, isStaff ? 1 : 0]
  };
}
