// Durable delivery coordinator. The provider is injected and must perform an
// independent, authenticated readback. This module does not configure or
// enable a Microsoft 365 connection.
function validEvidence(evidence, operation) {
  return evidence?.confirmed === true && evidence?.readbackVerified === true
    && evidence.actionId === operation.actionId && evidence.recordId === operation.recordId
    && evidence.operation === operation.operation && typeof evidence.providerItemId === 'string' && evidence.providerItemId.length > 0
    && (operation.operation !== 'delete' || evidence.providerItemId === operation.providerItemId);
}

async function operationFromRow(db, row) {
  let snapshot;
  try { snapshot = JSON.parse(row.snapshot_json); } catch (_) { throw new Error('Invalid saved task operation'); }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || snapshot.recordId !== row.record_id || !['upsert','delete'].includes(row.operation)) throw new Error('Invalid saved task operation');
  const previous = await db.prepare("SELECT id, snapshot_json, provider_item_id FROM task_sync_outbox WHERE record_id = ? AND id < ? AND operation = 'upsert' AND state = 'confirmed' AND provider_item_id IS NOT NULL ORDER BY id DESC LIMIT 1").bind(row.record_id, row.id).first();
  let baseline = null;
  if (previous) {
    let oldSnapshot;
    try { oldSnapshot = JSON.parse(previous.snapshot_json); } catch (_) { throw new Error('Invalid confirmed task baseline'); }
    if (oldSnapshot?.recordId !== row.record_id) throw new Error('Invalid confirmed task baseline');
    baseline = {actionId:`task-sync-${previous.id}`,recordId:row.record_id,operation:'upsert',snapshot:oldSnapshot};
  }
  return { actionId: `task-sync-${row.id}`, recordId: row.record_id, operation: row.operation, providerItemId: previous?.provider_item_id || '', snapshot, baseline };
}

async function setState(db, id, from, to, message = '', providerItemId = null) {
  const result = await db.prepare('UPDATE task_sync_outbox SET state = ?, last_error = ?, updated_at = ?, provider_item_id = COALESCE(?, provider_item_id) WHERE id = ? AND state = ?')
    .bind(to, message, new Date().toISOString(), providerItemId, id, from).run();
  return Number(result?.meta?.changes || 0) === 1;
}

export async function dispatchNextTaskSync(db, provider) {
  if (!provider || typeof provider.dispatch !== 'function' || typeof provider.verify !== 'function') throw new Error('Verified task provider is unavailable');
  // No lease-based retry: an interrupted dispatch has an unknown outcome.
  // Later operations for a task cannot pass any earlier unconfirmed one.
  const row = await db.prepare(`UPDATE task_sync_outbox SET state = 'dispatching', updated_at = ? WHERE id = (
    SELECT candidate.id FROM task_sync_outbox candidate WHERE candidate.state = 'pending'
      AND NOT EXISTS (SELECT 1 FROM task_sync_outbox previous WHERE previous.record_id = candidate.record_id AND previous.id < candidate.id AND previous.state <> 'confirmed')
    ORDER BY candidate.id LIMIT 1
  ) AND state = 'pending' RETURNING *`).bind(new Date().toISOString()).first();
  if (!row) return { state: 'idle' };
  let operation;
  try { operation = await operationFromRow(db, row); }
  catch (_) { await setState(db,row.id,'dispatching','failed','Invalid saved task operation'); return { id:row.id, state:'failed' }; }
  let dispatched = false;
  try {
    await provider.dispatch(operation);
    dispatched = true;
    const evidence = await provider.verify(operation);
    if (validEvidence(evidence, operation) && await setState(db,row.id,'dispatching','confirmed','',evidence.providerItemId)) return { id:row.id, state:'confirmed' };
  } catch (error) {
    if (!dispatched && error?.notSent === true && await setState(db,row.id,'dispatching','failed','Provider prerequisites were not met')) return { id:row.id, state:'failed' };
    // A provider call may have landed; do not replay it.
  }
  await setState(db,row.id,'dispatching','unknown','Provider outcome requires reconciliation');
  return { id:row.id, state:'unknown' };
}

export async function reconcileTaskSync(db, provider, id) {
  if (!Number.isSafeInteger(id) || id < 1 || !provider || typeof provider.verify !== 'function') throw new Error('Valid task operation and provider are required');
  const row = await db.prepare("SELECT * FROM task_sync_outbox WHERE id = ? AND state = 'unknown'").bind(id).first();
  if (!row) return { id, state:'not-unknown' };
  let operation;
  try { operation = await operationFromRow(db, row); } catch (_) { return { id, state:'unknown' }; }
  try {
    const evidence = await provider.verify(operation);
    if (validEvidence(evidence, operation) && await setState(db,id,'unknown','confirmed','',evidence.providerItemId)) return { id, state:'confirmed' };
  } catch (_) { /* Keep an uncertain outcome for later review. */ }
  return { id, state:'unknown' };
}

export async function markInterruptedTaskSyncUnknown(db, id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Valid task operation is required');
  // Only a trusted operator should call this after establishing that the
  // original attempt has stopped. It never initiates another provider write.
  return setState(db,id,'dispatching','unknown','Interrupted provider operation requires reconciliation');
}
