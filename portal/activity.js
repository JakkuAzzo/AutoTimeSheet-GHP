(function () {
  'use strict';
  var list=document.querySelector('[data-activity-list]'), status=document.querySelector('[data-activity-status]');
  var more=document.querySelector('[data-activity-more]'), scope=document.querySelector('[data-activity-scope]'), scopeControl=document.querySelector('[data-activity-scope-control]');
  var operationList=document.querySelector('[data-activity-operations]'), operationStatus=document.querySelector('[data-activity-operation-status]'), operationMore=document.querySelector('[data-activity-operations-more]');
  var pendingSection=document.querySelector('[data-pending-images]'), pendingStatus=document.querySelector('[data-pending-images-status]'), pendingList=document.querySelector('[data-pending-images-list]'), pendingMore=document.querySelector('[data-pending-images-more]');
  var cursor=null,operationCursor=null,pendingCursor=null,generation=0;
  var accessReady=window.GMTPortalApi && typeof window.GMTPortalApi.access==='function' ? window.GMTPortalApi.access().catch(function(){return null;}) : Promise.resolve(null);
  accessReady.then(function(access){if(access && access.canViewAllActivity)scopeControl.hidden=false;});
  function target(row) {if (!row.target_reference) return 'an invoice';return (row.reference_type==='invoice_id' ? 'invoice ID ' : 'invoice ') + row.target_reference;}
  function describe(row) {
    var who=row.actor_name || row.actor_upn || 'A user';
    var actions={login:'started a portal session',timesheet_submitted:'submitted a timesheet to the portal',timesheet_updated:'updated a timesheet in the portal',xero_snapshot_refreshed:'refreshed the shared Xero receivables records',xero_invoice_changed:'changed a Xero invoice through the portal',xero_operation_acknowledged:'acknowledged a confirmed Xero operation',xero_invoice_authorised:'authorised a Xero invoice for sending',xero_invoice_create:'created a Xero invoice',xero_invoice_update:'updated a Xero invoice',xero_invoice_send:'sent a Xero invoice',xero_invoice_delete:'removed a Xero invoice'};
    if (row.event_type==='xero_operation_acknowledged') return who+' acknowledged a confirmed Xero operation'+(row.target_reference ? ' · '+target(row) : '');
    if (row.event_type==='timesheet_submitted' || row.event_type==='timesheet_updated') return who+' '+actions[row.event_type]+(row.subject_upn ? ' for '+row.subject_upn : '')+(row.target_id ? ' · reference '+row.target_id : '');
    if (row.event_type==='receivables_entry_added') return who+' added an entry to '+target(row)+' via the reconciliation portal';
    if (row.event_type==='receivables_entry_updated') return who+' edited an entry for '+target(row)+' via the reconciliation portal';
    if (row.event_type==='receivables_entry_removed') return who+' removed an entry for '+target(row)+' via the reconciliation portal';
    if (row.event_type==='receivables_followup_updated') return who+' updated follow-up details for '+target(row)+' via the reconciliation portal';
    if (row.event_type && row.event_type.indexOf('xero_invoice_')===0 && (!row.outcome || row.outcome==='confirmed')) return who+' '+(actions[row.event_type] || 'changed a Xero invoice')+(row.target_reference ? ' · '+target(row) : '');
    if (row.event_type && row.event_type.indexOf('xero_invoice_')===0 && row.outcome && row.outcome!=='confirmed') return who+"'s Xero invoice operation needs review ("+row.outcome.replace(/_/g,' ')+')';
    return who+' '+(actions[row.event_type] || 'performed a portal action');
  }
  function formatDate(value) {var date=new Date(value);return Number.isNaN(date.getTime()) ? 'Date unavailable' : new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(date);}
  function renderOperation(operation,current,permissions) {
    var item=document.createElement('li');
    var reference=operation.result_invoice_number ? 'invoice '+operation.result_invoice_number : operation.result_invoice_id ? 'invoice ID '+operation.result_invoice_id : operation.target_id==='new-invoice' ? 'new invoice' : 'invoice ID '+operation.target_id;
    item.textContent=(operation.actor_name || operation.actor_upn || 'A user')+' · Xero '+operation.action+' · '+reference+' · '+(operation.state==='confirmed' ? 'confirmed; review and acknowledge' : operation.state==='pending' ? 'in progress or awaiting review' : 'needs review')+' · '+formatDate(operation.updated_at);
    if(permissions && permissions.isXeroAdmin) {
      var button=document.createElement('button');button.type='button';button.className='secondary';button.textContent='Check Xero status';
      button.addEventListener('click',async function(){button.disabled=true;operationStatus.textContent='Checking Xero status…';try{var evidence=await window.GMTPortalApi.request('/api/activity/operations/'+encodeURIComponent(operation.operation_id)+'/evidence');if(current!==generation)return;operationStatus.textContent=(evidence.status ? 'Current Xero status: '+evidence.status+'. ' : '')+(evidence.sent_to_contact===true ? 'Xero reports sent. ' : evidence.sent_to_contact===false ? 'Xero reports unsent. ' : '')+(evidence.explanation || 'Review the operation before trying again.');}catch(error){if(current===generation)operationStatus.textContent=error.message || 'Xero status could not be checked.';}finally{button.disabled=false;}});
      item.appendChild(document.createTextNode(' '));item.appendChild(button);
      if(operation.can_acknowledge===true && operation.state==='confirmed' && (operation.result_invoice_id || operation.target_id!=='new-invoice')) {
        var acknowledge=document.createElement('button');acknowledge.type='button';acknowledge.className='secondary';acknowledge.textContent='Acknowledge confirmed operation';
        acknowledge.addEventListener('click',async function(){if(!window.confirm('Have you checked this confirmed Xero operation? '+(operation.action==='create' ? 'Acknowledging it allows a new invoice creation in this organisation.' : 'Acknowledging it allows another operation for this invoice.')))return;acknowledge.disabled=true;try{await window.GMTPortalApi.request('/api/activity/operations/'+encodeURIComponent(operation.operation_id)+'/acknowledge',{method:'POST',body:{acknowledge:true}});await load(false);}catch(error){if(current===generation)operationStatus.textContent=error.message || 'The operation could not be acknowledged.';}finally{acknowledge.disabled=false;}});
        item.appendChild(document.createTextNode(' '));item.appendChild(acknowledge);
      }
    }
    operationList.appendChild(item);
  }
  async function loadOperations(append,current,selected) {
    operationMore.disabled=true;operationStatus.textContent='Checking operations…';
    try {
      var data=await window.GMTPortalApi.request('/api/activity/operations?scope='+encodeURIComponent(selected)+(append && operationCursor ? '&before='+encodeURIComponent(operationCursor) : ''));
      var permissions=await accessReady;if(current!==generation)return;
      if(!data || !Array.isArray(data.operations))throw new Error('Operation status is unavailable');
      data.operations.forEach(function(operation){renderOperation(operation,current,permissions);});operationCursor=data.next || null;operationMore.hidden=!operationCursor;
      operationStatus.textContent=operationList.children.length ? 'Check these in Xero before attempting the action again.' : 'No operations are awaiting review.';
    } catch(error){if(current===generation)operationStatus.textContent=error.message || 'Operation status could not be loaded.';}
    finally{if(current===generation)operationMore.disabled=false;}
  }
  async function loadImages(append,current,selected) {
    var permissions=await accessReady;if(current!==generation || !permissions || !permissions.isXeroAdmin)return;
    pendingSection.hidden=false;pendingMore.disabled=true;pendingStatus.textContent='Checking uploads…';
    try {
      var data=await window.GMTPortalApi.request('/api/activity/pending-images?scope='+encodeURIComponent(selected)+(append && pendingCursor ? '&before='+encodeURIComponent(pendingCursor) : ''));
      if(current!==generation)return;if(!data || !Array.isArray(data.images))throw new Error('Upload status is unavailable');
      data.images.forEach(function(upload){var item=document.createElement('li');item.textContent='Entry '+upload.entry_id+' · upload '+upload.upload_id+' · '+formatDate(upload.created_at);pendingList.appendChild(item);});
      pendingCursor=data.next || null;pendingMore.hidden=!pendingCursor;pendingStatus.textContent=pendingList.children.length ? 'Review these uploads before changing any SharePoint files.' : 'No uploads are awaiting review.';
    } catch(error){if(current===generation)pendingStatus.textContent=error.message || 'Upload status could not be loaded.';}
    finally{if(current===generation)pendingMore.disabled=false;}
  }
  async function load(append) {
    var current=append ? generation : ++generation,selected=scope.value;
    status.textContent='Loading activity…';more.disabled=true;
    if (!append) {list.replaceChildren();operationList.replaceChildren();pendingList.replaceChildren();cursor=null;operationCursor=null;pendingCursor=null;more.hidden=true;operationMore.hidden=true;pendingMore.hidden=true;}
    try {
      var data=await window.GMTPortalApi.request('/api/activity?scope='+encodeURIComponent(selected)+(append && cursor ? '&before='+encodeURIComponent(cursor) : ''));
      if(current!==generation)return;if(!data || !Array.isArray(data.entries))throw new Error('Activity is unavailable');
      data.entries.forEach(function(row){var item=document.createElement('li');item.textContent=describe(row)+' · '+formatDate(row.occurred_at);list.appendChild(item);});
      cursor=data.next || null;more.hidden=!cursor;status.textContent=list.children.length ? 'Times shown in UK local time.' : 'No activity has been recorded yet.';
    } catch(error){if(current===generation)status.textContent=error.message || 'Activity could not be loaded.';}
    finally{if(current===generation)more.disabled=false;}
    if(!append && current===generation)await Promise.all([loadOperations(false,current,selected),loadImages(false,current,selected)]);
  }
  document.querySelector('[data-activity-refresh]').addEventListener('click',function(){load(false);});
  more.addEventListener('click',function(){load(true);});
  operationMore.addEventListener('click',function(){loadOperations(true,generation,scope.value);});
  pendingMore.addEventListener('click',function(){loadImages(true,generation,scope.value);});
  scope.addEventListener('change',function(){load(false);});
  load(false);
}());
