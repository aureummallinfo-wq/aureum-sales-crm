'use strict';

// Offline/server-internal candidate review workflow. No HTTP route or DB writer.
// actor and snapshot MUST come from trusted authenticated session/database reads,
// never browser-supplied identities, entitlements or reference rows.
const crypto=require('node:crypto');
const {parseExactPkr}=require('./verified-sales-ledger-domain');
const MAX_BATCH=500, MAX_ROWS=30000, DAY=86400000;
const REF=/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/;
const ACTIONS=new Set(['approve','amend','void']);
// Align target beneficiary roles with the candidate schema/operational report.
// A role alone does not create any target: independent approval is still required.
const ELIGIBLE_SALES_ROLES=new Set(['sales_agent','sales_manager','project_manager']);
const ref=x=>typeof x==='string'&&REF.test(x);
const sha=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function day(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const t=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===value?t:null;
}
function clock(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return null;
  const t=Date.parse(value);
  return Number.isFinite(t)&&new Date(t).toISOString()===(value.includes('.')?value:value.replace(/Z$/,'.000Z'))?t:null;
}
function permitted(actor,workspaceId,capability){
  return actor&&ref(actor.id)&&actor.workspaceId===workspaceId&&actor.active===true&&
    actor.role==='super_admin'&&actor.mustChangePassword!==true&&Array.isArray(actor.capabilities)&&actor.capabilities.includes(capability);
}
function requireAuthorization(actor,workspaceId,capability){
  if(!ref(workspaceId)||!permitted(actor,workspaceId,capability)){
    const e=new Error('Verified sales target administration is not permitted.');e.status=403;throw e;
  }
}
function uniqueIndex(rows,workspaceId,idKey='id'){
  if(!Array.isArray(rows)||rows.length>MAX_ROWS)throw new TypeError('Invalid target reference snapshot');
  const result=new Map();
  for(const row of rows){
    if(!row||row.workspaceId!==workspaceId)continue;
    if(!ref(row[idKey]))throw new TypeError('Malformed authorized target reference');
    if(result.has(row[idKey]))result.set(row[idKey],null);
    else result.set(row[idKey],row);
  }
  return result;
}
function nonnegativePkr(value){
  if(typeof value==='string'&&/^0(?:\.0{1,2})?$/.test(value))return '0.00';
  return parseExactPkr(value)?.amountPkr??null;
}
function period(start,end){
  const a=day(start),b=day(end);
  return a!==null&&b!==null&&a<b&&b-a<=366*DAY?{startDate:start,endDateExclusive:end,a,b}:null;
}
function validCalendar(row,range,now){
  if(!row||row.approved!==true||!Number.isSafeInteger(row.version)||row.version<1||clock(row.verifiedAt)===null||
      clock(row.verifiedAt)>now||clock(row.recordedAt)===null||clock(row.verifiedAt)>clock(row.recordedAt)||clock(row.recordedAt)>now||!ref(row.provenanceRef)||!ref(row.recordedBy)||!ref(row.verifiedBy)||row.recordedBy===row.verifiedBy||
      row.startDate!==range.startDate||row.endDateExclusive!==range.endDateExclusive||
      !Array.isArray(row.workingDates)||!row.workingDates.length||row.workingDates.length>366)return false;
  const dates=row.workingDates;
  return dates.every((x,i)=>day(x)!==null&&day(x)>=range.a&&day(x)<range.b&&(i===0||dates[i-1]<x));
}
const overlap=(a,b)=>a.startDate<b.endDateExclusive&&b.startDate<a.endDateExclusive;
const er=(row,code)=>({row:row+1,code});
function prepareTargetBatch({workspaceId,actor,snapshot,rows,asOf}={}){
  requireAuthorization(actor,workspaceId,'target_recorder');
  const now=clock(asOf);
  if(now===null||!snapshot||!ref(snapshot.version)||!Array.isArray(rows)||rows.length<1||rows.length>MAX_BATCH)throw new TypeError('Invalid target draft input');
  const agents=uniqueIndex(snapshot.agents,workspaceId),calendars=uniqueIndex(snapshot.calendars,workspaceId),existing=uniqueIndex(snapshot.targets,workspaceId);
  const errors=[],commands=[],seenKeys=new Set(),seenTargetIds=new Set();
  if([...existing.values()].some(x=>x&&(!['active','void'].includes(x.status)||!ref(x.agentId)||!ref(x.creditedTeamId)||!ref(x.calendarId)||!period(x.startDate,x.endDateExclusive)||!Number.isSafeInteger(x.version)||x.version<1)))errors.push({row:null,code:'malformed_target_snapshot'});
  for(let i=0;i<rows.length;i++){
    const r=rows[i];
    if(!r||typeof r!=='object'||Array.isArray(r)||!ACTIONS.has(r.action)){errors.push(er(i,'invalid_action'));continue;}
    const common=['action','idempotencyKey','provenanceRef'];
    const fields=r.action==='approve'?[...common,'agentId','startDate','endDateExclusive','calendarId','quantityTarget','valueTargetPkr']:
      r.action==='amend'?[...common,'targetId','quantityTarget','valueTargetPkr']:[...common,'targetId'];
    if(Object.keys(r).some(k=>!fields.includes(k))||fields.some(k=>!Object.hasOwn(r,k))||!ref(r.idempotencyKey)||!ref(r.provenanceRef)){
      errors.push(er(i,'unexpected_or_missing_fields'));continue;
    }
    if(seenKeys.has(r.idempotencyKey)){errors.push(er(i,'duplicate_idempotency_key'));continue;}seenKeys.add(r.idempotencyKey);
    let old=null;
    if(r.action!=='approve'){
      old=existing.get(r.targetId);
      if(!old||old.status!=='active'||!Number.isSafeInteger(old.version)||old.version<1){
        errors.push(er(i,'unverified_active_target'));continue;
      }
      if(seenTargetIds.has(r.targetId)){errors.push(er(i,'duplicate_target_change'));continue;}seenTargetIds.add(r.targetId);
    }
    const agentId=old?.agentId??r.agentId,agent=agents.get(agentId);
    if(!agent||agent.id===actor.id||agent.active!==true||!ELIGIBLE_SALES_ROLES.has(agent.role)||!ref(agent.teamId)){
      errors.push(er(i,'agent_not_eligible'));continue;
    }
    if(old&&old.creditedTeamId!==agent.teamId){errors.push(er(i,'agent_team_changed_requires_manual_review'));continue;}
    const startDate=old?.startDate??r.startDate,endDateExclusive=old?.endDateExclusive??r.endDateExclusive;
    const range=period(startDate,endDateExclusive),calendarId=old?.calendarId??r.calendarId,calendar=calendars.get(calendarId);
    if(!range||!validCalendar(calendar,range,now)){errors.push(er(i,'calendar_or_period_not_approved'));continue;}
    const qty=r.action==='void'?null:r.quantityTarget,amt=r.action==='void'?null:nonnegativePkr(r.valueTargetPkr);
    if(r.action!=='void'&&(!Number.isSafeInteger(qty)||qty<0||qty>2147483647||amt===null)){
      errors.push(er(i,'invalid_quantity_or_exact_pkr_target'));continue;
    }
    const command={action:r.action,idempotencyKey:r.idempotencyKey,provenanceRef:r.provenanceRef,
       targetId:old?.id??null,expectedTargetVersion:old?.version??null,agentId,creditedTeamId:agent.teamId,
       startDate,endDateExclusive,calendarId,calendarVersion:calendar.version,quantityTarget:qty,valueTargetPkr:amt};
    commands.push({row:i,command,calendarEvidence:{version:calendar.version,verifiedAt:calendar.verifiedAt,recordedAt:calendar.recordedAt,workingDates:[...calendar.workingDates].sort(),provenanceRef:calendar.provenanceRef}});
  }
  // Existing active targets are not overwritten by a new overlapping target.
  // Amend or void first in a separate reviewed command; no ambiguous in-batch ordering.
  for(const {row,command:c} of commands){
    if(c.action==='void')continue;
    const active=[...existing.values()].filter(x=>x&&x.status==='active'&&x.agentId===c.agentId&&x.id!==c.targetId);
    if(active.some(t=>!period(t.startDate,t.endDateExclusive)||overlap(c,t)))errors.push(er(row,'existing_target_period_overlap'));
    if(commands.some(x=>x.row!==row&&x.command.action!=='void'&&x.command.agentId===c.agentId&&overlap(c,x.command)))errors.push(er(row,'batch_target_period_overlap'));
  }
  // If the reference snapshot is ambiguous, never issue a reviewable draft.
  if([...existing.values()].some(x=>x===null)||[...agents.values()].some(x=>x===null)||[...calendars.values()].some(x=>x===null))errors.push({row:null,code:'ambiguous_reference_snapshot'});
  if(errors.length)return {status:'rejected',errors,commands:[],canWrite:false,canActivateKpi:false};
  const body={workspaceId,recordedBy:actor.id,referenceVersion:snapshot.version,commands:commands.map(x=>x.command),calendarEvidence:commands.map(x=>x.calendarEvidence)};
  return {status:'awaiting_independent_review',draft:body,fingerprint:sha(body),canWrite:false,canActivateKpi:false};
}
// Compare an independently authenticated verifier's review against the server-held
// draft and a fresh authoritative snapshot. Digest is consistency, not authorization.
// Returning reviewReady does NOT mutate data, confer write access or enable KPI.
function reviewTargetBatch({prepared,recorder,verifier,snapshot,rows,asOf,expectedFingerprint}={}){
  const workspaceId=prepared?.draft?.workspaceId;
  requireAuthorization(recorder,workspaceId,'target_recorder');
  requireAuthorization(verifier,workspaceId,'target_verifier');
  if(recorder.id===verifier.id||prepared.draft.recordedBy!==recorder.id||prepared.draft.commands?.some(command=>command.agentId===verifier.id)){
    const e=new Error('Independent target approval required.');e.status=403;throw e;
  }
  if(prepared.status!=='awaiting_independent_review'||typeof expectedFingerprint!=='string'||
      expectedFingerprint!==prepared.fingerprint||sha(prepared.draft)!==expectedFingerprint){
    return {status:'rejected',reason:'invalid_or_tampered_draft',canWrite:false,canActivateKpi:false};
  }
  const current=prepareTargetBatch({workspaceId,actor:recorder,snapshot,rows,asOf});
  if(current.status!=='awaiting_independent_review'||current.fingerprint!==expectedFingerprint){
    return {status:'rejected',reason:'draft_changed_or_reference_stale',canWrite:false,canActivateKpi:false};
  }
  return {status:'review_ready_not_persisted',fingerprint:expectedFingerprint,recordedBy:recorder.id,verifiedBy:verifier.id,verifiedAt:asOf,
    commandCount:current.draft.commands.length,canWrite:false,canActivateKpi:false};
}
// Minimal import template for NEW plans only. Amendments/voids use separately
// reviewed structured commands. Identifiers, dates and numbers never need commas,
// newlines, formulas or free text, so these are deliberately not accepted.
const CSV_HEADERS=['agent_id','start_date','end_date_exclusive','calendar_id','quantity_target','value_target_pkr','provenance_ref','idempotency_key'];
function parseTargetPlanCsv(csv){
  if(typeof csv!=='string'||csv.length>262144||/[\x00-\x09\x0B-\x1F\x7F]/.test(csv.replace(/\r\n/g,'\n')))throw new TypeError('Invalid or oversized target plan CSV');
  const text=csv.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
  const lines=text.endsWith('\n')?text.slice(0,-1).split('\n'):text.split('\n');
  if(lines.length<2||lines.length>MAX_BATCH+1)throw new TypeError('Invalid number of target plan rows');
  const cells=line=>line.split(',').map(x=>{
    if(x.startsWith('"')&&x.endsWith('"')&&x.length>=2)x=x.slice(1,-1);
    if(x.includes('"')||!x||x!==x.trim()||/^[=+@-]/.test(x))throw new TypeError('Invalid target plan field');
    return x;
  });
  const header=cells(lines.shift());
  if(JSON.stringify(header)!==JSON.stringify(CSV_HEADERS))throw new TypeError('Target plan CSV headers do not match the approved template');
  return lines.map(line=>{
    const values=cells(line);
    if(values.length!==CSV_HEADERS.length)throw new TypeError('Target plan row has an incorrect field count');
    const [agentId,startDate,endDateExclusive,calendarId,quantity,valueTargetPkr,provenanceRef,idempotencyKey]=values;
    if(![agentId,calendarId,provenanceRef,idempotencyKey].every(ref)||!period(startDate,endDateExclusive)||
        !/^(?:0|[1-9]\d{0,9})$/.test(quantity)||Number(quantity)>2147483647||nonnegativePkr(valueTargetPkr)===null){
      throw new TypeError('Target plan contains invalid date, quantity, identifier or exact PKR');
    }
    return {action:'approve',agentId,startDate,endDateExclusive,calendarId,quantityTarget:Number(quantity),valueTargetPkr,provenanceRef,idempotencyKey};
  });
}
function prepareTargetCsvBatch({csv,workspaceId,actor,snapshot,asOf}={}){
  requireAuthorization(actor,workspaceId,'target_recorder');
  return prepareTargetBatch({workspaceId,actor,snapshot,rows:parseTargetPlanCsv(csv),asOf});
}
module.exports={prepareTargetBatch,reviewTargetBatch,parseTargetPlanCsv,prepareTargetCsvBatch};
