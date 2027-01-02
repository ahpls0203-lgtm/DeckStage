// 只负责本次采集的登记。临时件的最终处置权留在外层监护进程。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const root = process.platform==='darwin' ? process.env.DS_STORAGE_RUN : undefined;
const daily = process.env.DS_STORAGE_DAILY === '1';
const native = path.resolve(__dirname, '../fidelity/clone.py');
const stamp = s => [s.dev,s.ino,s.mode,s.nlink,s.uid,s.gid,s.size,s.mtimeNs,s.ctimeNs].map(String);
const stat = p => fs.lstatSync(p, { bigint:true });
function folder(p) {
  assert.equal(fs.realpathSync(p),p);
  assert.ok(p === root || p.startsWith(root + path.sep));
  const s=stat(p);
  assert.ok(s.isDirectory() && s.dev===stat(root).dev && Number(s.uid)===process.getuid());
  return stamp(s).slice(0,2);
}
function guard() {
  if (process.platform !== 'darwin') return;
  if (!root) {
    const result = spawnSync('python3',['-I','-B',path.join(__dirname,'run.py'),...process.argv.slice(1)],
      { stdio:'inherit' });
    if (result.error) throw result.error;
    process.exit(result.status ?? 2);
  }
  assert.match(path.basename(root),/^ds-storage-[a-zA-Z0-9_-]+\.noindex$/);
  const state=JSON.parse(fs.readFileSync(path.join(root,'owner.json'),'utf8'));
  assert.deepEqual(folder(root),state.id);
  assert.equal(state.token,process.env.DS_STORAGE_TOKEN);
  assert.ok(Number.isInteger(state.supervisor) && state.supervisor>1);
  process.kill(state.supervisor,0);
  folder(process.env.DS_VERIFY_DIR);
  assert.ok(!fs.existsSync(path.join(root,'result.json')));
  return state.entry;
}
function record(name, value) {
  const fd=fs.openSync(path.join(root,name),fs.constants.O_APPEND | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
  try {
    const data=Buffer.from(JSON.stringify(value)+'\n');
    assert.equal(fs.fstatSync(fd).nlink,1);
    assert.equal(fs.writeSync(fd,data),data.length);
  } finally { fs.closeSync(fd); }
}
function clone(source,dest) {
  if (process.platform!=='darwin') {
    console.error('非 APFS 入口沿用原平台复制行为，不计原生克隆。');
    fs.copyFileSync(source,dest,fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
    return;
  }
  return JSON.parse(execFileSync('python3',['-I','-B',native,source,dest]));
}

const profiles = new Map();
const graphics=['GPUCache','DawnGraphiteCache','DawnWebGPUCache'];
const media='asset-cache/media';
const fixed=graphics.flatMap(d=>['index','data_0','data_1','data_2','data_3'].map(n=>d+'/'+n))
  .concat(['js','wasm'].flatMap(d=>['index','index-dir/the-real-index'].map(n=>'Code Cache/'+d+'/'+n)));
function begin(profile,route=path.basename(process.argv[1]||'')) {
  if (process.platform!=='darwin') return;
  if (daily) { folder(profile); return; }
  assert.ok(root);
  const id=folder(profile);
  let owner=profiles.get(profile);
  if (!owner) {
    // 只接管首次启动时不存在的图形和代码缓存，以及明确为空的解压目录。
    const clean=[...graphics,'Code Cache'].filter(n=>!fs.existsSync(path.join(profile,n)));
    const dir=path.join(profile,media);
    const empty=!fs.existsSync(dir) || (folder(dir) && fs.readdirSync(dir).length===0);
    owner={profile,id,clean,empty,session:randomUUID()};
    profiles.set(profile,owner);
  }
  assert.deepEqual(owner.id,id);
  if (owner.active) {
    // 保存专项同一资料区内并发编辑与离线放映合法，整组保全，不回收。
    record('sessions.jsonl',{event:'keep',profile});
    return;
  }
  owner.active=true;
  const dir=path.join(profile,media);
  const opening=[];
  if (['quality.test.mjs','update.test.mjs'].includes(route) && owner.empty && fs.existsSync(dir)) {
    folder(dir);
    for (const name of fs.readdirSync(dir)) {
      if (/^[a-f0-9]{64}-\d+\.mp4$/i.test(name)) opening.push({name:media+'/'+name,id:stamp(stat(path.join(dir,name)))});
    }
  }
  // 上一次退出号仅供段末封存，下一次必须重新以真实进程登记。
  delete owner.pid;
  const ticket={...owner,launch:randomUUID(),route,opening};
  record('sessions.jsonl',{event:'open',...ticket});
  return ticket;
}
function started(ticket,proc) {
  if (!ticket) return;
  assert.ok(Number.isInteger(proc.pid) && proc.pid>1);
  ticket.pid=proc.pid;
  profiles.get(ticket.profile).pid=proc.pid;
  record('sessions.jsonl',{event:'start',launch:ticket.launch,pid:ticket.pid});
}
function interrupt(ticket,proc) {
  if (ticket) {
    assert.equal(ticket.pid,proc.pid);
    assert.equal(proc.exitCode,null);
    assert.equal(proc.signalCode,null);
    record('sessions.jsonl',{event:'inject',launch:ticket.launch,pid:proc.pid});
  }
  return proc.kill('SIGKILL');
}
function ended(ticket,code,signal,planned=false) {
  if (!ticket) return;
  const {profile,id,clean,empty,launch,pid}=ticket;
  assert.deepEqual(folder(profile),id);
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  const names=fixed.filter(n=>clean.includes(n.split('/')[0]));
  const dir=path.join(profile,media);
  if (empty && fs.existsSync(dir)) {
    folder(dir);
    for (const n of fs.readdirSync(dir)) {
      if (/^[a-f0-9]{64}-\d+\.[a-z0-9]+(?:\.\d+\.\d+\.tmp)?$/i.test(n)) names.push(media+'/'+n);
    }
  }
  const items=[];
  for (const name of names) {
    const file=path.join(profile,name);
    if (!fs.existsSync(file)) continue;
    const parent=folder(path.dirname(file)), s=stat(file);
    assert.ok(s.isFile() && s.nlink===1n && Number(s.uid)===process.getuid());
    items.push({name,parent,id:stamp(s)});
  }
  profiles.get(profile).active=false;
  record('sessions.jsonl',{event:'exit',launch,pid,code,signal,planned,items});
}
// 进程结束只交清单。清单回执不授予处置权，正常件也由主进程验收后统一复核。
async function inventory(profile,pid,files) {
  const cache=path.join(profile,media);
  const manifest=path.join(path.dirname(profile),'临时缓存回收.json');
  const bytes=Buffer.from(JSON.stringify({pid,cache,files},null,2));
  fs.writeFileSync(manifest,bytes,{flag:'wx'});
  const summary={pid,count:files.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  if (root && !daily) await request('inventory',profile,summary);
  return summary;
}
async function request(event,profile,{pid,count,sha256}) {
  assert.ok(root);
  const token=randomUUID();
  record('sessions.jsonl',{event,token,profile,pid,sha256});
  return receipt(event,token,pid,count);
}
async function receipt(event,token,pid,count) {
  const file=path.join(root,token+'.ack');
  const until=Date.now()+120000;
  while (!fs.existsSync(file)) {
    if (Date.now()>until) throw Error('逐进程登记或改窗封存无回执');
    await delay(50);
  }
  const receipt=JSON.parse(fs.readFileSync(file));
  assert.deepEqual(receipt,{event,pid,token,count});
  return receipt;
}

// 同批原始字节相同才复用。池化采集另给每次观察分配一份可独立写入的原生克隆。
const index=new Map(), registered=new Map(), pending=new Set(), copies=[];
let numbered=0;
function loadIndex() {
  if (index.size) return;
  for (const line of fs.readFileSync(path.join(root,'samples.jsonl'),'utf8').split('\n')) {
    if (!line) continue;
    const previous=JSON.parse(line);
    registered.set(previous.file,previous.key);
    if (!previous.from) index.set(previous.key,previous.file);
  }
}
function sample(file,bytes,{pool=false,later=false}={}) {
  if (!root) {
    if (!pool || !fs.existsSync(file)) fs.writeFileSync(file,bytes,{flag:'wx'});
    return file;
  }
  folder(path.dirname(file));
  const hash=createHash('sha256').update(bytes).digest('hex');
  const key=path.extname(file)+'/'+bytes.length+'/'+hash;
  loadIndex();
  const from=index.get(key);
  if (pool && (pending.has(file) || fs.existsSync(file))) {
    assert.equal(registered.get(file),key,'未登记同名池文件或内容不符');
    if (!pending.has(file)) {
      const s=stat(file);
      assert.ok(s.isFile() && s.nlink===1n && fs.readFileSync(file).equals(bytes));
    }
    assert.ok(from);
    file += '.observation-'+process.pid+'-'+(++numbered);
  }
  if (from) {
    assert.ok(!fs.existsSync(file));
    assert.ok(!pending.has(file));
    pending.add(file);
    copies.push([from,file,hash]);
  } else {
    fs.writeFileSync(file,bytes,{flag:'wx'});
    index.set(key,file);
  }
  registered.set(file,key);
  // 延迟克隆前先写下时点及完整来源，中断时可识别待落件，永远不以缺件放行。
  record('samples.jsonl',{key,file,from,hash,bytes:bytes.length,at:Date.now(),mono:String(process.hrtime.bigint())});
  if (!later) flush();
  return file;
}
function flush() {
  if (!copies.length) return;
  // 连续帧可生成很大的克隆清单。用独立只读文件描述符传入，主进程不通过同步管道推送整批数据。
  folder(root);
  const batch=path.join(root,'samples-'+randomUUID()+'.tmp');
  fs.writeFileSync(batch,JSON.stringify(copies),{flag:'wx',mode:0o600});
  const fd=fs.openSync(batch,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    fs.unlinkSync(batch);
    execFileSync('python3',['-I','-B',native,'--samples'],{
      stdio:[fd,'pipe','pipe'],timeout:60000,killSignal:'SIGKILL',
    });
  } finally { fs.closeSync(fd); }
  copies.length=0;
  pending.clear();
}
function raw(file,bytes) {
  const zlib=require('node:zlib');
  let data;
  if (fs.existsSync(file)) {
    if (root) {
      folder(path.dirname(file));
      loadIndex();
      assert.ok(registered.has(file),'拒绝读取未登记的同名采样');
    }
    const s=stat(file);
    assert.ok(s.isFile() && s.nlink===1n);
    data=fs.readFileSync(file);
    assert.ok(zlib.inflateRawSync(data,{maxOutputLength:bytes.length}).equals(bytes));
  } else data=zlib.deflateRawSync(bytes,{level:1});
  return sample(file,data,{pool:true,later:true});
}
async function seal(dir) {
  if (process.platform!=='darwin') return;
  const profile=path.join(dir,'profile');
  if (daily) {
    // 改窗的每个冷进程都有全新空目录。时序断言及退出回执完整后，只回收已验的解压流。
    assert.equal(guard(),'resize-fidelity/run.py');
    folder(dir);
    folder(profile);
    const cache=path.join(profile,media);
    folder(cache);
    const receipt=path.join(dir,'cache.json');
    const source=stat(receipt);
    assert.ok(source.isFile() && source.nlink===1n);
    const report=JSON.parse(fs.readFileSync(receipt));
    assert.equal(report.cache,cache);
    assert.ok(Number.isInteger(report.pid) && report.pid>1);
    assert.throws(()=>process.kill(report.pid,0),{code:'ESRCH'});
    const checked=[];
    for (const {file,ino,size,hash} of report.files) {
      const name=path.basename(file);
      assert.equal(file,path.join(cache,name));
      if (name.endsWith('.tmp')) continue;
      assert.match(name,/^[a-f0-9]{64}-\d+\.[a-z0-9]+$/i);
      assert.equal(name.split('.')[0],hash+'-'+size);
      const s=stat(file);
      assert.ok(s.isFile() && s.nlink===1n && Number(s.ino)===ino && Number(s.size)===size);
      const digest=createHash('sha256');
      for await (const block of fs.createReadStream(file)) digest.update(block);
      assert.equal(digest.digest('hex'),hash);
      checked.push([file,stamp(s)]);
    }
    for (const [file,id] of checked) {
      folder(cache);
      assert.deepEqual(stamp(stat(file)),id);
      fs.unlinkSync(file);
    }
    return;
  }
  const state=profiles.get(profile);
  assert.ok(state && !state.active);
  return request('seal',profile,{pid:state.pid,count:0});
}
function newArea(base) {
  folder(base);
  const dir=path.join(base,'input');
  fs.mkdirSync(dir);
  record('sessions.jsonl',{event:'temporary',dir,id:folder(dir)});
  return dir;
}
function input(file,source,waitForDeck=false) {
  const s=stat(file);
  assert.ok(s.isFile() && s.nlink===1n);
  const row={event:'input',file,source,id:stamp(s),parent:folder(path.dirname(file))};
  if (waitForDeck) {
    const token=randomUUID(),pid=process.pid;
    record('sessions.jsonl',{...row,token,pid,origin:stamp(stat(source.file))});
    return receipt('input',token,pid,1);
  }
  record('sessions.jsonl',row);
}
module.exports={guard,clone,begin,started,interrupt,ended,inventory,sample,raw,flush,newArea,input,seal};
