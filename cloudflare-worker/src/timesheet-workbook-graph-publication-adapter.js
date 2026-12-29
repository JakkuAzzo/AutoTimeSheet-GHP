// Connects the staged publisher to drive-bound Graph reads, permission checks,
// and the checkout-fenced provider write. This is deliberately an internal
// adapter; callers still need to authenticate the run and bind its D1 claim.
import { verifyGraphWorkbookReadback, verifyPrivateGraphWorkbookAccess, verifyPrivateGraphWorkbookReadback } from './timesheet-workbook-graph-readback.js';
import { publishCheckedOutWorkbook } from './timesheet-workbook-provider-checkout-publish.js';
import { createPrivateOriginalGraphIo } from './private-timesheet-original-graph.js';
import { assertBaselineDaysPreserved } from './timesheet-baseline-days.js';

const ID = /^[A-Za-z0-9!_-]{1,256}$/;
const safeETag = value => typeof value === 'string' && value.length > 0 && value.length <= 500 && !/[\x00-\x1f\x7f]/.test(value);
const unavailable = () => Object.assign(new Error('Private workbook publication is unavailable'), { status: 503 });

function validateItem(item, driveId) {
  if (!item || !ID.test(String(item.id || '')) || item.parentReference?.driveId !== driveId ||
      !ID.test(String(item.parentReference?.id || '')) || typeof item.name !== 'string' || !item.name ||
      !safeETag(item.eTag) || !Number.isSafeInteger(item.size) || item.size < 1 || item.folder || item.remoteItem) {
    throw unavailable();
  }
  return item;
}

export function createGraphStagedWorkbookPublicationAdapter({
  siteHost, driveId, graphRequest, downloadRequest, permissionPolicy
} = {}) {
  const host = String(siteHost || '').toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.sharepoint\.com$/.test(host) || !ID.test(String(driveId || '')) ||
      typeof graphRequest !== 'function' || typeof downloadRequest !== 'function' || !permissionPolicy ||
      typeof permissionPolicy !== 'object') throw unavailable();

  const graph = async (path, init = {}) => {
    if (typeof path !== 'string' || !path.startsWith('/items/') || path.startsWith('/drives/')) throw unavailable();
    return graphRequest(path, init);
  };
  const expectedFor = value => {
    if (!value || value.driveId !== driveId || !ID.test(String(value.itemId || '')) ||
        !ID.test(String(value.parentId || '')) || !safeETag(value.eTag) ||
        typeof value.fileName !== 'string' || !value.fileName || value.fileName.length > 180 ||
        typeof value.recordJson !== 'string' || !/^[0-9a-f]{64}$/.test(value.generation || '')) throw unavailable();
    return { ...value };
  };

  return {
    async verifyDestinationAccess(value) {
      await verifyPrivateGraphWorkbookAccess(expectedFor(value),permissionPolicy,{
        siteHost:host,driveId,graphRequest:graph,downloadRequest
      });
    },
    async verifyBaselinePreservation(value) {
      const expected=expectedFor(value);
      const io=createPrivateOriginalGraphIo({siteHost:host,graphRequest:graph,uploadRequest:downloadRequest,readLimit:1024*1024});
      const check=item=>item?.id===expected.itemId&&item.name===expected.fileName&&item.eTag===expected.eTag&&
        item.parentReference?.driveId===driveId&&item.parentReference?.id===expected.parentId&&
        item.file?.mimeType==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'&&!item.folder&&!item.remoteItem&&
        Number.isSafeInteger(item.size)&&item.size>4&&item.size<=1024*1024;
      const before=await io.metadata(expected.itemId);if(!check(before))throw unavailable();
      const bytes=await io.read(expected.itemId);if(bytes.length!==before.size)throw unavailable();
      await assertBaselineDaysPreserved(bytes,expected.recordJson,{...expected,isolatedWorkbook:permissionPolicy.isolatedWorkbook});
      const after=await io.metadata(expected.itemId);if(!check(after)||after.size!==before.size)throw unavailable();
      return true;
    },
    async readStagedCandidate(stage) {
      const expected = expectedFor({ ...stage, generation: stage?.generation, recordJson: stage?.recordJson });
      const verified = await verifyGraphWorkbookReadback(expected, {
        siteHost: host, driveId, graphRequest: graph, downloadRequest, includeBytes: true
      });
      return {
        verified: true, driveId, itemId: verified.itemId, parentId: verified.parentId,
        fileName: expected.fileName, eTag: verified.eTag, generation: verified.generation,
        verificationDigest: verified.verificationDigest, contentSha256: verified.contentSha256,
        bytes: verified.bytes
      };
    },

    async readDestinationMetadata({ driveId: requestedDrive, itemId }) {
      if (requestedDrive !== driveId || !ID.test(String(itemId || ''))) throw unavailable();
      const response = await graph(`/items/${encodeURIComponent(itemId)}?$select=id,name,eTag,size,parentReference,file,folder,remoteItem`);
      if (!response?.ok) throw unavailable();
      const item = validateItem(await response.json(), driveId);
      if (item.id !== itemId || item.file?.mimeType !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') throw unavailable();
      return {
        driveId, itemId: item.id, parentId: item.parentReference.id,
        fileName: item.name, eTag: item.eTag, size: item.size
      };
    },

    async verifyDestinationWorkbook(value) {
      const expected = expectedFor(value);
      const verified = await verifyPrivateGraphWorkbookReadback(expected, permissionPolicy, {
        siteHost: host, driveId, graphRequest: graph, downloadRequest
      });
      if (verified.contentBytes !== value.size || verified.eTag !== value.eTag) throw unavailable();
      return {
        verified: true, verificationDigest: verified.verificationDigest,
        contentSha256: verified.contentSha256
      };
    },

    publishCheckedOutWorkbook(value) {
      if (value?.driveId !== driveId) throw unavailable();
      return publishCheckedOutWorkbook({
        ...value, siteHost: host, graphRequest: graph
      });
    }
  };
}
