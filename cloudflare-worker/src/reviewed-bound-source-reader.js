// Read-only provider review check; it does not grant publication authority.
import {readPublicationSourceForRun} from './timesheet-source-publication-guard.js';
import {verifyBoundImportedReviews} from './index.js';
const stale=()=>Object.assign(new Error('The bound source review is unavailable'),{status:409});
export async function readReviewedBoundSource(env,binding,deps={}){
 const read=deps.readSource||((value)=>readPublicationSourceForRun(env,value));
 const held=deps.hasImportHold||(async recordId=>!!(await env.DB.prepare('SELECT 1 AS held FROM timesheet_import_source_holds WHERE record_id=?').bind(recordId).first()));
 const verify=deps.verifyReviews||((value)=>verifyBoundImportedReviews(env,value));
 const before=await read(binding);
 if(!before?.recordId)throw stale();
 const hasHold=await held(before.recordId);
 if(hasHold&&await verify(binding)!==true)throw stale();
 const after=await read(binding);
 if(!after||['recordId','payMonth','generation','publicationRevision','sourceBase64'].some(key=>after[key]!==before[key])||await held(before.recordId)!==hasHold)throw stale();
 return after;
}
