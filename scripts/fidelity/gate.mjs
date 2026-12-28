import storage from '../storage/session.cjs';
storage.guard();
// 严格保存每类比较的独立结论。任何红项、缺证、中断、重复、跳过或对照失明均返回非零。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here=fileURLToPath(new URL('.',import.meta.url));
const root=path.resolve(here,'../..');
const dist=fs.realpathSync(process.env.DS_VERIFY_DIST);
const out=fs.realpathSync(process.env.DS_VERIFY_DIR);
assert.ok(!out.startsWith(root)&&!dist.startsWith(root));
const dir=fs.mkdtempSync(path.join(out,'fidelity-'));
const save=(key,v)=>fs.writeFileSync(path.join(dir,key+'.json'),JSON.stringify(v,null,2),{flag:'wx'});
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const stamp=()=>Object.fromEntries([...fs.readdirSync(here).map(f=>path.join(here,f)),
  path.join(dist,'main/index.cjs'),path.join(dist,'main/import-worker.cjs'),
  ...fs.readdirSync(path.join(dist,'renderer/assets')).filter(f=>f.endsWith('.js')).map(f=>path.join(dist,'renderer/assets',f)),
].map(file=>[file,sha(file)]));
const before=stamp();
const labels=['native-1','native-2','native-3','srgb-1','srgb-2','srgb-3'];
const specs={
  still:{size:'1920x1080',starts:18,names:['无损满幅','原生改尺寸及转场返回','直显自身返回首绘']},
  editor:{size:'1600x960',starts:12,names:['画布和本组试演','首绘对换图','重绘对换图']},
  composition:{size:'640x360',starts:12,names:['裁剪透明旋转分组和原描边']},
  motion:{size:'640x360',starts:24,kinds:['pause','play','reverse','hold']},
};
const names=spec=>labels.flatMap(l=>spec.kinds?spec.kinds.map(k=>'D08 转场实画 '+l+'-'+k):spec.names.map(n=>'D08 '+n+' '+l));
assert.equal(new Set(Object.values(specs).flatMap(names)).size,66);
save('run',{dir,dist,before,specs,labels,node:process.version,start:new Date().toISOString()});
console.log('本次工程实证',dir);

function inspect(kind,tap) {
  const spec=specs[kind], expected=names(spec);
  assert.match(tap,/^TAP version 13\n/);
  assert.match(tap,/\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms [\d.]+\n$/);
  assert.doesNotMatch(tap,/ # (?:SKIP|TODO)|Bail out!/i);
  const rows=[...tap.matchAll(/^(not ok|ok) (\d+) - (.+)$/gm)];
  assert.deepEqual(rows.map(r=>r[3]),expected);
  assert.ok(rows.every((r,i)=>Number(r[2])===i+1));
  const failed=rows.filter(r=>r[1]==='not ok').map(r=>r[3]);
  const count=rows.length;
  assert.ok(tap.includes('\n1..'+count+'\n# tests '+count+'\n# suites 0\n# pass '+(count-failed.length)+'\n# fail '+failed.length+'\n'));
  const events=tap.split('\n').filter(r=>r.startsWith('# {"event"')).map(r=>JSON.parse(r.slice(2)));
  const read=k=>events.filter(e=>e.event===k);
  const check=(k,n)=>assert.equal(read(k).length,n,k+' 分母');
  for(const event of ['隔离启动','采样条件','进程退出','窗口隔离','退出前窗口'])check(event,spec.starts);
  check('界面异常',0);
  const pids=read('隔离启动').map(e=>e.pid);
  assert.equal(new Set(pids).size,spec.starts);
  for(const event of ['采样条件','进程退出','窗口隔离','退出前窗口'])assert.deepEqual(read(event).map(e=>e.pid),pids);
  for(const {env,dir:folder,pid} of read('采样条件')){
    assert.equal(env.color,path.basename(folder).startsWith('srgb')?'srgb':'');
    assert.ok(env.muted && !env.visible);
    const windows=fs.readFileSync(path.join(folder,'windows-'+pid+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(windows.every(e=>e.event==='closed'||(!e.focused&&!e.visible&&e.muted)));
    const ids=event=>windows.filter(e=>e.event===event).map(e=>e.id).sort();
    assert.ok(ids('creating').length>0);
    assert.deepEqual(ids('creating'),ids('closed'));
    if(kind==='motion')assert.ok(ids('playing').length>0);
  }
  if(kind==='still'){
    for(const event of ['满幅实机对照','实际改窗'])assert.deepEqual(read(event).map(e=>e.label),labels);
    assert.ok(read('满幅实机对照').every(e=>e.control.different>0 && e.pattern!==e.reference));
    check('满幅像素',72);
  }
  if(kind==='editor'){
    assert.deepEqual(read('画布成对核验').map(e=>e.label),labels);
    check('编辑器采样',24);
  }
  if(kind==='composition'){check('复合图元',12);check('满幅像素',12);}
  if(kind==='motion'){
    check('转场采集',24);
    check('转场阻断',24);
    for(const r of read('转场阻断')){
      assert.ok(r.shown>0);
      assert.deepEqual(r.negative,['缺帧','近邻','黑屏','同码失真','重复解码实例','重复播放','图元跳回','提前释放']);
    }
  }
  return {count,failed,starts:pids.length};
}

const summary={};
for(const [kind,spec] of Object.entries(specs)){
  const file=path.join(dir,kind+'.tap'),fd=fs.openSync(file,'wx');
  const args=['--test','--test-concurrency=1','--test-reporter=tap','scripts/fidelity/'+kind+'.test.mjs'];
  const result=spawnSync(process.execPath,args,{cwd:root,stdio:['ignore',fd,fd],env:{
    ...process.env, DS_VERIFY_DIR:dir,TMPDIR:dir,DS_CAPTURE_GRID:spec.size,
    NODE_OPTIONS:'--require="'+path.join(here,'hidden.cjs')+'"',
  }});
  fs.closeSync(fd);
  const tap=fs.readFileSync(file,'utf8');
  const entry=summary[kind]={args,code:result.status,signal:result.signal,sha:sha(file)};
  try{
    Object.assign(entry,inspect(kind,tap));
    assert.equal(entry.code,entry.failed.length?1:0);
    const negatives=['',tap.replace(/^.*ok 1 - .*$/m,''),tap.replace('# skipped 0','# skipped 1'),
      tap.replace('窗口隔离','缺窗口证据'),tap.slice(0,-35),tap.replace(/^.*ok 2 - .*$/m,'ok 2 - 冒名')];
    for(const variant of negatives)assert.throws(()=>inspect(kind,variant));
    entry.blocked=negatives.length;
  }catch(e){
    entry.error=String(e).slice(0,1000);
  }
  save(kind,entry);
  console.log(kind,entry.code,entry.count,entry.failed?.length,entry.error||'');
  if(entry.error||entry.failed?.length||entry.code!==0)process.exitCode=1;
}
assert.deepEqual(stamp(),before);
save('result',summary);
