import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';
import { core, run, sha, log } from '../p0/support.mjs';
import { importedProject, importWorker } from '../p0/pptx.mjs';

export const sample = path.join(run, 'voice.mp4');
export function prepare() {
  // 三秒变频信号用于整段逐点定位，48 kHz 单声道。只使用本机 ffmpeg 生成的小稿。
  execFileSync('ffmpeg', ['-v','error','-nostdin','-n',
    '-f','lavfi','-i','testsrc2=duration=3:size=320x180:rate=30',
    '-f','lavfi','-i','aevalsrc=0.12*sin(2*PI*(370*t+83*t*t)):s=48000:d=3',
    '-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-b:a','96k',
    '-movflags','+faststart',sample]);
  log('原声载体',{sha:sha(fs.readFileSync(sample))});
}

export function fixture(dir, mode) {
  const script = name => fileURLToPath(new URL(name,import.meta.url));
  const voice = path.join(dir,'voice.mp4');
  execFileSync('python3',['-I','-B',script('../fidelity/clone.py'),sample,voice]);
  createSyntheticPptx(path.join(dir,'seed.pptx'),{slideCount:3,withVideo:true,videosPerSlide1:2,
    videoBuffer:fs.readFileSync(voice)});
  const make = (name, arg) => JSON.parse(execFileSync('python3',['-I','-B',script(name),arg],{cwd:dir}));
  make('../p0/fixture.py','shared');
  const truth = make('./fixture.py',mode);
  const file = path.join(dir,'sound.pptx');
  return {file, truth};
}

export async function groupProject(file) {
  return linkGroup(importedProject(await importWorker(file)));
}

export function linkGroup(p) {
  const [popup,main] = p.mainOrder;
  assert.ok(popup && main);
  p.mainOrder=[main];
  p.homeSceneId=main;
  p.hotspots.h={hotspotId:'h',label:'双路声音',hostSceneId:main,anchorMode:'fixed',
    rect:{x:.12,y:.24,width:.2,height:.15},action:{type:'popup-group',groupId:'g'}};
  p.popupGroups.g={groupId:'g',hotspotId:'h',name:'双路声音',items:[
    {itemId:'A',sceneId:popup,label:'原稿媒体',stageRect:{x:.12,y:.17,width:.76,height:.65},cue:{type:'immediate'}},
  ]};
  return core.DeckProjectSchema.parse(p);
}
