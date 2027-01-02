// 生成离线试映内容，复用仓内 PPTX 示例骨架、正式导入器和离线交付读取路径。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const home = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(home,'../../..');
assert.ok(process.argv[2] && process.env.NOTO_SC, '请指定新目录，并用 NOTO_SC 指向可用的 Noto Sans SC Regular 字体。');
assert.ok(fs.statSync(process.env.NOTO_SC).isFile());
const output = path.resolve(process.argv[2]);
fs.mkdirSync(output);
const destination = path.join(output, 'show');
assert.ok(!fs.existsSync(destination), '目标已有 show，请指定新的子目录。');
const pkg = name => import(pathToFileURL(path.join(root, 'packages', name, 'dist/index.js')));
const { createSyntheticPptx } = await import(pathToFileURL(path.join(root, 'scripts/e2e/make-synthetic-fixtures.mjs')));
const { importPptxFile } = await pkg('pptx');
const { createEmptyProject, DeckProjectSchema, mediaBindingValid } = await pkg('project');
const { rebuildSourceIndex } = await pkg('assets');
const desktop = createRequire(path.join(root, 'apps/desktop/package.json'));
const tmp = fs.mkdtempSync(path.join(output, '.meet-'));

try {
  // 静态读取使用当前桌面端的离线校验函数。辅助编译只在本次临时目录内，最终 show 不包含脚本。
  const modulePath = path.join(tmp,'check.cjs');
  desktop('esbuild').buildSync({
    absWorkingDir: root, entryPoints: ['apps/desktop/src/main/delivery.ts'], outfile: modulePath,
    bundle: true, format: 'cjs', platform: 'node', target: 'node22',
    alias: Object.fromEntries(['assets','project'].map(n => ['@deckstage/'+n,path.join(root,'packages',n,'src/index.ts')])),
  });
  const { inspectDelivery } = desktop(modulePath);
  createSyntheticPptx(path.join(tmp, 'seed.pptx'), { prefix:'Meeting', slideCount:20, withVideo:true });
  const names = JSON.parse(execFileSync('python3',['-B',path.join(home,'slides.py'), tmp], {encoding:'utf8'}));
  const relative = 'show/sources/会场试映.pptx';
  const filePath = path.join(tmp, relative);
  fs.mkdirSync(path.dirname(filePath), {recursive:true});
  fs.renameSync(path.join(tmp,'meeting.pptx'), filePath);
  const { source, scenes, css } = await importPptxFile({ filePath, sourceId: 'meeting' });
  assert.deepEqual(scenes.map(s => s.title), names);
  assert.equal(scenes.length, 20);
  assert.equal(scenes.flatMap(s=>s.mediaSlots).length, 1);
  const live = scenes[15];
  const slot = live.mediaSlots[0];
  assert.ok(slot.kind==='video' && !slot.muted && slot.volume>0 && slot.autoPlay && mediaBindingValid(live));
  slot.loop = true;
  slot.durationSec = 16;
  const p = createEmptyProject('会议服务手册 · 会场试映');
  p.theme = 'dark';
  p.sources.meeting = {...source,originalPath:relative,role:'primary'};
  p.sourceStyles = {meeting:css};
  p.scenes = Object.fromEntries(scenes.map(s=>[s.sceneId,s]));
  p.mainOrder = scenes.slice(0,18).map(s=>s.sceneId);
  p.homeSceneId = p.mainOrder[0];
  const rect = (x,y,w,h) => ({x:x/1600,y:y/900,width:w/1600,height:h/900});
  p.hotspots.guide = {
    hotspotId:'guide', hostSceneId:live.sceneId, label:'入场指引', rect:rect(92,439,447,91),
    action:{type:'popup-group',groupId:'arrival'},
  };
  // 两个窗占据底部两个指引位置，保证计时视频和页码一直可见。
  const item = (scene,itemId,x,cue) => ({
    itemId, label:scene.title, sceneId:scene.sceneId,
    pages:[{pageId:'detail-'+itemId,sceneId:scene.sceneId,label:scene.title}],
    stageRect:rect(x,562,432,243), cue, lowerVideoPolicy:'continue', enterEffect:'none', exitEffect:'fade',
  });
  p.popupGroups.arrival = {
    groupId:'arrival', name:'入场指引', hotspotId:'guide',
    items:[item(scenes[18],'lobby',160,{type:'immediate'}),item(scenes[19],'hall',1008,{type:'afterDelay',delayMs:2000})],
  };
  const manifest = path.join(tmp,'show/manifest.json');
  const json = JSON.stringify(DeckProjectSchema.parse(p),null,2);
  assert.ok(!json.includes(tmp) && !json.includes(root) && !/file:\/\/|http:\/\/127\.0\.0\.1:/i.test(json));
  fs.writeFileSync(manifest,json,{flag:'wx'});
  const disk = DeckProjectSchema.parse(JSON.parse(fs.readFileSync(manifest,'utf8')));
  const checked = await inspectDelivery(disk,{baseDir:tmp,offline:true,mode:'quick'});
  assert.equal(checked.blockingCount,0,JSON.stringify(checked.diagnostics));
  assert.equal(checked.warningCount,0,JSON.stringify(checked.diagnostics));
  const full = await rebuildSourceIndex(disk.sources.meeting,filePath,'full');
  assert.equal(full.packageHash,source.packageHash);
  const points = [15,16,6,7,8,16].map(n=>disk.scenes[disk.mainOrder[n-1]].title);
  assert.deepEqual(points,['返场就座','入场指引','分组研讨','交流发言','茶歇安排','入场指引']);
  assert.equal(disk.popupGroups.arrival.items.length,2);
  const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,duration,width,height,sample_rate','-of','json',path.join(tmp,'guide.mp4')]));
  assert.deepEqual(info.streams.map(s=>s.codec_name),['h264','aac']);
  assert.ok(info.streams.every(s=>Number(s.duration)===slot.durationSec));
  fs.renameSync(path.join(tmp,'show'),destination);
  console.log(JSON.stringify({main:disk.mainOrder.length,points,windows:disk.popupGroups.arrival.items.map(s=>s.label),media:info.streams,
    streams:Object.keys(full.assets).length,sourceBytes:source.fileSize,blocking:checked.blockingCount,warnings:checked.warningCount},null,2));
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
