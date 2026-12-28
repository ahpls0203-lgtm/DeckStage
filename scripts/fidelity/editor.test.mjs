import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { core, directory, log } from '../p0/support.mjs';
import { sample, importedProject, importWorker } from '../p0/pptx.mjs';
import { openEditor } from '../source-update/ui.mjs';
import { geometry, isolated } from './surface.mjs';

const input=directory('source');
const source=path.join(input,'six.pptx');
assert.ok(!fs.existsSync(source));
log('只读来源克隆',JSON.parse(execFileSync('python3',['-I','-B',
  fileURLToPath(new URL('./clone.py',import.meta.url)),await sample('six'),source])));
const p=importedProject(await importWorker(source));
p.homeSceneId=p.mainOrder[1];
p.hotspots.check={hotspotId:'check',label:'检查预览',hostSceneId:p.homeSceneId,anchorMode:'fixed',
  rect:{x:.08,y:.28,width:.18,height:.15},action:{type:'popup-group',groupId:'g'}};
p.popupGroups.g={groupId:'g',hotspotId:'check',items:[{itemId:'i',sceneId:p.mainOrder[2],
  stageRect:{x:.69,y:.53,width:.28,height:.23}}]};
const content=JSON.stringify(core.DeckProjectSchema.parse(p));

// 独立按原件的完整矩形构造直接图像对照。首绘对首绘、重绘对重绘，都保留 UI 全部叠层。
const direct=JSON.parse(content);
const sc=direct.scenes[direct.homeSceneId];
const url=sc.html.match(/<image href="([^"]+image3\.png)"/)?.[1];
assert.ok(url);
sc.html=sc.html.replace(/<svg[\s\S]*?<\/svg>/,'<svg class="pp-geom" width="1280" height="720" viewBox="0 0 1280 720" overflow="visible"><image href="'+url+'" width="1280" height="720" preserveAspectRatio="none"/></svg>');
assert.ok(!sc.html.includes('<pattern')&&sc.html.includes('<image'));
async function readStage(ui,dir,selector,kind) {
  const page=ui.page;
  const picture=page.locator(selector+' .pp-pic[data-spid="5"]').first();
  await picture.waitFor({state:'visible'});
  const clip=await picture.boundingBox();
  assert.ok(clip.width>500 && clip.height>280);
  const svg=picture.locator('svg.pp-geom').first();
  await svg.evaluate(el=>el.querySelector('image').decode());
  const capture=async group=>{
    const win=await ui.app.browserWindow(page);
    await page.waitForTimeout(480);
    const shot=n=>win.evaluate(async (w,{clip,file})=>{
      const raw=await w.webContents.capturePage();
      const bounds=raw.getSize();
      const x=Math.floor(clip.x), y=Math.floor(clip.y);
      const width=Math.ceil(clip.x+clip.width)-x,height=Math.ceil(clip.y+clip.height)-y;
      if(x<0||y<0||x+width>bounds.width||y+height>bounds.height) throw Error('画面超出可采网格');
      const image=raw.crop({x,y,width,height});
      process.dsEvidence.sample(file,image.toPNG());
      return process.getBuiltinModule('crypto').createHash('sha256').update(image.toBitmap()).digest('hex');
    },{clip,file:path.join(dir,kind+'-'+group+'-'+n+'.png')});
    const a=await shot(1), b=await shot(2);
    await win.dispose();
    assert.equal(a,b,kind+' 连续采样不稳');
    return a;
  };
  const product=await capture('product');
  // 保留初次探针的原样换图观察，再增加同内容重绘，避免将两种合成时序的差异混为图像差异。
  const markup=await svg.evaluate(async el=>{
    const original=el.innerHTML;
    const direct=document.createElementNS('http://www.w3.org/2000/svg','image');
    direct.setAttribute('href',el.querySelector('image').getAttribute('href'));
    direct.setAttribute('width','1280');
    direct.setAttribute('height','720');
    direct.setAttribute('preserveAspectRatio','none');
    el.replaceChildren(direct);
    await direct.decode();
    return original;
  });
  const reference=await capture('reference');
  await svg.evaluate(async(el,html)=>{el.innerHTML=html;await el.querySelector('image').decode();},markup);
  const repaint=await capture('repaint');
  const compare=(a,b)=>JSON.parse(execFileSync('python3',['-B',fileURLToPath(new URL('./pixels.py',import.meta.url)),
    ...[a,b].map(name=>path.join(dir,kind+'-'+name+'-1.png'))]));
  const cross=compare('product','reference'),repeat=compare('reference','repaint');
  log('编辑器采样',{dir,kind,clip,product,reference,repaint,cross,repeat});
  return {clip,product,reference,repaint,cross,repeat};
}

for (const srgb of [false,true]) for(let trial=1;trial<=3;trial++) {
  const label=(srgb?'srgb':'native')+'-'+trial;
  let real,independent;
  test('D08 画布和本组试演 '+label,async()=>{
    const paired=async (name,data)=>{
      const dir=directory(name), file=path.join(dir,'preview.deckstage');
      fs.writeFileSync(file,data,{flag:'wx'});
      return isolated(dir,srgb,async ui=>{
        await geometry(ui.page,1600,960);
        await openEditor(ui,file);
        const canvas=await readStage(ui,dir,'[data-testid=studio-stage-box]','canvas');
        await ui.page.locator('[data-hotspot-id=check]').first().click();
        await ui.button('预览本组').click();
        await ui.button('退出试演').waitFor();
        await ui.page.locator('[data-slide-slot=incoming]').waitFor();
        const popup=ui.page.locator('[data-slide-slot=incoming]').locator('..').locator('.pp-slide[data-index="2"]');
        await popup.waitFor();
        await ui.page.keyboard.press('Escape');
        await popup.waitFor({state:'hidden'});
        await ui.button('退出试演').waitFor();
        await ui.page.waitForTimeout(650);
        const preview=await readStage(ui,dir,'[data-slide-slot=incoming]','preview');
        await ui.button('退出试演').click();
        assert.equal(fs.readFileSync(file,'utf8'),data);
        return {canvas,preview};
      });
    };
    real=await paired(label,content);
    independent=await paired(label+'-direct',JSON.stringify(direct));
    log('画布成对核验',{label,real,independent});
    assert.deepEqual(real,independent);
  });
  test('D08 首绘对换图 '+label,()=>{
    assert.ok(real&&independent);
    for(const item of [real,independent]){
      const canvas=item.canvas.product===item.canvas.reference;
      const preview=item.preview.product===item.preview.reference;
      assert.deepEqual({canvas,preview},{canvas:true,preview:true});
    }
  });
  test('D08 重绘对换图 '+label,()=>{
    assert.ok(real&&independent);
    for(const scene of [real.canvas,real.preview,independent.canvas,independent.preview]){
      assert.equal(scene.repaint,scene.reference);
    }
  });
}
