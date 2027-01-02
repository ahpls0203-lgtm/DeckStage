import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { deckStageIcon } from '../../../../packages/ui/src/brand.js';
import { Script } from 'node:vm';
import { extractSingleEntryToFile, writeWebZip } from '@deckstage/assets';
import { deliveryReferences, runPreflightCheck, type DeckProject, type SlideScene, type AssetEntry } from '@deckstage/project';
import { fileDigest, requireDelivery, type FontProbe, type ConfirmFonts } from './delivery.js';
import { stageDelivery } from './offline-files.js';
import { cleanWebContent, webSnapshot } from './web-snapshot.js';

const limit = 8 * 1024 * 1024;
const entry = '开始放映.html', bundle = 'player-bundle.js', dataFile = 'deck-data.js';
const tooBig = '单文件实际体积超过 8 MiB，请导出离线网页目录或 ZIP。';
const marker = /(?:deckstage-media:\/\/|http:\/\/127\.0\.0\.1:\d+\/v\/[a-f0-9]+\/)([^"'\s<>)\\]+)/gi;
const caption = (sc:SlideScene) => '第 '+sc.identity.originalSlideNumber+' 页「'+sc.title+'」';

function startPage(data?:string, player?:string) {
  const inline = data !== undefined;
  const sources = inline ? "script-src 'unsafe-inline'; img-src data:; media-src data:" :
    "script-src 'self' file:; img-src 'self' data: file:; media-src 'self' file: data:";
  return [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; style-src \'unsafe-inline\'; font-src data:; '+sources+'">',
    '<link rel="icon" type="image/svg+xml" href="'+deckStageIcon+'">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>DeckStage · 离线放映</title>',
    '<style>body{margin:0;background:#09101e;color:white;font:16px system-ui,sans-serif}',
    '#cover{position:fixed;inset:0;display:grid;place-content:center;justify-items:center;background:radial-gradient(ellipse at top,#1f355c,transparent 70%),#080e1a;text-align:center}',
    '#cover b{font:600 15px system-ui;letter-spacing:.08em;color:#c8d8ee;margin-bottom:28px}',
    '#start{display:flex;gap:12px;align-items:center;padding:17px 32px;border:0;border-radius:14px;background:#f6f9ff;color:#132543;font:600 19px system-ui;cursor:pointer;box-shadow:0 9px 36px #050b2055}',
    '#start:before{content:"";border:8px solid transparent;border-left:13px solid #306ce4;border-right:0}#start:hover{background:#d9eaff}#start:focus-visible{outline:3px solid #83b3ff;outline-offset:5px}',
    '#hint{display:flex;flex-wrap:wrap;justify-content:center;gap:12px 20px;margin:30px 16px 0;color:#b3c3df;font-size:14px;line-height:1.5}',
    '#hint span{display:inline-flex;align-items:center;gap:6px}#hint kbd{font:500 13px system-ui;color:#e9f0ff;background:#edf4ff0a;border:1px solid #8fb1ed40;border-radius:5px;padding:2px 6px}',
    '@media(max-height:360px){#cover{align-content:start;overflow:auto;padding:12px 0}}',
    '</style></head><body><main id="root"></main>',
    '<section id="cover"><img alt="" width="56" height="56" src="'+deckStageIcon+'" style="margin-bottom:14px"><b>DeckStage</b><button type="button" id="start" disabled>点击开始全屏放映</button>',
    '<div id="hint" role="status">正在加载，请确保放映文件完整并已解压。</div></section>',
    inline ? '<script>'+data+'</script>\n<script>'+player+'</script>' :
      '<script src="./'+dataFile+'"></script><script src="./'+bundle+'"></script>',
    '</body></html>',
  ].join('\n');
}

function serialise(value:unknown) {
  const json = JSON.stringify(value).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  if (/(?:deckstage-media:|file:\/+|https?:\/\/(?:localhost|127\.0\.0\.1)|[a-z]:\\\\(?:Users|Documents)|\/(?:Users|home|Volumes|private\/var)\/)/i.test(json)) {
    throw Error('放映内容残留作者路径或未打包的引用，请核对页面。');
  }
  return 'window.__DECKSTAGE_DATA__='+json+';';
}

// 按呈现位置取资源。媒体清单只用于核对原图元，不能把未使用的库项变成分享内容。
function usedAssets(sc:SlideScene, assets:Record<string,AssetEntry>) {
  const refs = new Set(deliveryReferences({...sc,mediaReferences:[]}).map(ref=>ref.assetId));
  // 动画和转场提示音不一定有独立标签，仍须纳入相同的字节校验与原生试解码。
  for (const m of (JSON.stringify(sc.playerSlideData) ?? '').matchAll(marker)) {
    const assetId=decodeURIComponent(m[1]);
    if (!refs.has(assetId)) {
      (sc.mediaReferences ??= []).push({sourcePart:'放映时间线',relationshipId:'sound',role:'audio',
        objectId:'动画或转场',assetId,partPath:assets[assetId]?.partPath});
      refs.add(assetId);
    }
  }
  return refs;
}

function selectStreams(project:DeckProject) {
  const used = new Map<string,Set<string>>(), incompatible:string[] = [];
  for (const sc of Object.values(project.scenes)) {
    const assets = project.sources[sc.sourceId]?.assets ?? {};
    const ids = usedAssets(sc,assets);
    sc.mediaReferences = sc.mediaReferences?.filter(r=>!r.assetId || !assets[r.assetId] || ids.has(r.assetId));
    const keys = used.get(sc.sourceId) ?? new Set<string>();
    for (const id of ids) {
      keys.add(id);
      const asset = assets[id];
      if (!asset) continue;
      const ext = path.extname(asset.partPath).toLowerCase();
      if (!asset.optimizedFilePath && ['.wmv','.avi','.wma','.asf'].includes(ext)) {
        const owners = sc.mediaSlots.filter(s=>s.assetId===id).map(s=>s.objectId ?? s.slotId);
        incompatible.push(caption(sc)+' 图元 '+(owners.join('、') || '媒体')+' 的 '+ext.slice(1).toUpperCase()+' 不能保证在 Edge / Chrome 中播放，请换用兼容原稿或生成并选用同分辨率 H.264 视频副本。');
      }
    }
    used.set(sc.sourceId,keys);
  }
  if (incompatible.length) throw Error(incompatible.join('\n'));
  for (const src of Object.values(project.sources)) {
    src.assets = Object.fromEntries(Object.entries(src.assets).filter(([id])=>used.get(src.sourceId)?.has(id)));
  }
}

function assetName(asset:AssetEntry) {
  const ext = path.extname(asset.partPath).toLowerCase();
  if (!asset.sha256 || !/^\.[a-z0-9]+$/.test(ext) || !/^(image|audio|video)\/[\w.+-]+$/.test(asset.mimeType)) {
    throw Error('无法核实网页素材类型或原始字节。');
  }
  return asset.sha256+ext;
}

function playbackData(project:DeckProject, assets:Record<string,string>) {
  // 从播放契约逐项投影，完全省略工程名、作者、缓存、库索引、文件名、备注与恢复现场。
  const sources:Record<string,{assets:Record<string,unknown>}> = {};
  const scenes:Record<string,unknown> = {}, sourceStyles:Record<string,string> = {};
  const cssIds = new Map<string,string>();
  for (const sc of Object.values(project.scenes)) {
    const get = (id:string) => {
      const a = project.sources[sc.sourceId]?.assets[id];
      if (!a) throw Error(caption(sc)+'有未打包的媒体。');
      return assetName(a);
    };
    const rewrite = (text:string) => text.replace(marker,(_,id)=>'./assets/'+get(decodeURIComponent(id)));
    const css = rewrite(sc.css);
    const sourceId = cssIds.get(css) ?? 's'+cssIds.size;
    cssIds.set(css,sourceId);
    sourceStyles[sourceId]=css;
    const src = sources[sourceId] ??= {assets:{}};
    const mediaSlots = sc.mediaSlots.map(slot=>{
      const {slotId,objectId,layer,sourceSound,soundOverrides,kind,trimInMs,trimOutMs,loop,muted,volume,autoPlay}=slot;
      const mimeType=project.sources[sc.sourceId].assets[slot.assetId].mimeType;
      const assetId = get(slot.assetId);
      const partPath = './assets/'+assetId;
      src.assets[assetId]={assetId,partPath,uncompressedSize:project.sources[sc.sourceId].assets[slot.assetId].uncompressedSize};
      return {slotId,objectId,layer,sourceSound,soundOverrides,kind,mimeType,trimInMs,trimOutMs,loop,muted,volume,autoPlay,
        assetId,partPath,posterUrl:slot.posterUrl && rewrite(slot.posterUrl)};
    });
    const {sceneId,width,height,plate,mediaSound,transition}=sc;
    scenes[sceneId]={sceneId,sourceId,width,height,plate,mediaSound,transition,mediaSlots,
      title:'第 '+sc.identity.originalSlideNumber+' 页',html:rewrite(sc.html),css:'',
      playerSlideData:sc.playerSlideData && JSON.parse(rewrite(JSON.stringify(sc.playerSlideData)))};
  }
  const hotspots=Object.fromEntries(Object.values(project.hotspots).map(h=>[h.hotspotId,{
    hotspotId:h.hotspotId,hostSceneId:h.hostSceneId,action:h.action,rect:h.rect,autoPopupNavGroupId:h.autoPopupNavGroupId,
    label:h.action.type==='nav-prev'?'上一页':h.action.type==='nav-next'?'下一页':'点击交互',
  }]));
  const popupGroups=Object.fromEntries(Object.values(project.popupGroups).map(g=>[g.groupId,{
    groupId:g.groupId,hotspotId:g.hotspotId,items:g.items.map(({label,...it})=>({
      ...it,pages:it.pages?.map(({pageId,sceneId,mediaSound})=>({pageId,sceneId,mediaSound})),
    })),
  }]));
  return {mainOrder:project.mainOrder,homeSceneId:project.homeSceneId,mainTransition:project.mainTransition,
    scenes,sources,sourceStyles,hotspots,popupGroups,assets};
}

export async function publishWeb(input:DeckProject,target:string,format:'html'|'directory'|'zip',
  options:{fontProbe?:FontProbe;confirmFonts?:ConfirmFonts}) {
  const {project,hidden}=await webSnapshot(input);
  // 清理前先查可达页的原有绑定，防止删去失效关系、空图元或不合法样式后掩盖损坏。
  const faults = runPreflightCheck(project).diagnostics.filter(d => d.severity === 'error');
  if (faults.length) throw Error(faults.map(d=>d.message).join('\n'));
  await cleanWebContent(project);
  selectStreams(project);
  const verified=await requireDelivery(project,{...options,web:true});
  // 只在核实后的交付快照改写文件名、长度与 MIME。工程始终保留原稿的绑定。
  for (const src of Object.values(verified.sources)) for (const a of Object.values(src.assets)) {
    if (!a.optimizedFilePath) continue;
    if (!a.optimizedSha256 || !a.optimizedSize || !a.optimizedProof) throw Error('无法核实所选视频副本。');
    a.sha256=a.optimizedSha256;
    a.partPath=a.sha256+'.mp4';
    a.uncompressedSize=a.optimizedSize;
    a.mimeType='video/mp4';
  }
  const inline = format==='html';
  const dist = process.versions.electron ? path.resolve(__dirname,'..') :
    process.env.DS_VERIFY_DIST || path.resolve('apps/desktop/dist');
  const player = await fs.readFile(path.join(dist,'web',bundle),'utf8');
  if (!player.length || /<\/script\b/i.test(player)) throw Error('放映内核缺失或格式不正确，请重新构建。');
  new Script(player);
  return stageDelivery(target,format==='directory',async work=>{
    const assets:Record<string,string> = {};
    const folder=path.join(work,'assets');
    await fs.mkdir(folder);
    let sizeBytes=0;
    for (const src of Object.values(verified.sources)) for (const asset of Object.values(src.assets)) {
      const name=assetName(asset);
      if (assets[name]) continue;
      if (inline && asset.mimeType.startsWith('video/')) throw Error('包含视频素材，请使用离线网页目录或 ZIP。');
      if (inline && sizeBytes+asset.uncompressedSize>limit) throw Error(tooBig);
      const file=path.join(folder,name);
      if (asset.optimizedFilePath) await fs.copyFile(asset.optimizedFilePath,file,fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      else await extractSingleEntryToFile(src.originalPath,asset.partPath,file,asset.sha256);
      if ((await fs.stat(file)).size!==asset.uncompressedSize || await fileDigest(file)!==asset.sha256) throw Error(asset.optimizedFilePath?'优化副本复制校验失败，请重新核对。':'交付素材原流校验失败。');
      sizeBytes+=asset.uncompressedSize;
      assets[name]=inline?'data:'+asset.mimeType+';base64,'+(await fs.readFile(file)).toString('base64'):'./assets/'+name;
    }
    const payload=playbackData(verified,assets);
    const data=serialise(payload);
    const html=inline?startPage(data,player):startPage();
    if (inline && Buffer.byteLength(html)>limit) throw Error(tooBig);
    async function write(name:string,content:string) {
      const file=path.join(work,name);
      await fs.writeFile(file,content,{flag:'wx'});
      if (await fs.readFile(file,'utf8')!==content) throw Error('网页回读不完整。');
      return Buffer.byteLength(content);
    }
    if (inline) sizeBytes=await write('light.html',html);
    else {
      sizeBytes+=await write(entry,html);
      sizeBytes+=await write(bundle,player);
      sizeBytes+=await write(dataFile,data);
      if (format==='zip') {
        const out=path.join(work,'web.zip');
        await writeWebZip(work,[entry,bundle,dataFile,...Object.keys(assets).map(id=>'assets/'+id)],out);
        sizeBytes=(await fs.stat(out)).size;
      }
    }
    const pages=Object.keys(verified.scenes).length;
    const summary='网页放映共 '+pages+' 页，'+Object.keys(assets).length+' 份原始素材'+
      (hidden?'，已排除 '+hidden+' 个隐藏页面':'')+'。'+
      (inline?'双击 HTML 后点击开始。':(format==='zip'?'请完整解压，':'请保留整个目录，')+'双击「开始放映.html」。');
    return {outputPath:target,sizeBytes,summary};
  },format==='zip'?'web.zip':'light.html');
}
