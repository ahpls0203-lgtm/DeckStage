// 独立于 delivery.test.mjs。仅在本轮隔离目录造稿，原门禁及其夹具保持原样。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { core, directory, sha } from '../p0/support.mjs';
import { fixture, importedProject, importWorker } from '../p0/pptx.mjs';

const seed = fixture(directory('input'), 'shared').file;
const first = p => p.scenes[p.homeSceneId];
const errors = p => core.runPreflightCheck(p).diagnostics.filter(d => d.code === 'MEDIA_UNAVAILABLE');
async function make(mode) {
  const file = directory(mode) + '/media.pptx';
  execFileSync('python3', ['-IB', '-c', `
import sys, zipfile
src, dst, mode = sys.argv[1:]
with zipfile.ZipFile(src) as z:
    entries = {key: z.read(key) for key in z.namelist()}
page, rels = 'ppt/slides/slide1.xml', 'ppt/slides/_rels/slide1.xml.rels'
before, suffix = entries[page].split(b'<p:cNvPr id="11"')
a, b = suffix.split(b'<p:cNvPr id="12"')
picture = b'<a:blip r:embed="rIdImg1"/>'
assert picture in a and picture in b
a = a.replace(picture, b'<a:blip/>')
b = b.replace(picture, b'<a:blip r:embed="rIdPoster"/>')
entries[page] = before + b'<p:cNvPr id="11"' + a + b'<p:cNvPr id="12"' + b
link = b'<Relationship Id="rIdPoster" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/right.png"/>'
entries[rels] = entries[rels].replace(b'</Relationships>', link + b'</Relationships>')
if mode != 'missing':
    entries['ppt/media/right.png'] = b'not-an-image'.ljust(32) if mode == 'bad' else entries['ppt/media/image1.png']
if mode == 'tail':
    video = entries['ppt/media/video1.mp4']
    entries['ppt/media/video1.mp4'] = video[:-4096] + b'\\xff'*4096
with zipfile.ZipFile(dst, 'x') as out:
    for key, data in entries.items():
        out.writestr(key, data)
`, seed, file, mode]);
  return importedProject(await importWorker(file));
}

test('未声明海报不误报，原关系缺失按图元定位，跨副本独立', async () => {
  const p = await make('missing');
  const copy = core.cloneSceneToMainFlow(p, p.homeSceneId);
  const issues = errors(copy.project);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues.map(d => d.sceneId), [p.homeSceneId, copy.clonedSceneId]);
  for (const d of issues) {
    assert.equal(d.objectId, '12');
    assert.equal(d.relationshipId, 'rIdPoster');
    assert.equal(d.partPath, 'ppt/media/right.png');
  }
  first(p).diagnostics = [];
  assert.deepEqual(errors(p).map(d => [d.objectId, d.relationshipId]), [['12', 'rIdPoster']]);
});

test('同页同图元同因归并，不能吞跨图元、跨页、异因', async () => {
  const p = await make('good');
  const asset = first(p).mediaSlots[0].assetId;
  assert.equal((await core.inspectDelivery(p)).blockingCount, 0);
  const { project, clonedSceneId } = core.cloneSceneToMainFlow(p, p.homeSceneId);
  delete project.sources[first(p).sourceId].assets[asset];
  first(project).mediaSound = { orphan: { muted: true } };
  assert.deepEqual(errors(project).map(d => [d.sceneId, d.objectId]),
    [p.homeSceneId, clonedSceneId].flatMap(id => [[id, '11'], [id, '12']]));
  assert.ok(core.runPreflightCheck(project).diagnostics.some(d => d.code === 'MEDIA_SOUND_MISSING'));
});

test('图片返回非空伪流时只拒绝实际海报，禁止两种直调交付', async () => {
  const p = await make('bad');
  const report = await core.inspectDelivery(p);
  const issues = report.diagnostics.filter(d => d.severity === 'error');
  assert.deepEqual(issues.map(d => [d.code, d.objectId, d.relationshipId]), [['MEDIA_DECODE_FAILED', '12', 'rIdPoster']]);
  const output = directory('refuse');
  await assert.rejects(core.publishOfflineBundleDir(p, output + '/full', { execPath: process.execPath, isPackaged: false }), /right.png/);
  await assert.rejects(core.publishLightSingleHtml(p, output + '/light.html'), /right.png/);
  assert.deepEqual(fs.readdirSync(output), []);
});

test('原流尾部损坏，前缀和长度相同也不能复用正常检查', async () => {
  const p = await make('tail');
  const source = p.sources[first(p).sourceId];
  const read = f => execFileSync('unzip', ['-p', f, 'ppt/media/video1.mp4']);
  const a = read(seed), b = read(source.originalPath);
  assert.equal(b.length, a.length);
  assert.equal(sha(a.subarray(0, -4096)), sha(b.subarray(0, -4096)));
  assert.notEqual(sha(a), sha(b));
  const report = await core.inspectDelivery(p);
  const hits = report.diagnostics.filter(d => d.code === 'MEDIA_DECODE_FAILED').map(d => d.objectId);
  assert.deepEqual(hits.sort(), ['11', '12']);
});

for(const [video,audio,ext,options] of [
  ['libx264','aac','mp4',[]],
  ['libx265','aac','mp4',['-x265-params','log-level=error:pools=1','-tag:v','hvc1']],
  ['libvpx-vp9','libopus','webm',['-deadline','realtime']],
  ['libaom-av1','libopus','webm',['-cpu-used','8']],
]){
  test('原生关键点、持久缓存与声音 '+video+' / '+audio,async()=>{
    const dir=directory(video), file=dir+'/voice.'+ext, target=dir+'/sample.pptx';
    const ff=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin','-n',...args]);
    ff('-f','lavfi','-i','testsrc2=s=320x180:r=30:d=1','-f','lavfi','-i','sine=frequency=370:duration=1',
       '-c:v',video,'-threads','2',...options,'-c:a',audio,file);
    execFileSync('python3',['-IB','-c',`
import sys,zipfile
from pathlib import Path
seed,src,dst,ext=sys.argv[1:]
with zipfile.ZipFile(seed) as z, zipfile.ZipFile(dst,'x') as o:
    for k in z.namelist():
        data=z.read(k)
        if k=='ppt/media/video1.mp4':
            data=Path(src).read_bytes()
            k='ppt/media/video1.'+ext
        elif k.endswith('.rels') or k=='[Content_Types].xml':
            data=data.replace(b'mp4',ext.encode())
        o.writestr(k,data)
`,seed,file,target,ext]);
    const p=importedProject(await importWorker(target));
    const original=sha(fs.readFileSync(file));
    const slot=first(p).mediaSlots[0];
    const asset=p.sources[first(p).sourceId].assets[slot.assetId];
    assert.equal(asset.sha256,original);
    const report=await core.inspectDelivery(p);
    assert.equal(report.blockingCount,0,JSON.stringify(report.diagnostics));
    const cache=process.env.TMPDIR+'/deckstage-media-checks';
    const hit=fs.readdirSync(cache).map(name=>cache+'/'+name).find(f=>JSON.parse(fs.readFileSync(f)).key.endsWith(original));
    assert.ok(hit);
    const evidence=JSON.parse(fs.readFileSync(hit));
    console.log('抽验回读',video,audio,JSON.stringify(evidence));
    assert.equal(evidence.result.video,3);
    assert.ok(evidence.result.audio>0);
    const stamp=fs.statSync(hit,{bigint:true}).mtimeNs;
    assert.equal((await core.inspectDelivery(p)).blockingCount,0);
    assert.equal(fs.statSync(hit,{bigint:true}).mtimeNs,stamp);
    if(video==='libx264'){
      const silent=dir+'/silent.mp4';
      ff('-i',file,'-map','0:v:0','-c','copy',silent);
      asset.optimizedFilePath=silent;
      asset.optimizedSha256=sha(fs.readFileSync(silent));
      const bad=await core.inspectDelivery(p);
      assert.ok(bad.blockingCount>0&&bad.diagnostics.some(d=>/缺少原声轨/.test(d.message)));
    }
  });
}
