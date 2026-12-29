import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRegisterWorkbook,runRegisterOfficeScript} from './helpers/pay-month-register-office-script.mjs';

const schema=JSON.parse(readFileSync(new URL('../power-platform/pay-month-register-result.schema.json',import.meta.url),'utf8'));
const recordId='schema-fixture';
const source={mode:'replace-pay-month',recordId,employeeName:'Fictional',payMonth:'2026-10',rows:[
  {recordId:`${recordId}|2026-10-01`,date:'2026-10-01',start:'09:00',finish:'12:00',breakMinutes:0,note:'Fictional'},
  {recordId:`${recordId}|2026-10-02`,date:'2026-10-02',start:'09:00',finish:'12:00',breakMinutes:'',note:'Break not recorded'}
]};
const output=JSON.parse(JSON.stringify(runRegisterOfficeScript(createRegisterWorkbook('Fictional','2026-10'),source)));
assert.equal(typeof output.verifiedRowsJson,'string','full-row evidence is returned as JSON text to avoid unsupported nullable Office Script return types');
const proofRows=JSON.parse(output.verifiedRowsJson);
assert.equal(proofRows[0].breakMinutes,0,'a recorded zero break remains zero');
assert.equal(proofRows[1].breakMinutes,null,'an unrecorded break remains null');
function check(value,rule){
  const types=Array.isArray(rule.type)?rule.type:[rule.type];
  const actual=value===null?'null':Array.isArray(value)?'array':Number.isInteger(value)?'integer':typeof value;
  if(!types.includes(actual))return false;
  if(actual==='object')return (rule.required||[]).every(key=>Object.hasOwn(value,key)) && Object.entries(rule.properties||{}).every(([key,child])=>!Object.hasOwn(value,key)||check(value[key],child));
  if(actual==='array')return value.every(item=>check(item,rule.items));
  return true;
}
assert.equal(check(output,schema),true,'the actual register output and unknown-break nulls fit the proposed flow schema');
const missing=structuredClone(output);delete missing.verifiedRowsJson;
assert.equal(check(missing,schema),false,'the flow schema requires the full-row evidence field');
assert.deepEqual(JSON.parse(output.verifiedRecordIdsJson),output.verifiedRecordIds,'both serialized proof fields identify the same rows');
assert.equal(schema.properties.verifiedRowsJson.type,'string');
assert.equal(check({...output,verifiedRowsJson:proofRows},schema),false,'the flow expects serialized row evidence');
const rates = {schemaVersion:3,mode:source.mode,employeeName:source.employeeName,payMonth:source.payMonth,
  recordId,rows:[{
    recordId:source.rows[0].recordId,date:source.rows[0].date,startTime:'09:00',finishTime:'12:00',
    breakMinutes:0,absenceReason:'NA',totalMinutes:180,sourceBasicMinutes:null,sourceOt15Minutes:0,sourceOt20Minutes:null
  }]};
const ratedOutput=runRegisterOfficeScript(createRegisterWorkbook('Fictional','2026-10',{sourceRates:true}),rates,
  {publicationRevision:1,sourceGeneration:'a'.repeat(64)});
assert.equal(check(ratedOutput,schema),true);
const [ratedRow]=JSON.parse(ratedOutput.verifiedRowsJson);
assert.equal(ratedRow.recordId,rates.rows[0].recordId);
for (const key of ['sourceBasicMinutes','sourceOt15Minutes','sourceOt20Minutes']) {
  assert.equal(Object.hasOwn(proofRows[0],key),false,'legacy proofs omit source-rate columns');
  assert.equal(ratedRow[key],rates.rows[0][key],'nullable source rates preserve the distinction between null and zero');
}
console.log('PASS: proposed flow schema covers actual full-row and unknown-break Office Script output');
