// 同版 Electron 中的独立原生媒体对照，不加载项目、播放器或交互时间线。
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import {directory,log,run} from '../p0/support.mjs';
import {isolated,directPage} from '../fidelity/surface.mjs';
import {start,write} from './project.mjs';
import {watch} from './watch.mjs';

start();
const dir=directory('native-control');
const html=path.join(dir,'control.html');
execFileSync('python3',['-I','-B',fileURLToPath(new URL('../fidelity/clone.py',import.meta.url)),
  path.join(run,'voice.mp4'),path.join(dir,'voice.mp4')]);
write(dir,'control.html','<!doctype html><style>body {margin:0} div{float:left}</style>'+
  [11,12].map(id=>'<div data-spid="'+id+'"><video width="288" height="162" preload="auto" src="voice.mp4"></video></div>').join('')+
  '<script>document.addEventListener("click",e=>{if (e.target.paused) e.target.play();else e.target.pause()})</script>');
await isolated(dir,false,async ui=>{
  const page=await directPage(ui,html,640,360,true);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('video')).every(v=>v.readyState>=2));
  const {mark,stop}=await watch(ui,page,dir,[0,288].map(x=>({x,y:0,width:288,height:162})));
  await mark('open');
  await page.mouse.click(144,81);
  await page.mouse.click(432,81);
  for(let i=0;i<18;i++){
    await page.waitForTimeout(76+i);
    await mark('pause-'+i);
    await page.mouse.click(432,81);
    await page.waitForTimeout(58+i);
    await mark('continue-'+i);
    await page.mouse.click(432,81);
  }
  await page.waitForFunction(()=>window.measure.done(),null,{timeout:5300});
  await page.waitForTimeout(220);
  const record=await stop();
  log('原生时钟对照',{dir,...record});
  assert.equal(record.clicks.length,38);
});
