#!/usr/bin/env node
'use strict';

// Isolated production integration DRAFT. Called by the release script only
// after immutable archive validation and unstarted exact runtime parity.
const fs=require('node:fs');
const cp=require('node:child_process');
const path=require('node:path');
const crypto=require('node:crypto');
const {assertConnection,assertTarget}=require('./source-namespace-target');
const ROOT='/root/aureum-crm-maintenance';
const MANIFEST_ROOT='/root/aureum-source-tag-backups';
const APP='aureum-sales-crm',PG='aureum-postgres',DB='aureum_crm',ROLE='aureum_admin',DATA='/opt/aureum-db/pgdata';
const H40=/^[a-f0-9]{40}$/,H64=/^[a-f0-9]{64}$/,IMAGE=/^sha256:[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const cli={PATH:'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/root',LANG:'C.UTF-8',DOCKER_HOST:'unix:///var/run/docker.sock'};
function need(ok,code){if(!ok)throw new Error(code);}
function dir(p,mode700=true,create=false){if(create){try{fs.mkdirSync(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}}
  const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&(s.mode&0o022)===0&&(!mode700||(s.mode&0o777)===0o700),'STAGE_DIRECTORY_UNSAFE');}
function secureRead(p){const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);need(s.isFile()&&s.uid===0&&s.nlink===1&&(s.mode&0o777)===0o600&&s.size<=8*1024*1024,'STAGE_FILE_UNSAFE');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}}
function write(p,bytes){const fd=fs.openSync(p,fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function syncDir(p){const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function docker(args){const r=cp.spawnSync('docker',args,{env:cli,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:20000,maxBuffer:8*1024*1024});need(!r.error&&r.status===0,'STAGE_DOCKER_FAILED');return r.stdout;}
function inspect(type,name){const a=JSON.parse(docker([type,'inspect',name]));need(Array.isArray(a)&&a.length===1,'STAGE_INSPECT_INVALID');return a[0];}
function exactEnv(e,k){const matches=e.filter(v=>v.startsWith(k+'='));need(matches.length===1,'STAGE_RUNTIME_ENV_INVALID');return matches[0].slice(k.length+1);}
function named(name){const ids=docker(['ps','-aq','--no-trunc','--filter','name=^/'+name.replaceAll('.','\\.')+'$']).trim().split('\n').filter(Boolean);need(ids.length<=1&&ids.every(id=>H64.test(id)),'STAGE_ROLLBACK_IDENTITY_INVALID');return ids[0]||null;}
function archiveStoppedPrevious(app,pg,sessionDir){
  const oldName=APP+'.previous',id=named(oldName);if(!id)return;
  const prev=inspect('container',id),image=inspect('image',prev.Image),revision=image.Config?.Labels?.['org.opencontainers.image.revision'];
  need(id!==app.Id&&id!==pg.Id&&prev.Id===id&&prev.Name==='/'+oldName&&prev.State?.Running===false&&prev.State?.Restarting===false&&prev.State?.Paused===false&&prev.State?.Pid===0&&prev.HostConfig?.NetworkMode==='host'&&IMAGE.test(prev.Image)&&image.Id===prev.Image&&H40.test(revision||''),'STAGE_ROLLBACK_CONTAINER_UNSAFE');
  need(Array.isArray(prev.Config?.Cmd)&&prev.Config.Cmd[0]==='node'&&prev.Config.Cmd[1]==='backend/crm-api-server.js'&&prev.Config.Cmd.slice(2).every(x=>x===''),'STAGE_ROLLBACK_COMMAND_INVALID');
  const binds=x=>JSON.stringify((x.Mounts||[]).map(m=>[m.Type,m.Source,m.Destination,m.RW].join('|')).sort());need(binds(prev)===binds(app),'STAGE_ROLLBACK_MOUNTS_INVALID');
  const archive=oldName+'.archive-'+id.slice(0,12);need(!named(archive),'STAGE_ROLLBACK_ARCHIVE_EXISTS');
  const evidence={containerId:id,imageId:prev.Image,revision,from:oldName,to:archive,phase:'ARCHIVE_INTENT'};
  write(sessionDir+'/previous-archive-intent.json',JSON.stringify(evidence)+'\n');syncDir(sessionDir);
  // Rename only this exact, stopped container. No image/container deletion.
  docker(['rename',id,archive]);
  const after=inspect('container',id);need(named(archive)===id&&!named(oldName)&&after.Id===id&&after.Image===prev.Image&&after.State?.Running===false,'STAGE_ROLLBACK_ARCHIVE_VERIFY_FAILED');
  write(sessionDir+'/previous-archive-evidence.json',JSON.stringify({...evidence,phase:'ARCHIVED'})+'\n');syncDir(sessionDir);
}
function main(){
  need(process.platform==='linux'&&process.getuid?.()===0&&process.argv.length===4&&process.env.AUREUM_MAINTENANCE_LOCK_FD==='9','STAGE_ROOT_LOCK_REQUIRED');
  const lock=fs.fstatSync(9),actual=fs.lstatSync(ROOT+'/host-deploy.lock');need(lock.isFile()&&lock.uid===0&&(lock.mode&0o777)===0o600&&lock.nlink===1&&lock.dev===actual.dev&&lock.ino===actual.ino,'STAGE_LOCK_INVALID');
  const [releaseSha,imageId]=process.argv.slice(2);const e=process.env;
  const runId=e.AUREUM_DEPLOYMENT_RUN_ID,planDigest=e.AUREUM_SOURCE_BACKFILL_PLAN_SHA256,manifestSha=e.AUREUM_SOURCE_BACKFILL_MANIFEST_SHA256,workspace=e.AUREUM_SOURCE_BACKFILL_WORKSPACE_ID,original=e.AUREUM_SOURCE_BACKFILL_MANIFEST_PATH;
  need(H40.test(releaseSha)&&IMAGE.test(imageId)&&releaseSha===e.AUREUM_SOURCE_BACKFILL_RELEASE_SHA&&/^[1-9][0-9]{0,19}$/.test(runId||'')&&H64.test(planDigest||'')&&H64.test(manifestSha||'')&&UUID.test(workspace||'')&&/^\/root\/aureum-source-tag-backups\/[a-zA-Z0-9._-]+\.json$/.test(original||'')&&e.AUREUM_SOURCE_BACKFILL_MODE==='apply','STAGE_RELEASE_APPROVAL_INVALID');
  for(const p of ['/','/root'])dir(p,false);for(const p of [ROOT,ROOT+'/journal',ROOT+'/state',MANIFEST_ROOT])dir(p);dir(ROOT+'/backups',true,true);
  const manifest=secureRead(original);need(crypto.createHash('sha256').update(manifest).digest('hex')===manifestSha,'STAGE_MANIFEST_DIGEST_MISMATCH');JSON.parse(manifest);
  const app=inspect('container',APP),pg=inspect('container',PG),img=inspect('image',imageId),oldImg=inspect('image',app.Image);
  const oldImageId=app.Image,oldReleaseSha=oldImg.Config?.Labels?.['org.opencontainers.image.revision'];
  need(IMAGE.test(oldImageId)&&H40.test(oldReleaseSha||'')&&img.Id===imageId&&img.Config?.Labels?.['org.opencontainers.image.revision']===releaseSha&&oldImg.Id===oldImageId,'STAGE_IMAGE_REVISION_INVALID');
  need(app.Name==='/'+APP&&pg.Name==='/'+PG&&app.State?.Running===true&&app.HostConfig?.RestartPolicy?.Name==='unless-stopped'&&app.HostConfig?.RestartPolicy?.MaximumRetryCount===0&&pg.HostConfig?.NetworkMode==='aureum-db','STAGE_RUNTIME_IDENTITY_INVALID');
  const target=assertTarget(pg,app,{pgId:pg.Id,appId:app.Id,database:DB,user:ROLE,dataDir:DATA,appState:'running'},{pg:fs.readlinkSync(`/proc/${pg.State.Pid}/ns/net`),host:fs.readlinkSync('/proc/1/ns/net')});need(target===`container:${pg.Id}`,'STAGE_TARGET_INVALID');
  need(exactEnv(app.Config.Env,'PORT')==='4173','STAGE_RUNTIME_PORT_INVALID');
  const db=app.Config.Env.filter(v=>v.startsWith('DATABASE_URL=')||v.startsWith('DATABASE_URL_UNPOOLED='));assertConnection(db,{database:DB,user:ROLE});need(db.every(v=>!/[\r\n\0]/.test(v)),'STAGE_DB_ENV_INVALID');
  const mounts=(app.Mounts||[]).map(m=>[m.Type,m.Source,m.Destination,m.RW].join('|')).sort();need(JSON.stringify(mounts)===JSON.stringify(['bind|/opt/aureum-sales-crm/android-releases|/var/lib/aureum/releases/android|true','bind|/opt/aureum-sales-crm/data|/data|true'].sort()),'STAGE_RUNTIME_MOUNTS_INVALID');
  const session=`release-${runId}-${releaseSha.slice(0,12)}`,sessionDir=ROOT+'/'+session;
  fs.mkdirSync(sessionDir,{mode:0o700});dir(sessionDir);fs.mkdirSync(sessionDir+'/plan',{mode:0o700});dir(sessionDir+'/plan');
  const c={ack:'PRODUCTION_SOURCE_TAG_MAINTENANCE',session,releaseSha,runId,imageId,oldImageId,oldReleaseSha,pgName:PG,appName:APP,pgId:pg.Id,appId:app.Id,database:DB,role:ROLE,dataDir:DATA,stateDir:ROOT+'/state',journalDir:ROOT+'/journal',backupDir:ROOT+'/backups',sessionDir,envFile:sessionDir+'/db.env',manifest:sessionDir+'/manifest.json',manifestSha,workspace,planDigest,planDir:sessionDir+'/plan',expectedTotal:61879,privatePort:19173};
  write(c.envFile,db.join('\n')+'\n');write(c.manifest,manifest);archiveStoppedPrevious(app,pg,sessionDir);const file=sessionDir+'/coordinator.json';write(file,JSON.stringify(c)+'\n');syncDir(sessionDir+'/plan');syncDir(sessionDir);syncDir(ROOT);
  process.stdout.write(file+'\n');
}
try{main();}catch(e){process.stderr.write((/^[A-Z_]+$/.test(e.message)?e.message:'STAGE_FAILED')+'\n');process.exitCode=1;}
