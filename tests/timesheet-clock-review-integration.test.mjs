import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readOwnershipReviewedPayMonthPreview} from '../cloudflare-worker/src/index.js';

test('the protected preview reads clock events without writing or authorising delivery', async () => {
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE records(record_id TEXT,owner_oid TEXT,owner_upn TEXT,kind TEXT,status TEXT,action TEXT,record_date TEXT,updated_at TEXT,payload_json TEXT);
    CREATE TABLE timesheet_owner_revisions(owner_upn TEXT,revision INTEGER);
    CREATE TABLE timesheet_import_source_days(owner_oid TEXT,owner_upn TEXT,source_day TEXT);
    CREATE TABLE timesheet_ownership_reviews(review_id INTEGER,record_id TEXT,record_revision INTEGER,payload_sha256 TEXT,subject_oid TEXT);
    CREATE TABLE timesheet_ownership_review_events(event_id INTEGER,review_id INTEGER,event_type TEXT);
    CREATE TABLE timesheet_review_record_revisions(record_id TEXT,revision INTEGER);`);
  const oid='11111111-1111-4111-8111-111111111111',upn='staff@example.test',date='2026-12-14';
  const insert=db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?,?,?,?)');
  for(const [id,time] of [['clock-1','08:00'],['clock-2','10:00']])insert.run(id,oid,upn,'clock','Submitted','clock_in',date,'2026-12-14T12:00:00Z',JSON.stringify({date,time,row:{Date:date}}));
  let scanCount=0,mutateOnSecondScan=false;
  const DB={prepare(sql){const make=args=>({bind(...values){return make(values)},first(){return db.prepare(sql).get(...args)||null},all(){if(sql.includes('SELECT r.*,v.revision')){scanCount++;if(mutateOnSecondScan&&scanCount===2)db.prepare('UPDATE records SET updated_at=? WHERE record_id=?').run('2026-12-14T13:00:00Z','clock-1')}return {results:db.prepare(sql).all(...args)}},run(){throw Error('Unexpected write')}});return make([])}};
  const env={DB,ENTRA_TENANT_ID:'tenant',SHAREPOINT_GRAPH_CLIENT_ID:'client',SHAREPOINT_GRAPH_CLIENT_SECRET:'test-value',SHAREPOINT_SITE_ID:'site',SHAREPOINT_DRIVE_ID:'drive'};
  const previous=globalThis.fetch;
  globalThis.fetch=async url=>{
    if(String(url).startsWith('https://login.microsoftonline.com/'))return Response.json({access_token:'local-test-token',expires_in:3600});
    if(String(url).startsWith('https://graph.microsoft.com/v1.0/users/'))return Response.json({id:oid,userPrincipalName:upn});
    throw Error('Unexpected network request');
  };
  try {
    const result=await readOwnershipReviewedPayMonthPreview(env,{oid,upn},{start:'2026-11-23',cycleEnd:'2026-12-27'},'selected-correction');
    assert.equal(result.scope,'review-only');
    assert.deepEqual(result.rows,[]);
    assert.equal(result.clockHistory[0].status,'conflicting-events');
    assert.deepEqual(result.clockHistory[0].events.map(event=>event.payload.time),['08:00','10:00']);
    insert.run('wrong-owner',oid,'other@example.test','clock','Submitted','clock_in',date,'2026-12-14T12:00:00Z',JSON.stringify({date,time:'09:00',row:{Date:date}}));
    await assert.rejects(readOwnershipReviewedPayMonthPreview(env,{oid,upn},{start:'2026-11-23',cycleEnd:'2026-12-27'},'selected-correction'),/review/i);
    db.prepare('DELETE FROM records WHERE record_id=?').run('wrong-owner');
    scanCount=0;mutateOnSecondScan=true;
    await assert.rejects(readOwnershipReviewedPayMonthPreview(env,{oid,upn},{start:'2026-11-23',cycleEnd:'2026-12-27'},'selected-correction'),/review/i);
  } finally {globalThis.fetch=previous;db.close()}
});
