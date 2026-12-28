'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CandidateTransport } = require('./source-candidate-qa');

const A='a'.repeat(64), P='b'.repeat(64), C='c'.repeat(64), D='d'.repeat(64), img='sha256:'+'e'.repeat(64), rel='f'.repeat(40);
const app='aureum-source-freeze-qa-app2', pgName='aureum-source-freeze-qa-pg', qa='org.aureum.freeze.qa';
const config={ack:'DISPOSABLE_QA_ONLY',database:'source_freeze_qa',role:'qa_admin',appName:app,pgName,appId:A,pgId:P,
  imageId:img,releaseSha:rel,planDigest:'1'.repeat(64),session:'candidate-test-01',stateDir:'/tmp/aureum-source-freeze-qa/state', dataDir:'/tmp/aureum-source-freeze-qa/pgdata',journalDir:'/root/aureum-source-freeze-qa-journal'};
function fixture() {
  const old={Id:A,Name:'/'+app,Image:'sha256:'+'0'.repeat(64),State:{Running:false,Restarting:false,Pid:0},
    HostConfig:{NetworkMode:'host',RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0}},
    Config:{Env:['PORT=19174','DATABASE_URL=postgresql://qa_admin:synthetic@127.0.0.1:5432/source_freeze_qa?sslmode=disable'],Labels:{[qa]:'disposable'}},Mounts:[]};
  const pg={Id:P,Name:'/'+pgName,State:{Running:true,Pid:200},Config:{Labels:{[qa]:'disposable'}},
    NetworkSettings:{Ports:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort:'5432'}]},Networks:{bridge:{IPAddress:'172.17.0.2'}}},Mounts:[{Type:'bind',Source:config.dataDir,Destination:'/var/lib/postgresql/data',RW:true}]};
  const containers=new Map([[A,old],[P,pg]]), operations=[];
  let phase='BACKFILLED', failRename=false, failProbe=false;
  const f={old,pg,containers,operations,setPhase:v=>phase=v, failNextFinalRename:()=>failRename=true,failProbe:()=>failProbe=true};
  const run=(program,args,input)=>{
    if(program==='python3') {
      if(args[0].endsWith('maintenance-phase-journal.py')) return JSON.stringify({phase,recovery:['PREPARED','FROZEN'].includes(phase)?'NO_DATABASE_WRITE_RECORDED':'FORWARD_ONLY'});
      operations.push(args[0].split(/[\\/]/).at(-1)); return '';
    }
    if(program==='curl') {
      const payload=JSON.parse(input), name=args.at(-1).split('name=')[1], id=name.endsWith('-private')?C:D;
      const {HostConfig,...Config}=payload;
      const target={Id:id,Name:'/'+name,Image:payload.Image,State:{Running:false,Restarting:false,Pid:0},HostConfig,Config,Mounts:[]};
      containers.set(id,target);operations.push('create:'+id[0]);return JSON.stringify({Id:id,Warnings:[]});
    }
    if(program==='node') { assert.equal(containers.get(C).State.Running,true);operations.push('private-host-isolation');return ''; }
    assert.equal(program,'docker'); assert.deepEqual(args.slice(0,2),['--host','unix:///var/run/docker.sock']); args=args.slice(2);
    if(args[0]==='container') return JSON.stringify([containers.get(args[2])]);
    if(args[0]==='image') return JSON.stringify([{Id:img,Config:{Labels:{'org.opencontainers.image.revision':rel}}}]);
    if(args[0]==='ps') { const name=args.at(-1).slice('name=^'.length,-1);return [...containers.values()].filter(x=>x.Name===name).map(x=>x.Id).join('\n'); }
    if(args[0]==='exec') { operations.push('probe:'+args[1][0]); if(failProbe) throw Error('test'); return ''; }
    if(args[0]==='rename') {
      if(args[1]===D && failRename){failRename=false;throw Error('interruption');}
      containers.get(args[1]).Name='/'+args[2];operations.push('rename:'+args[1][0]); return '';
    }
    if(args[0]==='start'||args[0]==='stop') {
      const target=containers.get(args.at(-1)); target.State.Running=args[0]==='start';target.State.Pid=target.State.Running?(target.Id===C?201:300):0;
      operations.push(args[0]+':'+target.Id[0]);return '';
    }
    throw Error('Unexpected test command');
  };
  f.transport = () => new CandidateTransport(config,{run,readlink:v=>v.includes('/200/')||v.includes('/201/')?'net:[20]':'net:[10]',sleep:()=>{}});
  return f;
}

test('candidate lifecycle never starts old; private is stopped before final',()=>{
  const f=fixture(), t=f.transport(); assert.deepEqual(t.create(),{privateId:C,finalId:D});
  assert.deepEqual(t.privateReady(),{privateId:C,ready:true}); t.stopPrivate();f.setPhase('NETWORK_RESTORED');
  assert.deepEqual(t.startFinal(),{finalId:D,previousId:A,ready:true}); f.setPhase('LIVE_READY');t.verifyFinal();
  assert.ok(f.operations.indexOf('stop:c')<f.operations.indexOf('start:d'));
  assert.ok(f.operations.indexOf('hba_freeze_controller.py')<f.operations.indexOf('start:c'));
  assert.ok(f.operations.indexOf('start:c')<f.operations.indexOf('private-host-isolation'));
  assert.equal(f.old.State.Running,false); assert(!f.operations.includes('start:a'));
});
test('forward recovery resumes after old rename but before final rename',()=>{
  const f=fixture(), t=f.transport();t.create();t.privateReady();t.stopPrivate(); f.setPhase('NETWORK_RESTORED');
  f.failNextFinalRename(); assert.throws(()=>t.startFinal(),/interruption/);
  assert.equal(f.old.Name,'/'+app+'-previous');assert.equal(f.old.State.Running,false);
  assert.equal(f.transport().startFinal().finalId,D);assert.equal(f.containers.get(D).Name,'/'+app);
  assert(!f.operations.includes('start:a'));
});
test('readiness failure holds upgraded containers without old restart',()=>{
  const f=fixture(),t=f.transport();t.create(); f.failProbe();assert.throws(()=>t.privateReady(),/READINESS_FAILED/);
  assert.deepEqual(t.hold(),{held:true,recovery:'FORWARD_ONLY',phase:'BACKFILLED'});
  assert.equal(f.containers.get(C).State.Running,false);assert(!f.operations.includes('start:a'));
});
test('candidate creation denies unfenced or misconfigured states',()=>{
  const f=fixture(),t=f.transport();f.setPhase('FROZEN');assert.throws(()=>t.create(),/JOURNAL_INVALID/);
  f.setPhase('BACKFILLED');f.old.HostConfig.RestartPolicy.Name='always';assert.throws(()=>t.create(),/BASE_INVALID/);
  assert.throws(()=>new CandidateTransport({...config,appName:'production-app'}),/CONFIG_INVALID/);
});
test('candidate rejects unexpected runtime change',()=>{
  const f=fixture(),t=f.transport();t.create();f.containers.get(C).Config.Env.push('UNAPPROVED=yes');
  assert.throws(()=>t.privateReady(),/PARITY_ENV/);assert(!f.operations.includes('start:c'));
});
test('OOM-killer default null and false are equivalent, true is rejected',()=>{
  const f=fixture(),t=f.transport();f.old.HostConfig.OomKillDisable=false;t.create();
  f.containers.get(C).HostConfig.OomKillDisable=null;
  assert.equal(t.privateReady().ready,true);t.stopPrivate();
  f.containers.get(C).HostConfig.OomKillDisable=true;
  assert.throws(()=>t.privateReady(),/PARITY_HOST_CONFIG_OOMKILLDISABLE/);
});
