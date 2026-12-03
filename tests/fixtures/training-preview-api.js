/* Synthetic, read-only responses for local Playwright recordings only. */
(function () {
  const tenant = {tenant_id:'training-organisation', tenant_name:'Example organisation'};
  const invoices = [
    {invoice_id:'demo-1',invoice_number:'DEMO-101',contact_name:'Example Engineering',type:'ACCREC',status:'AUTHORISED',date:'2026-10-01',due_date:'2026-11-01',total:1200,amount_due:800,amount_paid:400,currency:'GBP'},
    {invoice_id:'demo-2',invoice_number:'DEMO-102',contact_name:'Example Workshop',type:'ACCREC',status:'PAID',date:'2026-11-01',due_date:'2026-12-01',total:600,amount_due:0,amount_paid:600,currency:'GBP'}
  ];
  const page = {tenant, invoices, pagination:{has_more:false,page_limit:1000}, archive:{source:'sharepoint',stored:true,cached_at:'2026-12-01T12:00:00Z'}};
  const record = {kind:'tasks',source_record_id:'demo-task',task_title:'Training example: inspect a motor',employee_name:'Demo Employee',employee_upn:'demo.employee@example.invalid',record_date:'2026-11-12',status:'Pending'};
  const timesheet = {kind:'timesheets',source_record_id:'demo-timesheet',employee_name:'Demo Employee',employee_upn:'demo.employee@example.invalid',record_date:'2026-12-02',status:'Submitted',payload:{rows:[{date:'2026-12-02',start:'08:00',finish:'17:00',lunchMinutes:60}]}};
  window.GMTPortalApi = {
    enabled:()=>true,
    access:async()=>({isAdmin:true,isXeroAdmin:true,cacheOwner:'training'}),
    history:async kind=>({records:kind==='job-cards'?[{kind:'job-cards',source_record_id:'demo-job',job_ref:'DEMO-001',client:'Example Client'}]:[record,timesheet],meta:{visible_scope:'training example'}}),
    offsiteAppointments:async()=>({appointments:[{id:'demo-appointment',workDate:'2026-12-18',eta:'09:30',site:'Example Client, Croydon',assignedUpn:'demo.employee@example.invalid'}]}),
    receivablesSharedCache:async()=>({snapshot:{...tenant,complete:true,refreshed_at:'2026-12-01T12:00:00Z',older_paid_as_of:'2026-12-01T12:00:00Z',invoices}}),
    receivablesFollowups:async()=>({tenant_id:tenant.tenant_id,followups:[]}),
    receivablesCellRecords:async()=>({tenant_id:tenant.tenant_id,records:[],version:2}),
    xeroStatus:async()=>({configured:true,connections:[{...tenant,identity_status:'verified',refresh_health:'healthy',checked_at:'2026-12-01T12:00:00Z'}]}),
    xeroInvoices:async()=>page,
    xeroReceivablesPage:async()=>({...page,archive:{source:'xero',stored:false}}),
    xeroSetupData:async()=>({contacts:[{id:'demo-contact',name:'Example Engineering'}],accounts:[],tax_rates:[]}),
    xeroRecords:async()=>({records:[],pagination:{has_more:false}})
  };
}());
