import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';
import { core, directory, log, sha } from '../p0/support.mjs';
import { importedProject, importWorker } from '../p0/pptx.mjs';

export async function motionDeck() {
  const dir=directory('coded-video');
  const script=fileURLToPath(new URL('./motion.py',import.meta.url));
  const make=mode=>execFileSync('python3',['-I','-B',script,mode],{cwd:dir,encoding:'utf8'});
  const streams=JSON.parse(make('clip'));
  const videoBuffer=fs.readFileSync(path.join(dir,'coded.mp4'));
  createSyntheticPptx(path.join(dir,'seed.pptx'),{prefix:'Motion',withVideo:true,slideCount:2,videoBuffer});
  make('deck');
  const p=importedProject(await importWorker(path.join(dir,'motion.pptx')));
  const [first,second]=p.mainOrder;
  const scene=p.scenes[first];
  assert.equal(scene.mediaSlots.length,1);
  const slot=scene.mediaSlots[0];
  // 本项专测运行中有声切换，显式设作者播放选项，原生默认值另由 D05 阻断。
  slot.muted=false;
  slot.volume=.56;
  slot.autoPlay=true;
  slot.loop=false;
  const steps=scene.playerSlideData?.timing?.main;
  log('定向材料',{dir,streams,video:sha(videoBuffer),slot,steps});
  assert.equal(steps?.length,1);
  assert.ok(steps[0].auto && steps[0].behaviours.some(b=>b.type==='motion' && b.keys.includes('3')));
  p.mainTransition='wipe';
  p.scenes[first].transition='wipe';
  p.scenes[second].transition='wipe';
  const html=path.join(dir,'direct.html');
  fs.writeFileSync(html,'<!doctype html><style>*{margin:0}body{background:#111827}video{position:absolute;left:8px;top:104px}</style>'+
    '<video preload="auto" src="coded.mp4" width="160" height="90"></video>',{flag:'wx'});
  return {first,second,html,digest:sha(videoBuffer),project:core.DeckProjectSchema.parse(p)};
}
