import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import { deckStageIcon } from '../../../packages/ui/src/brand.ts';

// 维护矢量稿时才需运行。正常构建与打包仅复制入库的 PNG 和多尺寸 ICO。
const out = new URL('../brand/',import.meta.url);
const browser = await chromium.launch({channel:'chrome',headless:true,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND','--mute-audio']});
try {
  const page = await browser.newPage({offline:true});
  const sizes=[16,20,24,32,40,48,64,96,128,256];
  const pngs=await page.evaluate(async ({src,sizes})=>{
    const img=new Image(2048,2048);
    img.src=src;
    await img.decode();
    // 整张母图逐级缩小，保留玻璃亮边和透明外轮廓。
    const draw=(source,n)=>{
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=n;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.imageSmoothingEnabled=true;
      ctx.imageSmoothingQuality='high';
      ctx.drawImage(source,0,0,n,n);
      return canvas;
    };
    const master=draw(img,2048);
    return [...sizes,master.width].map(n=>{
      let frame=master;
      while (frame.width>=4*n) frame=draw(frame,frame.width/2);
      if (frame.width!==n) frame=draw(frame,n);
      return frame.toDataURL().split(',')[1];
    });
  },{src:deckStageIcon,sizes});
  await fs.mkdir(out,{recursive:true});
  await fs.writeFile(new URL('deckstage.png',out),Buffer.from(pngs.pop(),'base64'));
  const header=Buffer.alloc(6+16*sizes.length);
  header.writeUInt16LE(1,2);
  header.writeUInt16LE(sizes.length,4);
  let offset=header.length;
  const frames=pngs.map((base64,i)=>{
    const png=Buffer.from(base64,'base64'),p=6+i*16;
    header[p]=header[p+1]=sizes[i]%256;
    header.writeUInt16LE(1,p+4);
    header.writeUInt16LE(32,p+6);
    header.writeUInt32LE(png.length,p+8);
    header.writeUInt32LE(offset,p+12);
    offset+=png.length;
    return png;
  });
  await fs.writeFile(new URL('deckstage.ico',out),Buffer.concat([header,...frames]));
} finally { await browser.close(); }
