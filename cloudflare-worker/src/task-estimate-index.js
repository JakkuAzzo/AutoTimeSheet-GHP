export function isEstimateIndexReference(ref) { return typeof ref === 'string' && /^idx-[a-f0-9]{64}$/.test(ref); }
export async function estimateIndexReference(id) {
  if (typeof id !== 'string' || !id.trim() || id.length > 2000) throw Object.assign(new Error('Invalid estimate identity'),{status:400});
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id));
  return 'idx-'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
