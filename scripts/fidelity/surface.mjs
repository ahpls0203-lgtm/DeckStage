import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { log, run } from '../p0/support.mjs';
import { digest } from '../p0/pptx.mjs';
import { withApp } from '../p0/electron.mjs';

export async function isolated(dir, srgb, action, role = 'studio') {
  assert.match(process.env.NODE_OPTIONS||'',/--require=\S*\/scripts\/fidelity\/hidden\.cjs/,'必须从隐藏外壳启动');
  assert.equal(path.dirname(fs.realpathSync(dir)), run);
  assert.equal(fs.existsSync(path.join(dir,'profile')),false);
  let pid;
  const windowEvents=()=>fs.readFileSync(path.join(dir,'windows-'+pid+'.jsonl'),'utf8').trim().split('\n').map(r=>JSON.parse(r));
  try {
    return await withApp(dir, async ui => {
      pid = ui.pid;
      const env = await ui.app.evaluate(({ app, screen, BrowserWindow }) => ({
        visible:BrowserWindow.getAllWindows().some(w=>w.isVisible()), muted:app.commandLine.hasSwitch('mute-audio'),
        name:app.getName(),platform:process.platform,engine:process.versions.electron,
        chrome:process.versions.chrome,color:app.commandLine.getSwitchValue('force-color-profile'),
        gpu:app.getGPUFeatureStatus(),display:screen.getPrimaryDisplay().size,scale:screen.getPrimaryDisplay().scaleFactor,
      }));
      assert.ok(!env.visible && env.muted);
      assert.equal(env.color,srgb ? 'srgb' : '');
      log('采样条件',{dir,pid,env});
      const result=await action(ui);
      // 截图后只同步取一次原生快照，返回纯文本，不把窗口对象或句柄带过进程边界。缺回执立刻失败。
      const receipt=JSON.parse(await ui.app.evaluate(({BrowserWindow,app})=>JSON.stringify({
        pid:process.pid,at:Date.now(),windows:BrowserWindow.getAllWindows().map(w=>{
          if(w.isDestroyed())throw Error('取证时窗口已销毁');
          return {id:w.id,visible:w.isVisible(),focused:w.isFocused(),
            grid:w.getContentSize(),muted:app.commandLine.hasSwitch('mute-audio')};
        }),
      })));
      log('退出前窗口',receipt);
      const {windows}=receipt;
      assert.equal(receipt.pid,pid);
      const open=new Set();
      for(const {event,id} of windowEvents()){
        if(event==='create')open.add(id);
        if(event==='closed')open.delete(id);
      }
      assert.deepEqual(windows.map(w=>w.id).sort(),[...open].sort(),'原生窗口与创建关闭记录不符');
      assert.ok(windows.every(w=>!w.visible && !w.focused && w.muted));
      return result;
    },role,srgb);
  } finally {
    if (pid) {
      assert.throws(() => process.kill(pid,0),{code:'ESRCH'});
      const states=windowEvents();
      assert.ok(states.some(s=>s.event==='create') && states.some(s=>s.event==='loaded'));
      assert.ok(states.every(s=>s.event==='closed'||(s.visible===false && !s.focused && s.muted)));
      log('窗口隔离',{pid,count:states.length});
      const cache=path.join(dir,'profile/asset-cache/media');
      assert.equal(fs.realpathSync(cache),cache);
      const files=[];
      for (const name of fs.readdirSync(cache)) {
        if (!/^[a-f0-9]{64}-\d+\.[a-z0-9]+(?:\.\d+\.\d+\.tmp)?$/i.test(name)) continue;
        const file=path.join(cache,name), st=fs.lstatSync(file);
        assert.ok(st.isFile() && st.nlink === 1);
        const hash=await digest(fs.createReadStream(file));
        if (!name.endsWith('.tmp')) assert.equal(name.slice(0,64),hash);
        files.push({file,ino:st.ino,size:st.size,hash});
      }
      fs.writeFileSync(path.join(dir,'cache.json'),JSON.stringify({pid,cache,files}),{flag:'wx'});
      // 本机解压流待外层完整门禁通过后逐件回收。
      if (process.platform !== 'darwin') for (const item of files) {
        assert.equal(fs.lstatSync(item.file).ino,item.ino);
        fs.unlinkSync(item.file);
      }
    }
  }
}

export async function geometry(page,width,height) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.deepEqual(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]),[width,height,1]);
  return cdp;
}

export async function directPage(ui, file, width, height, native = false) {
  const pending=ui.app.waitForEvent('window',{timeout:8000});
  await ui.app.evaluate(async ({ BrowserWindow }, {file,width,height})=>{
    const win=new BrowserWindow({show:false,width,height,frame:false,useContentSize:true,webPreferences:{backgroundThrottling:false}});
    await win.loadFile(file);
  },{file,width,height});
  const page=await pending;
  if (!native) await geometry(page,width,height);
  return page;
}

// 在 Electron 主进程中比原始位图，不用压缩质量或色彩管理差异替代产品差异。
export async function grab(ui,page,name,reference,expected) {
  // decode 完成时隐藏窗口合成帧可能还没提交。统一留出合成时间，随后连续两次原样读回，不挑帧。
  await page.waitForTimeout(160);
  const win=await ui.app.browserWindow(page);
  try {
    const result=await win.evaluate(async (win,{name,reference})=>{
      const fs=process.getBuiltinModule('fs'), crypto=process.getBuiltinModule('crypto');
      const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
      const a=await win.webContents.capturePage();
      const b=await win.webContents.capturePage();
      const bytes=a.toBitmap();
      const size=a.getSize();
      const png=a.toPNG();
      process.dsEvidence.sample(name+'.png',png);
      let diff;
      if (!reference) {
        process.dsEvidence.sample(name+'.bgra',bytes);
      } else {
        const ref=fs.readFileSync(reference+'.bgra');
        if (ref.length!==bytes.length) throw Error('原生采集网格不同');
        let different=0,peak=0,squared=0,maxX=-1,maxY=-1,minX=size.width,minY=size.height;
        for(let i=0;i<ref.length;i+=4) {
          const x=(i/4)%size.width,y=Math.floor(i/4/size.width);
          const dr=Math.abs(ref[i+2]-bytes[i+2]),dg=Math.abs(ref[i+1]-bytes[i+1]),db=Math.abs(ref[i]-bytes[i]);
          const delta=Math.max(dr,dg,db,Math.abs(ref[i+3]-bytes[i+3]));
          if (delta) {
            different++; peak=Math.max(peak,delta);
            minX=Math.min(x,minX);minY=Math.min(y,minY);maxX=Math.max(x,maxX);maxY=Math.max(y,maxY);
            squared+=dr*dr+dg*dg+db*db;
          }
        }
        diff={different,peak,minX,minY,maxX,maxY,
          psnr:squared?10*Math.log10(65025*3*(bytes.length/4)/squared):'inf'};
      }
      return {name,size,bytes:bytes.length,hash:hash(bytes),repeat:hash(b.toBitmap()),png:hash(png),diff};
    },{name,reference});
    log('满幅像素',result);
    assert.deepEqual([result.size.width,result.size.height],expected);
    assert.equal(result.bytes,expected[0]*expected[1]*4);
    assert.equal(result.hash,result.repeat,'同一静图重取不稳');
    return result;
  } finally { await win.dispose(); }
}
