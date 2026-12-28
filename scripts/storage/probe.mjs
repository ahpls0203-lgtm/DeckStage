// 不加载产品、构建物或客户工程。缺少正式双基准时不会自动使用开发样本。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import storage from './session.cjs';

storage.guard();
const root=process.env.DS_STORAGE_RUN, mode=process.argv[2];
const dev=process.argv[3]==='--self';
assert.ok(root && process.platform==='darwin' && process.argv.length===(dev?4:3));
assert.ok(['normal','planned','failure','interrupt','signal','freeze','busy','swap','link','redirect',
  'unknown','pressure','orphan','pool','pending','partial','seal','unsealed','reopen','reopen-unset','reopen-deny',
  'reopen-failure','reopen-swap','reopen-freeze','cohort','planned-early','planned-legacy','planned-failure',
  'planned-freeze','planned-interrupt','planned-missing','planned-wrong'].includes(mode));
assert.ok(dev || mode==='normal','反例只接受 --self 开发小样');
const base=process.env.DS_VERIFY_INPUTS;
assert.equal(fs.realpathSync(path.dirname(base)),path.dirname(base));
const source=path.join(base,'six.pptx'), video=path.join(base,'video.mp4');
const py=(...args)=>execFileSync('python3',['-I','-B',...args],{encoding:'utf8'});
if (dev) {
  assert.equal(base,path.join(root,'simulation'));
  fs.mkdirSync(base);
  py('-c',String.raw`from pathlib import Path
from zipfile import ZipFile,ZIP_DEFLATED
import sys,zlib,struct
p=Path(sys.argv[1])
data=bytes(range(256))*4096
(p/'video.mp4').write_bytes(data)
def pack(name,data):
    return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data))
png=b'\x89PNG\r\n\x1a\n'+pack(b'IHDR',struct.pack('>IIBBBBB',128,128,8,2,0,0,0))
png+=pack(b'IDAT',zlib.compress((b'\0'+bytes(range(128))*3)*128))+pack(b'IEND',b'')
with ZipFile(p/'six.pptx','x',compression=ZIP_DEFLATED) as z:
    z.writestr('ppt/media/image3.png',png)
    z.writestr('ppt/media/video1.mp4',data)
`,base);
  for (const f of [source,video]) fs.chmodSync(f,0o400);
  fs.chmodSync(base,0o500);
  if (mode.startsWith('reopen') && mode!=='reopen-unset') {
    const separate=path.join(root,'protected');
    fs.mkdirSync(separate);
    storage.clone(video,path.join(separate,'video.mp4'));
    fs.writeFileSync(path.join(separate,'other.mp4'),'只读旁件',{flag:'wx',mode:0o400});
    if (mode!=='reopen-deny') fs.chmodSync(separate,0o500);
  }
}
async function sha(file,flip=false) {
  const h=createHash('sha256');
  for await(const b of fs.createReadStream(file,{flags:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW})) {
    if (flip) { b[0]^=1; flip=false; }
    h.update(b);
  }
  return h.digest('hex');
}
function save(name,data) {
  fs.writeFileSync(path.join(root,name+'.json'),JSON.stringify(data),{flag:'wx'});
}
const before=[source,video].map(f=>[fs.lstatSync(f).dev,fs.lstatSync(f).ino,fs.lstatSync(f).size]);
const locked=()=>[base,source,video].map((p,i)=>{
  assert.equal(fs.realpathSync(p),p);
  const s=fs.lstatSync(p,{bigint:true});
  assert.ok(i ? s.isFile() && s.nlink===1n && (s.mode&0o7777n)===0o400n : s.isDirectory() && !(s.mode&0o222n));
  return [s.dev,s.ino,s.size,s.mode,s.uid,s.gid,s.mtimeNs,s.ctimeNs].map(String);
});
const initial=locked();
const hashes=await Promise.all([sha(source),sha(video)]);
if (!dev) {
  assert.deepEqual(hashes,['96995a4d35ddc0fc719e8e19b71458542e2561735b32b724dac1834d040a3cd6',
    'da4d24316b8629374f5d0f7cb7dca35515351e64adfe4879cb0942c047d96a9a']);
  assert.deepEqual(before.map(r=>r[2]),[617547542,610444807]);
}
save('before',{dev,mode,before,hashes,initial});
const dir=storage.newArea(root);
const local=path.join(dir,'six.pptx');
const copy=storage.clone(source,local);
assert.equal(copy.sha,hashes[0]);
assert.equal(copy.original,before[0][1]);
assert.equal(copy.copy,fs.lstatSync(local).ino);
assert.deepEqual(locked(),initial);
// 等监护完成双端登记后才打开提取，避免与无占用核验重叠。
await storage.input(local,{file:source,sha:hashes[0]},true);
const script=fileURLToPath(new URL('../p0/source.py',import.meta.url));
const catalog=JSON.parse(py(script,local,'--material'));
const entries=Object.entries(catalog);
assert.equal(entries.length,dev?2:8);
const matches=entries.filter(([,v])=>v[1]===hashes[1]);
assert.equal(matches.length,1);
const media=path.join(dir,path.basename(matches[0][0]));
assert.equal(await sha(media),hashes[1]);
storage.input(media,{file:video,sha:hashes[1]});
const picture=path.join(dir,'image3.png');
assert.equal(await sha(picture),catalog['ppt/media/image3.png'][1]);
storage.input(picture,{file:source,sha:hashes[0],part:'ppt/media/image3.png'});
const img=fs.readFileSync(picture);
const target=path.join(root,'image.png');
storage.sample(target,img);
storage.sample(path.join(root,'image-again.png'),img);
const rgb=Buffer.alloc(32768,37);
const pool=path.join(root,createHash('sha256').update(rgb).digest('hex')+'.raw');
if (mode==='pool') fs.writeFileSync(pool,(await import('node:zlib')).deflateRawSync(rgb),{flag:'wx'});
const times=[storage.raw(pool,rgb),storage.raw(pool,rgb)];
if (mode==='pending') process.kill(process.pid,'SIGKILL');
// 复现隐藏窗口子进程的隔离 HOME，克隆校验仍应以系统账户和本轮凭据为准。
const home=process.env.HOME;
try { process.env.HOME=dir; storage.flush(); }
finally { process.env.HOME=home; }
assert.ok(times[0]!==times[1] && fs.readFileSync(times[0]).equals(fs.readFileSync(times[1])));

// 先封改写预期，再只在新建探针上修改。供体与克隆的内容、原流和独立实体均需复读。
const writable=path.join(root,'write-probe');
const probe=storage.clone(video,writable);
const expected=await sha(media,true);
save('intent',{copy,probe,expected,times,catalog});
const checkProbe=fd=>{
  const s=fs.fstatSync(fd);
  assert.equal(fs.realpathSync(writable),writable);
  assert.ok(s.isFile() && s.nlink===1 && s.uid===process.getuid() && s.ino===probe.copy &&
    s.dev===before[1][0] && s.ino!==before[1][1] && fs.lstatSync(writable).ino===s.ino);
};
const owned=fs.openSync(writable,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
try {
  checkProbe(owned);
  fs.fchmodSync(owned,0o600);
  checkProbe(owned);
} finally { fs.closeSync(owned); }
const fd=fs.openSync(writable,fs.constants.O_RDWR|fs.constants.O_NOFOLLOW);
try {
  checkProbe(fd);
  const bit=Buffer.alloc(1);
  assert.equal(fs.readSync(fd,bit,0,1,0),1);
  bit[0]^=1;
  assert.equal(fs.writeSync(fd,bit,0,1,0),1);
  fs.fsyncSync(fd);
} finally { fs.closeSync(fd); }
assert.equal(await sha(writable),expected);
assert.notEqual(expected,hashes[1]);
assert.equal(await sha(media),hashes[1]);

// 实际消费 V8 编译缓存再回读，不用空目录或虚构进程退出记录。
const worker=String.raw`
const fs=require('node:fs'),vm=require('node:vm');
const src='Array.from({length:8192},(_,i)=>i).reduce((a,b)=>a+b,0)';
const file='Code Cache/js/index';
fs.mkdirSync('Code Cache/js',{recursive:true});
if(!fs.existsSync(file))fs.writeFileSync(file,new vm.Script(src).createCachedData(),{flag:'wx'});
const second=new vm.Script(src,{cachedData:fs.readFileSync(file)});
if(second.cachedDataRejected || second.runInNewContext()!==33550336)throw Error('代码缓存复用失败');
const stream=fs.createReadStream(process.argv[1]);
const h=require('node:crypto').createHash('sha256');
stream.on('data',c=>h.update(c));
stream.on('end',()=>{ process.send(h.digest('hex')); process.once('message',()=>process.disconnect()); });
`;
const reopening=mode.startsWith('reopen');
const cohort=mode==='cohort';
const register=cohort || mode.startsWith('planned') || ['normal','partial','busy','unsealed'].includes(mode);
const visits=cohort ? Array.from({length:21},(_,i)=>[i,0]) : reopening ? [[0,0],[0,1],[1,0],[1,1],[1,2],[1,3]] : [[0,0],[1,0]];
for (const [i,[group,cold]] of visits.entries()) {
  const profile=path.join(root,'case-'+group,'profile');
  const cache=path.join(profile,'asset-cache/media');
  fs.mkdirSync(cache,{recursive:true});
  const sentinel=path.join(profile,'unregistered');
  if (!cold) fs.writeFileSync(sentinel,'保留',{flag:'wx'});
  const ticket=storage.begin(profile,reopening ? (group?'update':'quality')+'.test.mjs' : undefined);
  const file=reopening && !i ? media : path.join(cache,hashes[1]+'-'+before[1][2]+'.mp4');
  let reused;
  if (reopening && (!i || (group===1 && cold))) {
    reused={previous:true,copy:fs.statSync(file).ino,sha:await sha(file)};
  } else if (mode==='seal' || reopening || cohort) {
    py('-c',"import shutil,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z,z.open(sys.argv[2]) as f,open(sys.argv[3],'xb') as out:shutil.copyfileobj(f,out)",local,matches[0][0],file);
    reused={extracted:true,copy:fs.statSync(file).ino,sha:await sha(file)};
  } else {
    reused=storage.clone(i ? video : media,file);
    assert.notEqual(reused.copy,reused.original);
  }
  assert.equal(reused.sha,hashes[1]);
  const child=spawn(process.execPath,['-e',worker,file],{cwd:profile,stdio:['ignore','inherit','inherit','ipc']});
  storage.started(ticket,child);
  const end=once(child,'exit');
  const [received]=await Promise.race([once(child,'message'),end.then(()=>{throw Error('提前退出');})]);
  assert.equal(received,hashes[1]);
  save('read-'+i,{pid:child.pid,reused,received});
  if (!i && mode==='orphan') {
    spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}).unref();
    await new Promise(resolve=>setTimeout(resolve,650));
  }
  if (!i && mode==='interrupt') process.kill(process.pid,'SIGKILL');
  const planned=cohort ? i<18 && i%2===0 : reopening ? !cold : !i && register && mode!=='normal';
  const files=[{file,hash:received,size:before[1][2],ino:reused.copy,partial:false}];
  if (planned && !['planned','busy'].includes(mode)) {
    const part=path.join(cache,path.basename(media===file ? hashes[1]+'-'+before[1][2]+'.mp4' : file)+'.'+child.pid+'.1.tmp');
    fs.writeFileSync(part,img,{flag:'wx'});
    files.push({file:part,hash:await sha(part),size:img.length,ino:fs.statSync(part).ino,partial:true});
  }
  if (planned) {
    // 强停前即有全流、残片和代码缓存，先记录实物，再向对应子进程发信号。
    const paths=[...files.map(r=>r.file).filter(p=>p.startsWith(profile+path.sep)),sentinel,path.join(profile,'Code Cache/js/index')];
    save('stop-'+i,{pid:child.pid,files:await Promise.all(paths.map(async p=>({
      file:p,ino:fs.statSync(p).ino,sha:await sha(p)
    })))});
    assert.ok(storage.interrupt(ticket,child));
  } else if (!i && mode==='signal') assert.ok(child.kill('SIGKILL'));
  else child.send('done');
  const [code,signal]=await end;
  if (!i && mode==='planned-early') await storage.inventory(profile,child.pid,files);
  storage.ended(ticket,code,signal,planned);
  if (!i && mode==='busy') {
    const owner=spawn(process.execPath,['-e',"require('fs').openSync(process.argv[1],'r');process.send('opened');setTimeout(()=>{},30000)",file],
      {stdio:['ignore','inherit','inherit','ipc']});
    await once(owner,'message');
  }
  if (register && !(i===1 && mode==='planned-missing')) {
    if (!i && mode==='planned-wrong') files[0].ino++;
    if (!i && mode==='planned-legacy') {
      fs.appendFileSync(path.join(root,'sessions.jsonl'),JSON.stringify({event:'recover',profile,pid:child.pid,files})+'\n');
    }
    await storage.inventory(profile,child.pid,files);
    for (const f of files) assert.equal(fs.lstatSync(f.file).ino,f.ino,'登记时不得提前退出');
  }
  if (i===1 && mode==='planned-failure') throw Error('登记后整轮失败');
  if (i===1 && mode==='planned-freeze') fs.writeFileSync(path.join(root,'FROZEN'),'1',{flag:'wx'});
  if (i===1 && mode==='planned-interrupt') process.kill(process.pid,'SIGKILL');
  if (mode==='reopen-swap' && group===1 && !cold) {
    fs.renameSync(file,file+'.old');
    storage.clone(video,file);
  }
  if (mode==='reopen-failure' && i===5) throw Error('冷开场景断言失败');
  if (mode==='reopen-freeze' && i===5) fs.writeFileSync(path.join(root,'FROZEN'),'1',{flag:'wx'});
  if (mode==='seal') await storage.seal(path.dirname(profile));
  assert.equal(fs.readFileSync(sentinel,'utf8'),'保留');
  const item=path.join(profile,'Code Cache/js/index');
  if (!i && mode==='swap') { fs.renameSync(item,item+'.old'); fs.writeFileSync(item,img,{flag:'wx'}); }
  if (!i && mode==='link') fs.linkSync(item,item+'.other');
  if (!i && mode==='redirect') { fs.renameSync(item,item+'.old'); fs.symlinkSync(sentinel,item); }
  if (!i && mode==='freeze') fs.writeFileSync(path.join(root,'FROZEN'),'1',{flag:'wx'});
  if (!i && mode==='unknown') fs.writeFileSync(path.join(profile,'Code Cache/js/data_0'),'保留',{flag:'wx'});
  if (!i && mode==='failure') throw Error('受控动作失败');
  if (!i && mode==='pressure') { fs.writeFileSync(path.join(root,'budget-trip'),'1',{flag:'wx'}); await new Promise(r=>setTimeout(r,1500)); }
}
assert.deepEqual([source,video].map(f=>[fs.lstatSync(f).dev,fs.lstatSync(f).ino,fs.lstatSync(f).size]),before);
assert.deepEqual([await sha(source),await sha(video)],hashes);
assert.equal(await sha(local),hashes[0]);
assert.deepEqual(locked(),initial);
save('verified',{dev,mode,hashes,expected,observations:4,complete:true,initial});
