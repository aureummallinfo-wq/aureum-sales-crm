'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {previewLeadReminders}=require('../../../../scripts/preview-lead-reminders');
const workspaceId='11111111-1111-4111-8111-111111111111';
test('operator preview is bounded, serially read-only, advances cursors and produces aggregate-only output',async()=>{
  const calls=[];
  const run=kind=>async(_,args)=>{
    calls.push([kind,args.cursor,args.dryRun,args.scanLimit||args.limit]);
    return {created:0,scanned:100,wouldCreate:3,nextCursor:args.cursor===null?'internal-cursor':null,dueSoon:1,overdue:2};
  };
  const result=await previewLeadReminders({},{
    workspaceId,pages:2,scan:100,runResponse:run('verified'),runAttention:run('legacy'),pause:async()=>{}
  });
  assert.deepEqual(calls,[['verified',null,true,100],['verified','internal-cursor',true,100],
    ['legacy',null,true,100],['legacy','internal-cursor',true,100]]);
  assert.equal(result.legacy.wouldCreate,6);assert.equal(result.verified.dueSoon,2);
  assert.ok(result.verified.complete&&result.legacy.complete);
  assert.doesNotMatch(JSON.stringify(result),/internal-cursor|11111111/);
  await assert.rejects(previewLeadReminders({},{workspaceId,pages:13}),/Preview pages/);
  await assert.rejects(previewLeadReminders({},{workspaceId,pages:1,runResponse:async()=>({created:1,scanned:10})}),/Unexpected read-only/);
});
