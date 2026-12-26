// Construct one lookup per HTTP request. Never share tokens between requests.
export function createTaskInvoiceLookup(getInvoice, refreshToken) {
  const tokens=new Map();
  const tokenProvider=(env,connection)=>{
    const tenantId=connection.tenant_id;
    if (!tokens.has(tenantId)) tokens.set(tenantId,Promise.resolve().then(()=>refreshToken(env,connection)));
    return tokens.get(tenantId);
  };
  return (env,tenantId,invoiceId)=>getInvoice(env,tenantId,invoiceId,{tokenProvider});
}
