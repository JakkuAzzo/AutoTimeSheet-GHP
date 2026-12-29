// Publishes a verified staging workbook through an explicit SharePoint checkout.
// Checkout is the provider-side exclusion boundary; callers must retain the
// checkout on every ambiguous result and reconcile before another write.
const ID = /^[A-Za-z0-9!_-]{1,256}$/;
const MAX_BYTES = 20 * 1024 * 1024;
const unavailable = () => Object.assign(new Error('Conditional workbook publication is unavailable'), { status: 503 });
const conflict = (uncertain = false) => Object.assign(new Error('The workbook changed or could not be safely published'), {
  status: 409,
  ...(uncertain ? { publicationUncertain: true } : {})
});
const uncertain = () => Object.assign(new Error('The workbook publication outcome needs reconciliation'), {
  status: 503,
  publicationUncertain: true
});

// graphRequest is expected to be bound to the validated driveId by its caller.
// Keep paths drive-relative so they cannot accidentally be nested under the
// Worker's configured default drive.
const drivePath = itemId => `/items/${encodeURIComponent(itemId)}`;

async function readItem(graphRequest, path, driveId) {
  const response = await graphRequest(`${path}?$select=id,eTag,size,parentReference`, { method: 'GET' });
  if (!response?.ok) throw unavailable();
  const item = await response.json();
  if (!item || item.parentReference?.driveId !== driveId || typeof item.id !== 'string' || typeof item.eTag !== 'string' || !item.eTag) throw unavailable();
  return item;
}

export async function publishCheckedOutWorkbook({
  siteHost, driveId, itemId, expectedETag, bytes, graphRequest, verifyCandidate, verifyPublished
} = {}) {
  const host = String(siteHost || '').toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.sharepoint\.com$/.test(host) ||
      !ID.test(String(driveId || '')) || !ID.test(String(itemId || '')) ||
      typeof expectedETag !== 'string' || !expectedETag || expectedETag.length > 500 || /[\x00-\x1f\x7f]/.test(expectedETag) ||
      !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES ||
      typeof graphRequest !== 'function' || typeof verifyCandidate !== 'function' || typeof verifyPublished !== 'function') throw unavailable();

  const path = drivePath(itemId);
  const before = await readItem(graphRequest, path, driveId);
  if (before.id !== itemId || before.eTag !== expectedETag) throw conflict();

  let checkout;
  try {
    checkout = await graphRequest(`${path}/checkout`, { method: 'POST' });
  } catch (_) {
    // The request may have acquired the checkout before its response was lost.
    throw uncertain();
  }
  if (checkout?.status !== 204) {
    if (checkout?.status === 409 || checkout?.status === 423) throw conflict();
    if (checkout?.status === 429 || checkout?.status >= 500) throw uncertain();
    throw unavailable();
  }

  // Re-read after acquiring the provider lock. If another edit won the race
  // between the initial read and checkout, leave the item checked out for
  // reconciliation rather than overwriting the newer version.
  let locked;
  try {
    locked = await readItem(graphRequest, path, driveId);
  } catch (_) {
    throw uncertain();
  }
  if (locked.id !== itemId || locked.eTag !== expectedETag) throw conflict(true);

  let upload;
  try {
    upload = await graphRequest(`${path}/content`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'if-match': locked.eTag
      },
      body: bytes
    });
  } catch (_) {
    throw uncertain();
  }
  if (upload?.status === 412) throw conflict(true);
  if (![200, 201].includes(upload?.status)) throw uncertain();
  let item;
  try { item = await upload.json(); } catch (_) { throw uncertain(); }
  if (item?.id !== itemId || item?.size !== bytes.length || typeof item?.eTag !== 'string' || !item.eTag || item.eTag === locked.eTag) {
    throw uncertain();
  }

  let verified;
  try {
    verified = await verifyCandidate({ driveId, itemId, eTag: item.eTag, size: bytes.length, bytes });
  } catch (_) {
    throw uncertain();
  }
  if (verified !== true) throw uncertain();

  let checkin;
  try {
    checkin = await graphRequest(`${path}/checkin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ comment: 'Verified GMT pay-month workbook publication' })
    });
  } catch (_) {
    throw uncertain();
  }
  if (checkin?.status !== 204) throw uncertain();
  // Check-in may assign a new provider eTag. Read the committed item rather
  // than assuming the pre-check-in candidate eTag still identifies it.
  let committed;
  try {
    committed = await readItem(graphRequest, path, driveId);
  } catch (_) {
    throw uncertain();
  }
  if (committed.id !== itemId || committed.size !== bytes.length) throw uncertain();
  let published;
  try {
    published = await verifyPublished({ driveId, itemId, eTag: committed.eTag, size: bytes.length, bytes });
  } catch (_) {
    throw uncertain();
  }
  if (published !== true) throw uncertain();
  return { itemId, size: bytes.length, eTag: committed.eTag };
}
