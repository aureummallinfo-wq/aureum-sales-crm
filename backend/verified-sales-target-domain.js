'use strict';

// Candidate target projection only. No production route or activation switch.
// Dates are half-open Pakistan local calendar periods. The explicit approved
// working dates, not inferred Fridays/holidays/HR records, allocate a target.
const { parseExactPkr } = require('./verified-sales-ledger-domain');
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/;
const DAY = 86400000, PKT = 18000000;
const MAX_MINOR = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_QTY = 2147483647n;
const EXACT_PKR = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^(\d{4}-\d{2}-\d{2})T([0-2]\d):([0-5]\d):([0-5]\d)(?:\.(\d{1,9}))?(?:Z|[+-]\d{2}:\d{2})$/;
const TYPES = new Set(['approve', 'amend', 'void']);
const id = v => typeof v === 'string' && ID.test(v);
const ref = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 250 && !/[\x00-\x1f\x7f]/.test(v);

function day(v) {
  if (typeof v !== 'string' || !DATE.test(v)) return null;
  const t = Date.parse(v + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v ? t/DAY : null;
}
function dayText(v) { return new Date(v * DAY).toISOString().slice(0, 10); }
function instant(v) {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  const m = typeof v === 'string' && INSTANT.exec(v);
  if (!m || day(m[1]) === null || Number(m[2]) > 23 || (m[5] && /[1-9]/.test(m[5].slice(3)))) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}
function period(startDate,endDateExclusive) {
  const start=day(startDate), end=day(endDateExclusive);
  return start!==null && end!==null && end>start && end-start<=366 ? {start,end} : null;
}
function parseTargetQuantity(value) {
  const s = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof s !== 'string' || !/^(?:0|[1-9]\d{0,9})$/.test(s)) return null;
  const n = BigInt(s);
  return n <= MAX_QTY ? n : null;
}
function parseTargetPkr(value) {
  if (typeof value !== 'string' || !EXACT_PKR.test(value)) return null;
  const [whole,fraction=''] = value.split('.');
  const cents = (fraction+'00').slice(0,2);
  const n = BigInt(whole)*100n+BigInt(cents);
  if (n > MAX_MINOR) return null;
  return {minor:n,amountPkr:whole+'.'+cents};
}
function normalizedCalendar(c) {
  if(!c || !['id','workspaceId','recordedBy','verifiedBy'].every(k=>id(c[k])) || c.recordedBy===c.verifiedBy || !ref(c.provenanceRef) ||
    !Number.isSafeInteger(c.version) || c.version<1) return null;
  const p=period(c.startDate,c.endDateExclusive), v=instant(c.verifiedAt), r=instant(c.recordedAt);
  if(!p || v===null || r===null || v>r || !Array.isArray(c.workingDates) || !c.workingDates.length) return null;
  const dates=c.workingDates.map(day);
  if(dates.some((d,i)=>d===null||d<p.start||d>=p.end||(i>0&&d<=dates[i-1]))) return null;
  return {id:c.id,workspaceId:c.workspaceId,...p,workingDates:dates,version:c.version,recordedBy:c.recordedBy,verifiedBy:c.verifiedBy,verifiedAt:v,recordedAt:r,provenanceRef:c.provenanceRef};
}
function normalizedHeader(h) {
  if(!h || !['id','workspaceId','agentId','calendarId','recordedBy','verifiedBy'].every(k=>id(h[k])) ||
    (h.creditedTeamId!=null&&!id(h.creditedTeamId)) || h.agentId==='unassigned' || h.recordedBy===h.verifiedBy) return null;
  const p=period(h.startDate,h.endDateExclusive);
  return p ? {id:h.id,workspaceId:h.workspaceId,agentId:h.agentId,creditedTeamId:h.creditedTeamId??null,calendarId:h.calendarId,recordedBy:h.recordedBy,verifiedBy:h.verifiedBy,...p} : null;
}
function normalizedEvent(e) {
  if(!e || !['id','workspaceId','targetId','actorId','verifierId','idempotencyKey'].every(k=>id(e[k])) || !TYPES.has(e.type) ||
    !Number.isSafeInteger(e.sequence)||e.sequence<1||e.actorId===e.verifierId||!ref(e.provenanceRef))return null;
  const v=instant(e.verifiedAt),r=instant(e.recordedAt);
  if(v===null||r===null||v>r)return null;
  const qty=parseTargetQuantity(e.quantityTarget),value=parseTargetPkr(e.valueTargetPkr);
  if(e.type==='void' ? e.quantityTarget!=null||e.valueTargetPkr!=null : qty===null||value===null)return null;
  return {id:e.id,workspaceId:e.workspaceId,targetId:e.targetId,actorId:e.actorId,verifierId:e.verifierId,idempotencyKey:e.idempotencyKey,
    sequence:e.sequence,type:e.type,verifiedAt:v,recordedAt:r,provenanceRef:e.provenanceRef,quantityTarget:e.type==='void'?null:qty.toString(),valueTargetPkr:e.type==='void'?null:value.amountPkr};
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Rational arithmetic preserves exact daily contributions; round only for
// display, never when testing the actual against a target.
function gcd(a,b){while(b){const t=a%b;a=b;b=t;}return a||1n;}
function fraction(n,d=1n){const k=gcd(n,d);return {n:n/k,d:d/k};}
function plus(a,b){return fraction(a.n*b.d+b.n*a.d,a.d*b.d);}
function format(f,decimals=2){
  const scale=10n**BigInt(decimals),q=(f.n*scale*2n+f.d)/(2n*f.d);
  const digits=q.toString().padStart(decimals+1,'0');
  return decimals?digits.slice(0,-decimals)+'.'+digits.slice(-decimals):digits;
}
function exact(f){return {numerator:f.n.toString(),denominator:f.d.toString()};}
const ratio=(actual,target)=>target.n===0n?null:format(fraction(actual*target.d*100n,target.n));
function zero(){return {qty:fraction(0n),minor:fraction(0n),actualQty:0n,actualMinor:0n};}
function addAmounts(a,b){
  return {qty:plus(a.qty,b.qty),minor:plus(a.minor,b.minor),actualQty:a.actualQty+b.actualQty,actualMinor:a.actualMinor+b.actualMinor};
}
function summarize(a,actualsAvailable){
  const qtyPct=actualsAvailable?ratio(a.actualQty,a.qty):null,valuePct=actualsAvailable?ratio(a.actualMinor,a.minor):null;
  return {
    targetQty:format(a.qty,6),targetValuePkr:format(fraction(a.minor.n,a.minor.d*100n)),
    targetQtyExact:exact(a.qty),targetValueMinorExact:exact(a.minor),
    actualQty:actualsAvailable?a.actualQty.toString():null,
    actualValuePkr:actualsAvailable?format(fraction(a.actualMinor,100n)):null,
    targetQtyPct:qtyPct,targetValuePct:valuePct,
    targetAchieved:qtyPct===null||valuePct===null?null:
      a.actualQty*a.qty.d>=a.qty.n&&a.actualMinor*a.minor.d>=a.minor.n?'Achieved':'Below target'
  };
}
function unavailableMetric(reason) { return {targetQty:null,targetValuePkr:null,targetQtyExact:null,targetValueMinorExact:null,actualQty:null,actualValuePkr:null,targetQtyPct:null,targetValuePct:null,targetAchieved:null,reason}; }

/** Allocation on already approved published target facts only. Validate the
 * published format again; no default workweeks, duplicate/calendar repair, or
 * inferred actuals. Actual facts must come from the separate certified ledger. */
function calculateTargetAchievement(targets,scope,sales=null,salesAvailability=false){
  const start=day(scope.startDate),end=day(scope.endDateExclusive),asOf=instant(scope.asOf);
  if(start===null||end===null||asOf===null||end<=start||end-start>366||!Array.isArray(scope.allowedAgentIds)||scope.allowedAgentIds.some(a=>!id(a)||a==='unassigned'))return null;
  // As-of includes the elapsed local working day; never allocate future dates.
  const cutoffDay=Math.min(end,Math.floor((asOf+PKT)/DAY)+1);
  if(cutoffDay<=start)return null;
  const eligible=[...new Set(scope.allowedAgentIds)].sort(), allowed=new Set(eligible);
  const buckets=new Map(eligible.map(agentId=>[agentId,{...zero(),intervals:[],invalid:false}]));
  const seenTargets=new Map(),contributions=[];
  for(const row of targets){
    if(!row||!allowed.has(row.agentId))continue;
    const b=buckets.get(row.agentId);
    const p=period(row.periodStart,row.periodEnd&&day(row.periodEnd)!==null?dayText(day(row.periodEnd)+1):null);
    if(!p||!id(row.id)||row.verified!==true){b.invalid=true;continue;}
    if(p.end<=start||p.start>=cutoffDay)continue;
    const qty=parseTargetQuantity(row.quantity),val=parseTargetPkr(row.valuePkr),dates=Array.isArray(row.workingDates)?row.workingDates.map(day):null;
    if(qty===null||!val||!dates?.length||dates.some((d,i)=>d===null||d<p.start||d>=p.end||(i>0&&d<=dates[i-1]))){b.invalid=true;continue;}
    const normalized={agentId:row.agentId,start:p.start,end:p.end,quantity:qty.toString(),valuePkr:val.amountPkr,dates};
    if(seenTargets.has(row.id)){
      const old=seenTargets.get(row.id);
      if(!same(old,normalized)){b.invalid=true;if(buckets.has(old.agentId))buckets.get(old.agentId).invalid=true;}
      continue;
    }
    seenTargets.set(row.id,normalized);
    const from=Math.max(p.start,start),to=Math.min(p.end,cutoffDay);
    const numerator=BigInt(dates.filter(d=>d>=from&&d<to).length),denominator=BigInt(dates.length);
    const qtyContribution=fraction(qty*numerator,denominator),minorContribution=fraction(val.minor*numerator,denominator);
    b.qty=plus(b.qty,qtyContribution);
    b.minor=plus(b.minor,minorContribution);
    contributions.push({id:row.id,agentId:row.agentId,startDate:dayText(from),targetQtyExact:exact(qtyContribution),targetValueMinorExact:exact(minorContribution),targetValuePkr:format(fraction(minorContribution.n,minorContribution.d*100n))});
    b.intervals.push([from,to]);
  }
  // The full selected elapsed period needs coverage, including closed dates.
  const configured=new Set();
  for(const [agent,b] of buckets){
    let cursor=start;
    for(const [from,to] of b.intervals.sort((a,b)=>a[0]-b[0]||a[1]-b[1])){
      if(from!==cursor){b.invalid=true;break;}
      cursor=to;
    }
    if(!b.invalid&&cursor===cutoffDay)configured.add(agent);
  }
  let actualsAvailable=salesAvailability===true&&Array.isArray(sales);
  const seenSales=new Map();
  if(actualsAvailable){
    for(const s of sales){
      if(!s||!id(s.id)||!id(s.creditedAgentId)){actualsAvailable=false;break;}
      if(!allowed.has(s.creditedAgentId))continue; // never mix untargeted agents
      const booking=instant(s.bookedAt),verification=instant(s.verifiedAt),amount=parseExactPkr(s.amountPkr);
      if(booking===null||verification===null||booking!==verification||s.verified!==true||s.status!=='booked'||!amount){actualsAvailable=false;break;}
      const bookingDay=Math.floor((booking+PKT)/DAY);
      if(bookingDay<start||bookingDay>=cutoffDay||booking>=asOf)continue;
      const normalized={agentId:s.creditedAgentId,booking,amountPkr:amount.amountPkr};
      if(seenSales.has(s.id)){
        if(!same(seenSales.get(s.id),normalized)){actualsAvailable=false;break;}
        continue;
      }
      seenSales.set(s.id,normalized);
      const b=buckets.get(s.creditedAgentId);b.actualQty++;b.actualMinor+=amount.minor;
    }
  }
  let sum=zero();
  const rows=eligible.map(agentId=>{
    const b=buckets.get(agentId);
    if(!configured.has(agentId))return {agentId,configured:false,invalid:b.invalid,...unavailableMetric('No complete verified target for selected period')};
    sum=addAmounts(sum,b);
    return {agentId,configured:true,...summarize(b,actualsAvailable)};
  });
  const coverage={eligible:eligible.length,configured:configured.size,missing:eligible.length-configured.size};
  const complete=configured.size>0&&configured.size===eligible.length;
  return {startDate:dayText(start),endDateExclusive:dayText(cutoffDay),coverage,actualsAvailable,rows,contributions:contributions.filter(c=>configured.has(c.agentId)),
    total:complete?summarize(sum,actualsAvailable):unavailableMetric('No complete verified target coverage'),
    configuredOnly:configured.size?summarize(sum,actualsAvailable):unavailableMetric('No approved target coverage')};
}

/** Project private independently verified target history to minimal KPI facts.
 * Workspace, agent eligibility and team authorization are supplied by the
 * trusted repository; documentary checks here defend malformed source facts. */
function projectVerifiedSalesTargets(input,scope){
  const diagnostics={invalidCalendars:0,invalidHeaders:0,invalidEvents:0,duplicateReplays:0,conflictingReplays:0,invalidHistories:0,overlappingTargets:0,unknownCredits:0};
  const unavailable=reason=>({targets:[],availability:'unavailable',reason,diagnostics,achievement:null});
  if(!input||!scope||!id(scope.workspaceId)||!Array.isArray(scope.allowedAgentIds)||scope.allowedAgentIds.some(a=>!id(a)||a==='unassigned')||
    (scope.teamId!=null&&!id(scope.teamId))||![input.targets,input.events,input.calendars].every(Array.isArray))return unavailable('Invalid authorized target contract');
  const p=period(scope.startDate,scope.endDateExclusive),asOf=instant(scope.asOf);
  if(!p||asOf===null)return unavailable('Invalid report period or snapshot');
  const cutoffDay=Math.min(p.end,Math.floor((asOf+PKT)/DAY)+1);
  // Historical report dates are not rewritten by later target revisions.
  const cutoff=Math.min(asOf,p.end*DAY-PKT);
  if(cutoffDay<=p.start)return unavailable('Selected report has no elapsed local date');
  if([input.targets,input.events,input.calendars].some(rows=>rows.some(row=>!row||row.workspaceId!==scope.workspaceId)))return unavailable('Target source failed workspace isolation');
  const calendars=new Map(),calendarKeys=new Map(),badCalendars=new Set(),headers=new Map(),bad=new Set();
  for(const row of input.calendars){
    const recordedAt=instant(row.recordedAt);
    if(recordedAt!==null&&recordedAt>=cutoff)continue;
    const c=normalizedCalendar(row);
    if(!c){diagnostics.invalidCalendars++;if(id(row.id))badCalendars.add(row.id);continue;}
    const old=calendars.get(c.id);
    if(old){if(same(old,c))diagnostics.duplicateReplays++;else{diagnostics.conflictingReplays++;badCalendars.add(c.id);}continue;}
    const key=c.start+':'+c.end+':'+c.version, oldKey=calendarKeys.get(key);
    if(oldKey){diagnostics.conflictingReplays++;badCalendars.add(oldKey.id);badCalendars.add(c.id);}
    calendars.set(c.id,c);calendarKeys.set(key,c);
  }
  for(const row of input.targets){
    const h=normalizedHeader(row);
    if(!h){diagnostics.invalidHeaders++;if(id(row.id))bad.add(row.id);continue;}
    const old=headers.get(h.id);
    if(old){if(same(old,h))diagnostics.duplicateReplays++;else{diagnostics.conflictingReplays++;bad.add(h.id);}continue;}
    headers.set(h.id,h);
  }
  const events=new Map(),keys=new Map(),byTarget=new Map(),futureOnly=new Set();
  for(const row of input.events){
    const recordedAt=instant(row.recordedAt);
    if(recordedAt!==null&&recordedAt>=cutoff){if(id(row.targetId))futureOnly.add(row.targetId);continue;}
    const e=normalizedEvent(row);
    if(!e){diagnostics.invalidEvents++;if(id(row.targetId))bad.add(row.targetId);continue;}
    const old=events.get(e.id);
    if(old){if(same(old,e))diagnostics.duplicateReplays++;else{diagnostics.conflictingReplays++;bad.add(old.targetId);bad.add(e.targetId);}continue;}
    const key=keys.get(e.idempotencyKey);
    if(key){diagnostics.conflictingReplays++;bad.add(key.targetId);bad.add(e.targetId);continue;}
    events.set(e.id,e);keys.set(e.idempotencyKey,e);
    if(!headers.has(e.targetId)){diagnostics.invalidEvents++;continue;}
    if(!byTarget.has(e.targetId))byTarget.set(e.targetId,[]);
    byTarget.get(e.targetId).push(e);
  }
  const active=[];
  for(const h of headers.values()){
    if(bad.has(h.id))continue;
    const history=(byTarget.get(h.id)||[]).sort((a,b)=>a.sequence-b.sequence);
    if(!history.length&&futureOnly.has(h.id))continue;
    const calendar=calendars.get(h.calendarId);
    let invalid=!history.length||!calendar||badCalendars.has(h.calendarId)||calendar.start!==h.start||calendar.end!==h.end,previous=null,voided=false;
    for(let i=0;i<history.length&&!invalid;i++){
      const e=history[i];
      if(e.sequence!==i+1||(i===0?e.type!=='approve'||e.actorId!==h.recordedBy||e.verifierId!==h.verifiedBy||
        calendar.verifiedAt>e.verifiedAt||calendar.recordedAt>e.recordedAt:
        e.type==='approve'||voided||e.verifiedAt<previous.verifiedAt||e.recordedAt<previous.recordedAt))invalid=true;
      if(e.type==='void')voided=true;
      previous=e;
    }
    if(invalid){diagnostics.invalidHistories++;bad.add(h.id);continue;}
    const last=history[history.length-1];
    if(last.type==='void')continue;
    active.push({h,calendar,last});
  }
  // Check period overlap across all active target headers in the authorized
  // workspace even before selecting individual agents. Adjacent periods are OK.
  const byAgent=new Map();
  for(const a of active){if(!byAgent.has(a.h.agentId))byAgent.set(a.h.agentId,[]);byAgent.get(a.h.agentId).push(a);}
  const overlapping=new Set();
  for(const sameAgent of byAgent.values()){
    let longest=null;
    for(const a of sameAgent.sort((a,b)=>a.h.start-b.h.start||a.h.end-b.h.end)){
      if(longest&&a.h.start<longest.h.end){overlapping.add(longest.h.id);overlapping.add(a.h.id);}
      if(!longest||a.h.end>longest.h.end)longest=a;
    }
  }
  diagnostics.overlappingTargets=overlapping.size;
  const allowed=new Set(scope.allowedAgentIds),targets=[];
  for(const {h,calendar,last} of active){
    if(overlapping.has(h.id)||h.end<=p.start||h.start>=cutoffDay||(scope.teamId!=null&&h.creditedTeamId!==scope.teamId))continue;
    if(!allowed.has(h.agentId)){if(scope.requireAllCredits===true)diagnostics.unknownCredits++;continue;}
    targets.push({id:h.id,agentId:h.agentId,periodStart:dayText(h.start),periodEnd:dayText(h.end-1),
      startDate:dayText(h.start),endDate:dayText(h.end-1),quantity:Number(last.quantityTarget),valuePkr:last.valueTargetPkr,
      workingDates:calendar.workingDates.map(dayText),verified:true});
  }
  targets.sort((a,b)=>a.agentId.localeCompare(b.agentId)||a.periodStart.localeCompare(b.periodStart)||a.id.localeCompare(b.id));
  const degraded=Object.entries(diagnostics).some(([k,n])=>k!=='duplicateReplays'&&n>0);
  const achievement=calculateTargetAchievement(targets,scope,input.sales,input.salesAvailability);
  // Do not publish a seemingly complete percentage while history is corrupt.
  if(degraded&&achievement){achievement.total=unavailableMetric('Incomplete verified target history');achievement.configuredOnly=unavailableMetric('Incomplete verified target history');
    achievement.rows=achievement.rows.map(r=>({agentId:r.agentId,configured:r.configured,...unavailableMetric('Incomplete verified target history')}));achievement.contributions=[];}
  return {targets,availability:degraded?'partial':true,reason:degraded?'Verified target history is incomplete or conflicting':null,diagnostics,achievement};
}

module.exports={parseTargetQuantity,parseTargetPkr,calculateTargetAchievement,projectVerifiedSalesTargets};
