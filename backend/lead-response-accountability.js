'use strict';

// Immutable assignment-epoch response measurement. The approved legacy ART
// calculation is separate. This module is pure: callers must provide permission-
// scoped, server-verified evidence, never infer assignment dates from lead edits.
const WINDOW_HOURS = 24;
const WINDOW_MS = WINDOW_HOURS * 60 * 60 * 1000;
const STATES = Object.freeze(['timely', 'worked_late', 'overdue_untouched', 'pending',
  'transferred_before_deadline', 'unknown']);
const SCOPE = 'assignment_epochs_in_currently_visible_leads';
const norm = value => String(value ?? '').trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
const ident = value => typeof value === 'string' && value.trim() ? value.trim() : null;
const time = value => {
  if (value instanceof Date) { if (!Number.isFinite(value.getTime())) return null; value = value.toISOString(); }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};
const stamp = value => value == null ? null : new Date(value).toISOString();
const metadataFor = event => {
  let m = event?.metadata;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch { return {}; } }
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
};
const callTypes = new Set(['call','phone','phone call','answered call','call attempt','call logged','call completed']);
const messageTypes = new Set(['message','whatsapp','sms','email','catalogue','catalog','catalogue sent','catalogue shared',
  'whatsapp sent','sms sent','email sent','message sent','message delivered']);
const meetingTypes = new Set(['meeting','meet client','company meeting','outside meeting','video meeting','site visit',
  'client visit','outdoor visit','company visit','visit completed','meeting completed']);
const followupTypes = new Set(['follow up','follow ups','followup','customer contacted','payment plan follow up',
  'follow up completed','payment plan discussion']);
function category(value) {
  if (callTypes.has(value)) return 'call';
  if (messageTypes.has(value)) return 'message';
  if (meetingTypes.has(value)) return 'meeting';
  if (followupTypes.has(value)) return 'followup';
  return null;
}
const callOutcomes = new Set(['answered','connected','interested','needs more details','requested site visit',
  'asked to call later','payment plan discussion','not interested','not answered','no answer','unanswered','busy',
  'wrong number','phone switched off','call rejected']);
const messageOutcomes = new Set(['sent','delivered','read','opened','customer replied','replied','no reply',
  'failed','delivery failed','bounced','not delivered','sent/shared','shared','customer requested details',
  'requested details']);
const meetingOutcomes = new Set(['done','attempt','completed','visit completed','customer unavailable','customer no show']);
const performedFollowupOutcomes = new Set(['contacted','customer contacted','connected','answered','successful contact',
  'not answered','no answer','busy','wrong number','phone switched off','call rejected','sent','customer replied',
  'payment plan discussion']);
const performedLabels = new Set(['answered call','call attempt','call logged','call completed','catalogue sent',
  'catalogue shared','whatsapp sent','sms sent','email sent','message sent','message delivered','visit completed',
  'meeting completed','customer contacted','follow up completed','payment plan discussion']);
const nonPerformed = /\b(scheduled|schedule|pending|planned|rescheduled|cancelled|canceled|not performed|not completed|missed|overdue|due|arrange meeting|booking|reminder|draft|deleted)\b/;

// The strict *recorded* response classifier does NOT attest that a reported
// action was genuinely performed. The writer and epoch projection separately
// require a validated, transactionally bound server audit for strict KPI credit.
// Free text, profile edits, tags, notes, terminal dispositions and next-task
// metadata cannot be converted into customer-facing work by this classifier.
function classifyQualifyingResponse(event) {
  if (!event || typeof event !== 'object') return null;
  const m = metadataFor(event);
  const raw = norm(event.type ?? event.activity_type ?? event.activityType ?? event.task_type ?? event.taskType);
  const task = norm(m.task_type ?? event.task_type ?? event.taskType ?? raw);
  const action = norm(m.task_action ?? event.task_action ?? event.action);
  const subtype = norm(m.task_subtype ?? event.task_subtype ?? event.subtype);
  const outcome = norm(m.task_outcome ?? event.task_outcome ?? event.outcome ?? m.outcome ?? event.result);
  const state = norm(m.call_state ?? m.task_state ?? event.call_state ?? event.task_state ?? event.callState ?? event.state ?? event.status);
  if (m.terminal_status || event.terminal_status || event.terminalStatus ||
      /\b(profile|lead|customer|tags?|status|note|assignment) (created|updated|added|changed|assigned|reassigned|imported|synced|deleted|merged)\b/.test(raw) ||
      /\b(assigned|reassigned|imported|synced|closed won|closed lost|duplicate webhook|not interested)\b/.test(raw) ||
      [raw, task, action, subtype, outcome, state].some(v => nonPerformed.test(v)) ||
      [event.performed, event.completed, m.performed, m.completed].some(v => v === false || norm(v) === 'false')) return null;
  const kind = category(task);
  // Unknown or mismatching event labels cannot be rescued by injecting work
  // metadata into an administrative activity.
  if (!kind || (raw && category(raw) !== kind)) return null;
  if (kind === 'call' && callOutcomes.has(outcome)) return kind;
  if (kind === 'call' && [state,subtype].some(v => ['answered','connected','not answered','unanswered'].includes(v))) return kind;
  if (kind === 'message' && messageOutcomes.has(outcome)) return kind;
  if (kind === 'meeting' && meetingOutcomes.has(outcome) && subtype !== 'not interested client') return kind;
  if (kind === 'followup' && performedFollowupOutcomes.has(outcome)) return kind;
  // Explicit already-performed legacy labels are evidence of a recorded action.
  // A contradictory explicit unknown outcome does not prove work.
  if (!outcome && performedLabels.has(raw)) return kind;
  return null;
}

const rowOwner = row => ident(row.agentId ?? row.ownerId ?? row.assigned_to_user_id ?? row.to_agent_id);
const rowLead = row => ident(row.leadId ?? row.lead_id);
const rowStart = row => time(row.startedAt ?? row.assignedAt ?? row.assigned_at ?? row.at ?? row.created_at);
const rowEnd = row => time(row.endedAt ?? row.ended_at ?? row.supersededAt);
const rowId = row => ident(row.assignmentId ?? row.id);
const eventActor = event => Object.hasOwn(event, 'responseActorId') ? ident(event.responseActorId)
  : ident(event.actorId ?? event.agentId ?? event.actor_user_id ?? event.agent_id ?? event.user_id);
const eventTime = event => time(event.at ?? event.activity_at ?? event.createdAt ?? event.created_at);
const eventId = event => ident(event.workEventId ?? event.work_event_id ?? event.id);
const bindingId = event => ident(event.verifiedAssignmentId ?? event.verified_assignment_id);
const statusKey = state => ({timely:'timely',worked_late:'workedLate',overdue_untouched:'overdueUntouched',
  pending:'pending',transferred_before_deadline:'transferredBeforeDeadline',unknown:'unknown'})[state];

// Convert repository history rows to assignment epochs. Each new epoch must
// be independently attested by the transactional writer. An unaudited row is
// visible as unknown, never backfilled. Current owner without a usable epoch
// produces an explicit unknown coverage row, with no invented date or ID.
function projectAssignmentEpochs(leads, {asOf, current = false} = {}) {
  const cutoff = time(asOf);
  if (cutoff === null || !Array.isArray(leads)) return [];
  const epochs = [];
  for (const lead of leads) {
    const leadId = ident(lead?.id);
    if (!leadId) continue;
    const all = Array.isArray(lead.assignments) ? lead.assignments : [];
    const ordered = all.filter(row => row && rowStart(row) !== null && rowStart(row) < cutoff)
      .sort((a,b) => rowStart(a)-rowStart(b) || String(rowId(a)).localeCompare(String(rowId(b))));
    const malformed = all.some(row => !row || rowStart(row) === null);
    const transitions = [];
    for (const row of ordered) {
      const previous = transitions.at(-1);
      const owner = rowOwner(row);
      // Team-only changes retain the previous ownership epoch. Ambiguous equal
      // timestamps are NOT silently discarded as harmless duplicates.
      if (previous && rowOwner(previous) === owner && rowStart(previous) !== rowStart(row)) continue;
      transitions.push(row);
    }
    for (let index=0;index<transitions.length;index++) {
      const row = transitions[index], previous = transitions[index-1], next = transitions[index+1];
      const agentId = rowOwner(row);
      if (!agentId || agentId === 'unassigned') continue;
      const startedAt = rowStart(row), endedAt = next ? rowStart(next) : null;
      const sameTime = (previous && rowStart(previous) === startedAt) || (next && endedAt === startedAt);
      // A subsequent unverified boundary or contradictory from-owner means
      // even a verified start cannot establish the full obligation interval.
      const nextProven = !next || (next.responseHistoryVerified === true &&
        Object.hasOwn(next,'fromOwnerId') && ident(next.fromOwnerId) === agentId);
      const currentOwnerMatches = !current || Boolean(next) || ident(lead.ownerId) === agentId;
      const historyComplete = !malformed && !!rowId(row) && row.responseHistoryVerified === true &&
        row.requiresAction === true && !sameTime && nextProven && currentOwnerMatches;
      epochs.push({id:rowId(row),leadId,agentId,startedAt:stamp(startedAt),endedAt:stamp(endedAt),
        historyComplete, current:!next && Boolean(currentOwnerMatches)});
    }
    if (current && ident(lead.ownerId) && lead.ownerId !== 'unassigned' &&
      (!transitions.length || rowOwner(transitions.at(-1)) !== ident(lead.ownerId))) {
      epochs.push({id:null,leadId,agentId:ident(lead.ownerId),startedAt:null,endedAt:null,
        historyComplete:false,current:true});
    }
  }
  return epochs;
}

function lowerBound(list, target) {
  let lo=0,hi=list.length;
  while (lo<hi) { const mid=(lo+hi)>>>1; if (list[mid].at<target) lo=mid+1; else hi=mid; }
  return lo;
}

// Input arrays are trusted repository projections and filtered by authorized
// owner IDs in addition to upstream lead-scope SQL. Historical rows from a
// former lead owner cannot be credited to its current owner.
function buildAssignmentResponseFacts({assignments,events,asOf,from,allowedAgentIds,
  workEvidenceComplete=false,requireVerifiedEvents=false} = {}) {
  const cutoff=time(asOf), start=from==null?null:time(from);
  if (cutoff===null || (from!=null && start===null) || !Array.isArray(assignments) || !Array.isArray(events)) return [];
  const allowed=Array.isArray(allowedAgentIds)?new Set(allowedAgentIds.map(ident).filter(Boolean)):null;
  const byLeadActor=new Map(), corruptLeads=new Set(), seen=new Map(), conflictingIds=new Set();
  for (const event of events) {
    const kind=classifyQualifyingResponse(event);
    if (!kind) continue;
    const lid=rowLead(event),actor=eventActor(event),at=eventTime(event),id=eventId(event),binding=bindingId(event);
    if (!lid || requireVerifiedEvents && !binding) continue;
    if (!id || at===null || !actor) { corruptLeads.add(lid); continue; }
    if (at>=cutoff) continue; // same half-open report cutoff as KPI source query
    const signature=JSON.stringify([lid,actor,at,kind,binding]);
    const previous=seen.get(id);
    if (previous) {
      if (previous.signature!==signature) {
        corruptLeads.add(lid);corruptLeads.add(previous.leadId);conflictingIds.add(id);
      }
      continue;
    }
    seen.set(id,{signature,leadId:lid,id,actor,at,kind,binding});
  }
  for (const e of seen.values()) {
    if (conflictingIds.has(e.id)) continue;
    const key=JSON.stringify([e.leadId,e.actor]);
    if (!byLeadActor.has(key)) byLeadActor.set(key,[]);
    byLeadActor.get(key).push(e);
  }
  for (const list of byLeadActor.values()) list.sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));

  const result=[],assignmentIds=new Map(),badIds=new Set(),epochs=new Map();
  for (const row of assignments) {
    if (!row || !rowLead(row) || !rowOwner(row)) continue;
    const id=rowId(row),lid=rowLead(row),owner=rowOwner(row),at=rowStart(row),end=rowEnd(row);
    if (id) {
      const signature=JSON.stringify([lid,owner,at,end,row.historyComplete===true]);
      if (assignmentIds.has(id)) {
        if (assignmentIds.get(id)!==signature) badIds.add(id);
        continue;
      }
      assignmentIds.set(id,signature);
    }
    if (!epochs.has(lid)) epochs.set(lid,[]);
    epochs.get(lid).push({...row,_id:id,_lid:lid,_owner:owner,_at:at,_end:end});
  }
  for (const rows of epochs.values()) {
    rows.sort((a,b)=>(a._at??Infinity)-(b._at??Infinity));
    for (let i=0;i<rows.length;i++) {
      const row=rows[i],{_id:id,_lid:lid,_owner:owner,_at:at,_end:end}=row;
      const next=rows[i+1],prev=rows[i-1];
      if (owner==='unassigned'||allowed&&!allowed.has(owner) || at!==null&&(at>=cutoff||start!==null&&at<start)) continue;
      const deadline=at===null?null:at+WINDOW_MS;
      const effectiveEnd=end===null?cutoff:Math.min(end,cutoff);
      const current=row.current!==false&&(end===null||end>=cutoff);
      let state='unknown',reason='Assignment start, owner, or history is not verified',first=null;
      const overlap=at!==null&&(
        prev && prev._at!==null && (prev._at===at || prev._end===null || prev._end>at) ||
        next && next._at!==null && (next._at===at || end===null || end>next._at));
      if (id&&at!==null&&row.historyComplete===true&&!badIds.has(id)&&!overlap&&
          (row.endedAt==null&&row.ended_at==null&&row.supersededAt==null||end!==null&&end>at)) {
        const list=byLeadActor.get(JSON.stringify([lid,owner]))||[];
        for(let j=lowerBound(list,at);j<list.length&&list[j].at<effectiveEnd;j++){
          const event=list[j];
          if (requireVerifiedEvents&&event.binding!==id || event.binding&&event.binding!==id ||
              event.at===at&&event.binding!==id) continue;
          first=event;break;
        }
        const ambiguousAtStart=!requireVerifiedEvents && list[lowerBound(list,at)]?.at===at && !list[lowerBound(list,at)].binding;
        const evidenceReady=workEvidenceComplete===true&&!corruptLeads.has(lid)&&!ambiguousAtStart;
        // A known early verified response is sufficient to prove compliance
        // even under partial work history, but the exact first latency is not.
        if(first&&first.at<=deadline){state='timely';reason=null;}
        else if(evidenceReady){
          if(first){state='worked_late';reason=null;}
          else if(effectiveEnd>=deadline){state='overdue_untouched';reason=null;}
          else if(end!==null&&end<cutoff){state='transferred_before_deadline';reason=null;}
          else{state='pending';reason=null;}
        }else{reason='Qualifying response history is incomplete';}
        result.push({assignmentId:id,leadId:lid,agentId:owner,startedAt:stamp(at),endedAt:stamp(end),
          deadlineAt:stamp(deadline),current,state,reason,firstResponseAt:first?stamp(first.at):null,
          firstResponseEventId:first?.id??null,elapsedMs:first&&evidenceReady?first.at-at:null});
      } else {
        result.push({assignmentId:id,leadId:lid,agentId:owner,startedAt:stamp(at),endedAt:stamp(end),
          deadlineAt:null,current,state,reason,firstResponseAt:null,firstResponseEventId:null,elapsedMs:null});
      }
    }
  }
  return result;
}

function tally(facts) {
  const counts={assignmentCount:0,timely:0,workedLate:0,overdueUntouched:0,pending:0,transferredBeforeDeadline:0,unknown:0};
  for (const f of facts) {
    if (!STATES.includes(f?.state)) continue;
    counts.assignmentCount++;counts[statusKey(f.state)]++;
  }
  return counts;
}
function summarizeAssignmentResponses(facts,{availability=true}={}) {
  const rows=Array.isArray(facts)?facts:[];
  const counts=tally(rows),current=tally(rows.filter(row=>row.current===true));
  const matured=counts.timely+counts.workedLate+counts.overdueUntouched;
  const status=availability===false||availability==='unavailable'?'unavailable':
    (availability!==true||counts.unknown>0)?'partial':'available';
  const reason=status==='unavailable'?'Assignment accountability evidence is unavailable':
    status==='partial'?'Assignment or qualifying-response evidence is incomplete; known recorded counts only':null;
  return {status,scope:SCOPE,windowHours:WINDOW_HOURS,...counts,matured,
    compliancePct:status==='available'&&matured?counts.timely*100/matured:null,current,reason};
}

module.exports={WINDOW_HOURS,WINDOW_MS,STATES,classifyQualifyingResponse,projectAssignmentEpochs,
  buildAssignmentResponseFacts,summarizeAssignmentResponses};
