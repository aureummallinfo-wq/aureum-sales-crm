'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

test('KPI memory compatibility routes fail closed and preserve authentication', async t => {
  const api = await startApiServer(t);
  const route = '/api/reports/kpi?dateRange=today';
  const anonymous = await api.request(route);
  assert.equal(anonymous.response.status, 401, anonymous.text);
  const agent = await api.login('adan@aureum.com');
  const denied = await api.request(route, {headers:{cookie:agent}});
  assert.equal(denied.response.status, 403, denied.text);
  const manager = await api.login('dua@aureum.com');
  for (const [path,method,body] of [
    [route,'GET'],
    ['/api/reports/kpi/drill-down','GET'],
    ['/api/reports/kpi/export','POST','{"snapshotId":"not-a-snapshot"}']
  ]) {
    const reply = await api.request(path,{method,headers:{cookie:manager,'content-type':'application/json'},...(body?{body}:{})});
    assert.equal(reply.response.status,503,reply.text);
    assert.equal(reply.body.error.code,'KPI_SOURCE_UNAVAILABLE');
    assert.equal(reply.body.data,undefined);
  }
});

test('KPI requests cannot bypass the dedicated snapshot endpoint through the legacy memory export', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const agent = await api.login('adan@aureum.com');
  const post = (path,body,cookie) => api.request(path,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)});
  for (const [path,body] of [
    ['/api/reports/export',{reportSection:'kpi',dateRange:'all'}],
    ['/api/reports/export?reportSection=KPI',{dateRange:'all'}],
    ['/api/reports/export?reportSection=activity&reportSection=kpi',{reportSection:'activity',dateRange:'all'}]
  ]) {
    const result = await post(path,body,manager);
    assert.equal(result.response.status,400,result.text);
    assert.equal(result.body.error.code,'KPI_SNAPSHOT_REQUIRED');
    assert.ok(!result.response.headers.get('x-report-snapshot-id'));
    assert.ok(!result.response.headers.get('content-type')?.includes('text/csv'));
  }
  const denied = await post('/api/reports/export',{reportSection:'kpi'},agent);
  assert.equal(denied.response.status,400,denied.text);
  assert.equal(denied.body.error.code,'KPI_SNAPSHOT_REQUIRED');
  const activity = await post('/api/reports/export',{reportSection:'activity',dateRange:'all'},manager);
  assert.equal(activity.response.status,200,activity.text);
  assert.match(activity.text,/^Hour,Calls,Meetings,Messages,Visits,Follow-ups,Total/);
  const existing = await post('/api/reports/export',{dateRange:'all'},manager);
  assert.equal(existing.response.status,200,existing.text);
  assert.match(existing.text,/^Agent,Assigned,Contacted,ART %/);
});
