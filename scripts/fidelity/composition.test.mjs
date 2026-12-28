import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { directory,log,project } from '../p0/support.mjs';
import { present } from '../p0/electron.mjs';
import { isolated, grab } from './surface.mjs';

const url='data:image/png;base64,'+execFileSync('ffmpeg',['-nostdin','-loglevel','error','-f','lavfi','-i',
  'testsrc=size=160x90:rate=1,format=rgba,colorchannelmixer=aa=0.75','-frames:v','1','-c:v','png','-f','image2pipe','-']).toString('base64');
const rect='M0 0L160 0L160 90L0 90Z';
const modes=['raw','crop','rotation','group','line','ellipse','tile','filter'];

function picture(mode,n,control){
  const id=mode==='tile'?'pp-pt'+n:'pp-b'+n;
  const crop=mode==='crop';
  const size=crop?'x="-40" y="-15" width="240" height="120"':'x="0" y="0" width="160" height="90"';
  const d=mode==='ellipse'?'M0 45A80 45 0 1 1 160 45A80 45 0 1 1 0 45Z':rect;
  const line=mode==='line'?'<path d="'+d+'" fill="none" stroke="#9f1c21" stroke-width="1"/>':'';
  const filter=mode==='filter'?'<filter id="g"><feColorMatrix type="saturate" values="0"/></filter>':'';
  const image='<image href="'+url+'" '+size+' preserveAspectRatio="none" opacity="0.72"'+(filter?' filter="url(#g)"':'')+'/>';
  let defs='<pattern id="'+id+'" patternUnits="userSpaceOnUse" x="0" y="0" width="160" height="90">'+image+'</pattern>';
  let body='<path d="'+d+'" stroke="none" fill="url(#'+id+')"/>';
  if(control&&n<5){
    defs=crop?'<clipPath id="c"><rect width="160" height="90"/></clipPath>':'';
    body=crop?'<g clip-path="url(#c)">'+image+'</g>':image;
  }
  const rot=mode==='rotation'?'transform:rotate(21deg);':'';
  const html='<div class="pp-el pp-pic" data-spid="'+(n+10)+'" style="position:absolute;left:'+
    (50+(n%3)*190)+'px;top:'+(30+Math.floor(n/3)*112)+'px;'+rot+'">'+
    '<svg class="pp-geom" width="160" height="90" viewBox="0 0 160 90" overflow="visible"><defs>'+
    filter+defs+'</defs><g id="geo'+n+'">'+body+line+'</g></svg></div>';
  return mode==='group'?'<div class="pp-group" style="position:absolute;inset:0;transform:translate(4px,8px)">'+html+'</div>':html;
}

async function capture(dir,srgb,control,ref){
  const file=path.join(dir,'group.deckstage');
  const p=project('picture',['A']);
  const text='<div class="pp-el" data-spid="99" style="position:absolute;left:480px;top:296px">文字与细线</div>';
  p.scenes.A.width=640;p.scenes.A.height=360;
  p.scenes.A.html='<section class="pp-slide" style="background:#faf8ee">'+
    modes.map((m,i)=>picture(m,i,control)).join('')+text+'</section>';
  fs.writeFileSync(file,JSON.stringify(p),{flag:'wx'});
  return isolated(dir,srgb,async ui=>{
    const page=await present(ui,file);
    const pics=page.locator('[data-slide-slot=incoming] .pp-pic');
    assert.equal(await pics.count(),8);
    const nodes=await pics.evaluateAll(async pics=>Promise.all(pics.map(async el=>{
      const image=el.querySelector('image');
      await image.decode();
      return {pattern:!!image.closest('pattern'),opacity:image.getAttribute('opacity'),width:image.getAttribute('width'),
        line:!!el.querySelector('path[stroke="#9f1c21"]'),filter:!!el.querySelector('filter')};
    })));
    log('复合图元',{dir,control,nodes});
    assert.deepEqual(nodes.map(n=>n.pattern),[false,false,false,false,false,true,true,true]);
    assert.ok(nodes.every(n=>n.opacity==='0.72')&&nodes[1].width==='240'&&nodes[4].line&&nodes[7].filter);
    assert.equal(await page.getByText('文字与细线').count(),1);
    return grab(ui,page,path.join(dir,'page'),ref,[640,360]);
  });
}

for(const srgb of [false,true]) for(let trial=1;trial<=3;trial++){
  const label=(srgb?'srgb':'native')+'-'+trial;
  test('D08 裁剪透明旋转分组和原描边 '+label,async()=>{
    const expected=await capture(directory(label+'-direct'),srgb,true,null);
    const actual=await capture(directory(label),srgb,false,expected.name);
    assert.equal(actual.diff.different,0);
  });
}
