import storage from '../storage/session.cjs';
storage.guard();
// 真实十九页稿。由修前的隔离构建件按独立原图绘制参照，整稿逐页对比同尺寸稳定帧。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script=fileURLToPath(import.meta.url);
const here=path.dirname(script);
const outside=fs.realpathSync(process.env.DS_VERIFY_DIR);
const dist=fs.realpathSync(process.env.DS_VERIFY_DIST);
const labels=['native-1','native-2','native-3','srgb-1','srgb-2','srgb-3'];
const digest='34e9f3507904445f82dfebd3dfeb6059a966f91700513d97dcf8f5ab9212349b';

async function readDeck(mode){
  const {directory,log,sha}=await import('../p0/support.mjs');
  const {sample,importedProject,importWorker}=await import('../p0/pptx.mjs');
  const {present}=await import('../p0/electron.mjs');
  const {isolated}=await import('./surface.mjs');
  const source=directory('source');
  const fromZip=(script,...args)=>JSON.parse(execFileSync('python3',['-I','-B',path.join(here,script),...args]));
  const file=path.join(source,'nineteen.pptx');
  const jpeg=path.join(source,'image.jpg');
  log('隔离输入',fromZip('clone.py',await sample('nineteen'),file));
  const spec=fromZip('nineteen.py',file,jpeg);
  const raw=fs.readFileSync(jpeg);
  assert.ok(spec.jpeg===digest && sha(raw)===digest);
  const p=importedProject(await importWorker(file));
  assert.equal(p.mainOrder.length,19);
  assert.deepEqual(spec.pages.flatMap(s=>s.pics.map(el=>[s.n,el.id])),[[4,'4'],[5,'4'],[5,'6']]);
  assert.deepEqual(['charts','tables','groups'].map(k=>spec.pages.reduce((a,s)=>a+s[k],0)),[8,3,8]);
  log('十九页来源',spec);
  const ids=[];
  for(const {n,pics} of spec.pages){
    const scene=p.scenes[p.mainOrder[n-1]];
    const timing=scene.playerSlideData?.timing;
    assert.ok(!scene.mediaSlots.length&&!timing?.main?.length&&!timing?.triggers?.length);
    assert.deepEqual([scene.width,scene.height],[960,720]);
    const found=[];
    const direct=scene.html.replace(/<div class="pp-el pp-pic"[^>]*>[\s\S]*?<\/svg><\/div>/g,html=>{
      const id=html.match(/data-spid="(\d+)"/)?.[1];
      const box=pics.find(pic=>pic.id===id);
      assert.ok(box);
      found.push(id);
      const {x,y,w,h}=box;
      assert.ok(html.includes('left:'+x+'px;top:'+y+'px;width:'+w+'px;height:'+h+'px;'));
      const key=html.match(/<pattern id="([^"]+)"/)?.[1];
      assert.ok(key);
      ids.push(key);
      const image='<image href="data:image/jpeg;base64,'+raw.toString('base64')+'" width="'+w+'" height="'+h+'" preserveAspectRatio="none"/>';
      return html.replace(/<svg[\s\S]*?<\/svg>/,'<svg class="pp-geom" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'" overflow="visible">'+image+'</svg>');
    });
    assert.deepEqual(found,pics.map(i=>i.id));
    if(mode==='reference')scene.html=direct;
  }
  assert.ok(ids.length===3 && ids.some(id=>/[a-z]/.test(id.slice(4))));
  log('实际填充编号',{ids});
  for(const label of labels){
    const dir=directory(label);
    fs.writeFileSync(path.join(dir,'accept-fonts'), '允许本轮确认后观察实际画面', {flag:'wx'});
    const doc=path.join(dir,'copy.deckstage');
    fs.writeFileSync(doc,JSON.stringify(p),{flag:'wx'});
    await isolated(dir,label.startsWith('srgb'),async ui=>{
      const page=await present(ui,doc);
      const win=await ui.app.browserWindow(page);
      for(const {n,pics,charts,tables} of spec.pages){
        if(n>1)await page.evaluate(sceneId=>window.deckstage.sendPlaybackCommand({type:'nav-goto',sceneId}),p.mainOrder[n-1]);
        const selector='[data-slide-slot=incoming] .pp-slide[data-index="'+(n-1)+'"]';
        const slide=page.locator(selector);
        await slide.waitFor({state:'attached'});
        await page.locator('[data-slide-slot=outgoing]').waitFor({state:'detached'});
        const counts=await slide.evaluate(async el=>{
          const images=[...el.querySelectorAll('.pp-pic image')];
          await Promise.all(images.map(i=>i.decode()));
          await document.fonts.ready;
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
          const count=selector=>el.querySelectorAll(selector).length;
          return {pictures:images.length,pattern:count('.pp-pic pattern'),charts:count('.pp-chart'),tables:count('.pp-table'),
            text:el.textContent.length,grid:[innerWidth,innerHeight,devicePixelRatio]};
        });
        assert.deepEqual(counts.grid,[1920,1080,1]);
        assert.deepEqual([counts.pictures,counts.charts,counts.tables],[pics.length,charts,tables]);
        const png=path.join(dir,n+'.png');
        await page.waitForTimeout(160);
        const [first,second]=await win.evaluate(async(w,png)=>{
          if(w.isVisible()||w.isFocused())throw Error('窗口未隔离');
          const hash=v=>process.getBuiltinModule('crypto').createHash('sha256').update(v.toBitmap()).digest('hex');
          const a=await w.webContents.capturePage(),b=await w.webContents.capturePage();
          process.dsEvidence.sample(png,a.toPNG());
          return [hash(a),hash(b)];
        },png);
        log('逐页首个稳定点',{mode,label,n,png,first,second,counts});
      }
      await win.dispose();
    });
  }
}

// 独立启动两份构建，原件只读。帧不稳、漏任一页面或换用重复编号均不能通过。
function launch(mode,build,folder){
  const tape=path.join(folder,mode+'.jsonl');
  const fd=fs.openSync(tape,'wx');
  const out=spawnSync(process.execPath,[script,mode],{
    stdio:['ignore',fd,'inherit'],
    env:{...process.env,DS_VERIFY_DIR:folder,TMPDIR:folder,DS_CAPTURE_GRID:'1920x1080',
      DS_VERIFY_DIST:build,NODE_OPTIONS:'--require="'+path.join(here,'hidden.cjs')+'"'},
  });
  fs.closeSync(fd);
  assert.equal(out.status,0);
  const events=fs.readFileSync(tape,'utf8').trim().split('\n').map(s=>JSON.parse(s));
  const group=kind=>events.filter(r=>r.event===kind);
  const starts=group('隔离启动').map(r=>r.pid);
  assert.equal(group('界面异常').length,0);
  assert.equal(new Set(starts).size,6);
  assert.equal(starts.length,6);
  for(const kind of ['采样条件','退出前窗口','窗口隔离','进程退出'])assert.deepEqual(group(kind).map(r=>r.pid),starts);
  for(const {dir,pid,env} of group('采样条件')){
    assert.equal(env.color,path.basename(dir).startsWith('srgb')?'srgb':'');
    const rows=fs.readFileSync(path.join(dir,'windows-'+pid+'.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
    const ids=kind=>rows.filter(r=>r.event===kind).map(r=>r.id).sort();
    assert.ok(ids('create').length>=2);
    assert.deepEqual(ids('create'),ids('closed'));
  }
  const rows=group('逐页首个稳定点');
  assert.deepEqual(rows.map(r=>[r.mode,r.label,r.n]),labels.flatMap(label=>Array.from({length:19},(_,i)=>[mode,label,i+1])));
  return rows;
}

if(process.argv[2]){
  assert.ok(['reference','product'].includes(process.argv[2]));
  await readDeck(process.argv[2]);
}else{
  const ref=fs.realpathSync(process.env.DS_REFERENCE_DIST);
  for(const dir of [ref,dist,outside])assert.ok(!dir.startsWith(path.resolve(here,'../..')+path.sep));
  assert.notEqual(ref,dist);
  const folder=fs.mkdtempSync(path.join(outside,'nineteen-'));
  console.log('十九页实画',folder);
  const reference=launch('reference',ref,folder);
  const product=launch('product',dist,folder);
  const rows=product.map((r,i)=>{
    const q=reference[i];
    const issues=[];
    if(q.first!==q.second||r.first!==r.second)issues.push('采集不稳');
    if(q.counts.pattern||r.counts.pattern)issues.push('矩形图仍在图案层');
    if(q.counts.text!==r.counts.text)issues.push('文本数量变化');
    let diff;
    if(q.first!==r.first){
      diff=JSON.parse(execFileSync('python3',['-B',path.join(here,'pixels.py'),q.png,r.png]));
      if(!(diff.peak<=1&&diff.ssim>=.999))issues.push('画面差异');
    }
    return {label:r.label,n:r.n,issues,diff};
  });
  const failures=rows.filter(r=>r.issues.length);
  const summary={pages:rows.length,failures,ref,dist,changed:rows.filter(r=>r.diff)};
  if(failures.length){
    const sample=rows.indexOf(failures[0]);
    const folder=path.join(outside,'failure-sample');
    fs.mkdirSync(folder);
    for(const [name,list] of [['reference',reference],['product',product]])
      fs.renameSync(list[sample].png,path.join(folder,name+'.png'));
  }
  fs.writeFileSync(path.join(folder,'result.json'),JSON.stringify(summary,null,2),{flag:'wx'});
  console.log('整页',rows.length,'通过',rows.length-failures.length,'失败',failures.length);
  assert.equal(failures.length,0);
}
