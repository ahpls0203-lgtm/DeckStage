import path from 'node:path';
import { visitSlideXml } from '@deckstage/assets';
import { parseXml } from '../vendor/pptx2html/src/util/xml.js';

// 旧版只记录 show="0"。按演示文稿关系核实真实页序，不能从 slideN 文件名推断。
export async function readSlideVisibility(file: string) {
  const parts = new Map<string,boolean>();
  const links = new Map<string,string>();
  const slides: {id:string; rid:string}[] = [];
  await visitSlideXml(file,(part,xml)=>{
    const node = parseXml(xml);
    if (part === 'ppt/presentation.xml') {
      for (const s of node.child('p:sldIdLst')?.all('p:sldId') ?? []) {
        slides.push({id:s.attrs.id, rid:s.attrs['r:id']});
      }
    } else if (part === 'ppt/_rels/presentation.xml.rels') {
      for (const r of node.children) {
        if (!r.attrs.Type?.endsWith('/slide') || r.attrs.TargetMode === 'External') continue;
        links.set(r.attrs.Id,path.posix.resolve('/ppt',decodeURI(r.attrs.Target)).slice(1));
      }
    } else if (node.name === 'p:sld') {
      if (parts.has(part)) throw Error('原稿含同名页面，无法核实隐藏状态。');
      parts.set(part,node.bool('show',true));
    }
  });
  return slides.map(s=>({id:s.id,visible:parts.get(links.get(s.rid) ?? '')}));
}
