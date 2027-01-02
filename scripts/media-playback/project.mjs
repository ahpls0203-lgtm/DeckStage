import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {core,run,sha,log,read,directory} from '../p0/support.mjs';
import {fixture,groupProject} from '../media-instances/fixture.mjs';

const script=fileURLToPath(new URL('./fixture.py',import.meta.url));
const generate=(cwd,mode)=>JSON.parse(execFileSync('python3',['-I','-B',script,mode],{cwd}));
export const write=(dir,name,content)=>fs.writeFileSync(path.join(dir,name),content,{flag:'wx'});
export const json=(dir,name,data)=>write(dir,name,JSON.stringify(data));
export function start() {
  assert.ok(process.env.DS_VERIFY_DIST && process.env.DS_VERIFY_SOURCE && process.env.DS_VERIFY_DIR);
  assert.match(process.env.NODE_OPTIONS,/scripts\/fidelity\/hidden.cjs/);
  log('源帧时码',generate(run,'clip'));
}
export async function deck(dir,lane,mode,customize=()=>{}){
  fixture(dir,mode==='group'?'group':'muted');
  const xml=generate(dir,mode);
  const file=path.join(dir,'playback.pptx');
  const p=await groupProject(file),a=p.popupGroups.g.items[0];
  const sc=p.scenes[a.sceneId];
  const slots=['11','12'].map(id=>sc.mediaSlots.find(s=>s.objectId===id));
  assert.ok(slots[0]&&slots[1]&&slots[0].slotId!==slots[1].slotId&&slots[0].assetId===slots[1].assetId);
  // 单独记录工程作者的启动和声音设置，原稿 XML 不随之改变。
  if(['bare','owner','cal','audio','reopen','pen','multi','pause'].includes(mode))slots[1].autoPlay=false;
  if(mode==='cal')slots[0].autoPlay=false;
  a.enterEffect='none';
  a.pages=[{pageId:'one',sceneId:a.sceneId,label:'双路',
    mediaSound:{[slots[0].slotId]:{muted:false,volume:1}}}];
  if(['held','policy','ended'].includes(mode)){
    // 真实内嵌热区分别覆盖右侧视频和左下角。两组独立下层暂停，关闭其中一个不得提前解除。
    for(const [i,id] of ['x','y','z'].entries()){
      p.hotspots[id]={...p.hotspots.h,hotspotId:id,label:id,hostSceneId:a.sceneId,
        rect:i?{x:.11+i*.13,y:.85,width:.1,height:.1}:{x:.37,y:.37,width:.23,height:.26},
        action:{type:'popup-group',groupId:id}};
      p.popupGroups[id]={groupId:id,hotspotId:id,name:id,items:[
        {...a,itemId:id,label:id,sceneId:p.homeSceneId,pages:[],lowerVideoPolicy:i===2?'continue':'pause',
          stageRect:{x:.03+.32*i,y:.02,width:.23,height:.19}},
      ]};
    }
  }
  if(mode==='multi'){
    // 主稿、左右窗、左窗第二页指向同一场景。仅有两个素材槽。
    a.stageRect={x:.04,y:.55,width:.4,height:.4};
    const first=a.pages[0];
    const b={...a,itemId:'B',label:'右窗',stageRect:{...a.stageRect,x:.55}};
    // 只有左窗有待执行的自动翻页，右窗仍为纯手动。用原来的固定和音轨断言验证互不干扰。
    a.pageSwitchMode='auto';
    a.pages=[first,{...first,pageId:'two'}];
    p.popupGroups.g.items.push(b);
    p.mainOrder.push(a.sceneId);
    sc.mediaSound=first.mediaSound;
    p.hotspots.h={...p.hotspots.h,hostSceneId:a.sceneId,rect:{x:.8,y:.10,width:.13,height:.12}};
    p.hotspots.go={...p.hotspots.h,hotspotId:'go',label:'共页',hostSceneId:p.homeSceneId,action:{type:'nav-goto',targetSceneId:a.sceneId}};
    if(lane==='preview')p.homeSceneId=a.sceneId;
  }
  customize(p,a,sc,slots);
  const project=core.DeckProjectSchema.parse(p),doc=path.join(dir,'project.deckstage');
  write(dir,'project.deckstage',JSON.stringify(project));
  const info={xml,lane,mode,source:sha(fs.readFileSync(file)),slots,scene:sc.sceneId,timing:sc.playerSlideData?.timing};
  json(dir,'input.json',info);
  log('实例输入',{lane,mode,targets:xml.targets,triggers:xml.triggers,auto:slots.map(s=>s.autoPlay)});
  if(lane==='offline'){
    const draft=directory(path.basename(dir)+'-draft');
    await core.publishOfflineBundleDir(project,draft,{execPath:process.execPath,isPackaged:false});
    fs.renameSync(path.join(draft,'show'),path.join(dir,'show'));
    fs.renameSync(file,file+'.disconnected');
    const manifest=read(path.join(dir,'show/manifest.json'));
    for(const s of Object.values(manifest.sources)){
      assert.ok(s.originalPath.startsWith('show/sources/'));
      assert.equal(sha(fs.readFileSync(path.join(dir,s.originalPath))),info.source);
    }
  }
  return {project,doc,info};
}
