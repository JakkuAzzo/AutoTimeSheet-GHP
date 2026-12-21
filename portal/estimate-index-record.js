(() => {
  'use strict';
  const status=document.getElementById('estimate-index-status'),details=document.getElementById('estimate-index-details');
  document.addEventListener('DOMContentLoaded',async()=>{
    try {
      const ref=new URLSearchParams(location.search).get('record') || '';
      if (!/^idx-[a-f0-9]{64}$/.test(ref) || !window.GMTPortalApi?.enabled() || !window.GMTPortalApi.taskEstimateIndexRecord) throw new Error('Unavailable');
      const result=await window.GMTPortalApi.taskEstimateIndexRecord(ref);
      if (!result?.record || result.linked_reference_id!==ref) throw new Error('Unavailable');
      const r=result.record;
      for(const [label,value] of [['Estimate number',r.estimate_number],['Customer',r.client],['Email',r.client_email],['Reference',r.reference],['Date',r.estimate_date],['Source',r.source],['Correlation status',r.correlation_status]]) {
        if (!value) continue; const dt=document.createElement('dt'),dd=document.createElement('dd'); dt.textContent=label; dd.textContent=String(value); details.append(dt,dd);
      }
      status.textContent='Record loaded for your account.';
    } catch (_) { details.replaceChildren(); status.textContent='This indexed estimate is unavailable to your account or could not be loaded.'; }
  });
})();
