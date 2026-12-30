'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {responseAccountabilityMarkup: markup} = require('../../../../frontend/features/reports/kpi-report-module');

const complete = {status:'available',assignmentCount:10,timely:5,workedLate:1,overdueUntouched:2,pending:1,transferredBeforeDeadline:1,unknown:0,compliancePct:62.5};
const report = {responseAccountability:complete,rows:[{agentId:'mine',name:'Agent <script>',responseAccountability:complete}]};

test('assignment SLA screen exposes overdue untouched and separates receipt ART',()=>{
  const html=markup(report,'SALES_AGENT');
  assert.match(html,/Assignment SLA · 24 hours/);
  assert.match(html,/Overdue untouched/);
  assert.match(html,/62\.5%/);
  assert.match(html,/receipt-based ART/);
  assert.match(html,/Agent &lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
});

test('incomplete evidence does not present a numerical SLA compliance percentage',()=>{
  const partial={...complete,status:'partial',unknown:3,compliancePct:100};
  const html=markup({responseAccountability:partial,rows:[{agentId:'mine',name:'Agent',responseAccountability:partial}]},'SALES_MANAGER');
  assert.match(html,/unverified/);
  assert.match(html,/percentage is withheld/);
  assert.doesNotMatch(html,/100%/);
});

test('HR, aggregate-only, and older snapshots do not render assignment SLA',()=>{
  assert.equal(markup(report,'HR'),'');
  assert.equal(markup({...report,aggregateOnly:true},'SUPER_ADMIN'),'');
  assert.equal(markup({},'SALES_AGENT'),'');
});
