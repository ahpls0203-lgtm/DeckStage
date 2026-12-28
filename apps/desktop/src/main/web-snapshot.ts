import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readSlideVisibility } from '@deckstage/pptx';
import {
  DeckProjectSchema, getPopupItemPages, resolveSceneCss, requiredFonts,
  mediaAssetId, type DeckProject, type PopupItem,
} from '@deckstage/project';
import { runChecks } from './decode-media.js';

// 浏览器交付物只有播放数据。仅从已选入口往下走，隐藏目标不能使它的下钻组重新进入清单。
export async function webSnapshot(input: DeckProject) {
  const p = DeckProjectSchema.parse({...input,popupGroups:Object.fromEntries(Object.entries(input.popupGroups).map(
    ([key,g])=>[key,{...g,items:g.items.map(it=>({...it,sceneId:it.sceneId ?? it.pages?.[0]?.sceneId ?? null}))}]))});
  const visibility = new Map<string,Awaited<ReturnType<typeof readSlideVisibility>>>();
  const hidden = new Set<string>();
  const queue = new Set<string>();
  const include = async (id: string) => {
    if (queue.has(id)) return true;
    if (hidden.has(id)) return false;
    const sc = p.scenes[id];
    if (!sc) throw Error('放映目标页面已丢失，请重新绑定。');
    const data = sc.playerSlideData as {hidden?:unknown; show?:unknown} | undefined;
    const marked = [data?.hidden, sc.hidden]
      .some(v => /^(true|1|on)$/i.test(String(v))) || /^(false|0|off)$/i.test(String(data?.show)) ||
      /<(?:section|div)\b[^>]*\bdata-hidden\s*=\s*["']?(?:1|true|on)\b/i.test(sc.html);
    if (marked) { hidden.add(id); return false; }
    const src = p.sources[sc.sourceId];
    if (src) {
      let order = visibility.get(src.sourceId);
      if (!order) {
        try { order = await readSlideVisibility(src.originalPath); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('源 PPTX 文件缺失，请重新关联。');
          throw Error('无法核实源稿隐藏页，请重新关联原稿。');
        }
        visibility.set(src.sourceId, order);
      }
      const page = sc.identity.slideId ? order.find(s=>s.id===sc.identity.slideId) : order[sc.identity.originalSlideNumber-1];
      if (page?.visible === undefined) throw Error('第 '+sc.identity.originalSlideNumber+' 页无法核实隐藏状态。');
      if (!page.visible) { hidden.add(id); return false; }
    }
    queue.add(id);
    return true;
  };
  const mainOrder:string[] = [];
  for (const id of p.mainOrder) if (await include(id)) mainOrder.push(id);
  const homeSceneId = p.homeSceneId && await include(p.homeSceneId) ? p.homeSceneId : mainOrder[0];
  if (!mainOrder.length) throw Error('主流程没有可分享的可见页。');
  const scenes:DeckProject['scenes'] = {}, sources:DeckProject['sources'] = {};
  const hotspots:DeckProject['hotspots'] = {}, popupGroups:DeckProject['popupGroups'] = {};
  for (const id of queue) {
    const sc = scenes[id] = p.scenes[id];
    if (p.sources[sc.sourceId]) sources[sc.sourceId] = p.sources[sc.sourceId];
    for (const hs of Object.values(p.hotspots)) {
      if (hs.disabled || hs.hostSceneId !== id) continue;
      if (hs.action.type === 'nav-goto' && !await include(hs.action.targetSceneId)) continue;
      if (hs.action.type === 'popup-group') {
        const group = p.popupGroups[hs.action.groupId];
        if (!group) throw Error('交互热区缺少弹窗组。');
        const items:PopupItem[] = [];
        for (const it of group.items) {
          const pages = [];
          for (const pg of getPopupItemPages(it)) {
            if (!p.scenes[pg.sceneId]) throw Error('窗口 '+it.itemId+' 缺少内页 '+pg.pageId+' 的来源，请重新绑定。');
            if (await include(pg.sceneId)) pages.push(pg);
          }
          if (pages.length) items.push({...it, sceneId:pages[0].sceneId, pages});
        }
        if (!items.length) continue;
        for (const it of items) {
          it.replaceItemIds = it.replaceItemIds.filter(key=>items.some(i=>i.itemId===key));
          if (it.cue.type === 'afterDelay' && it.cue.base === 'prevItem' &&
              !items.some(i=>i.itemId===it.cue.baseItemId)) throw Error('弹窗依赖未分享的前窗，请调整出场顺序。');
        }
        popupGroups[group.groupId] = {...group,items};
      }
      hotspots[hs.hotspotId] = hs;
    }
  }
  return { project:{...p,scenes,sources,hotspots,popupGroups,mainOrder,homeSceneId,recoverySnapshot:undefined}, hidden:hidden.size };
}

interface PageContent { html:string; css:string; fonts:string[] }
type CleanPage = {html:string; css:string; error?:string};

// 在已有的隔离 Chromium 中使用惰性模板和 CSSOM。这里不挂载幻灯片，也不运行稿件内脚本。
function visibleContent({html,css,fonts}:PageContent):CleanPage {
  try {
    const doc = document.createElement('template');
    doc.innerHTML = html;
    const root = doc.content;
    const comments = document.createTreeWalker(root,NodeFilter.SHOW_COMMENT);
    const drop:Node[] = [];
    while (comments.nextNode()) drop.push(comments.currentNode);
    for (const n of drop) n.parentNode?.removeChild(n);
    if (root.querySelector('script,iframe,base,link,meta,object,embed,template,form,foreignObject')) throw Error('内容含不可离线运行的嵌入对象。');
    for (const el of root.querySelectorAll('*')) {
      if (el.matches('title,desc,metadata')) { el.remove(); continue; }
      for (const attr of [...el.attributes]) {
        const n = attr.name.toLowerCase(), v = attr.value;
        // 属性序列化会把双引号变成 &quot;，不要令实体成为媒体标识的一部分。
        if (n === 'style') attr.value = v.replace(/url\(\s*"((?:deckstage-media:\/\/|http:\/\/127\.0\.0\.1:)[^"]+)"\s*\)/gi,"url('$1')");
        if (/^on|^(srcdoc|srcset|ping|formaction|posterurl)$/i.test(n)) throw Error('页面含动态或外部引用。');
        if (/^(title|alt|aria-label|target|download)$/.test(n) ||
            (n.startsWith('data-') && !/^data-(bgfill|deftab|fh|field|fit|fit-min|fv|height|index|layer|media|number|para|ph|rot|spid|tabs|trim-end|trim-start|warp|width)$/.test(n))) {
          el.removeAttributeNode(attr);
        } else if (/^(href|xlink:href)$/i.test(n) && el.localName === 'a') {
          el.removeAttributeNode(attr);
        } else if (/^(src|href|xlink:href|poster)$/.test(n) && v && !/^(#|deckstage-media:\/\/|data:(image|audio|video)\/)/i.test(v)) {
          throw Error('存在无法独立交付的媒体地址。');
        }
      }
    }
    const families = new Set(fonts.map(name=>name.toLowerCase()));
    for (const span of root.querySelectorAll<HTMLElement>('[style*="font-family"]')) {
      for (const name of span.style.fontFamily.split(',')) families.add(name.replace(/["']/g,'').trim().toLowerCase());
    }
    const cleanStyle = (text:string) => {
      if (/@import\b|<\/style/i.test(text)) throw Error('样式含外部依赖。');
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      const rules = (list:CSSRuleList):string => Array.from(list).map(rule=>{
        if (rule instanceof CSSFontFaceRule) {
          const face = rule.style.fontFamily.replace(/["']/g,'').trim();
          if (!families.has(face.toLowerCase())) return '';
          // CSSOM 会重写空格和 URL 引号。按桌面 embeddedFaces 识别的格式还原，并保留字库原流。
          const raw = rule.style.getPropertyValue('src').match(/data:font\/(?:ttf|otf|woff2?);base64,[A-Za-z0-9+/=]+/i)?.[0];
          if (!raw || /[{}\\]/.test(face)) throw Error('字体来源无法独立核实。');
          return '@font-face{font-family:"'+face+'";src:url('+raw+');font-weight:'+
            (rule.style.fontWeight || 'normal')+';font-style:'+(rule.style.fontStyle || 'normal')+';}';
        }
        if (rule instanceof CSSStyleRule) {
          const selector = rule.selectorText.replace(/::[\w-]+|:(?:hover|active|focus-visible|focus)|\.pp-(?:paused|playing)\b/g,'');
          if (!/:host/.test(selector) && !root.querySelector(selector)) return '';
        }
        if (rule instanceof CSSGroupingRule) return rule.cssText.split('{')[0]+'{'+rules(rule.cssRules)+'}';
        return rule.cssText;
      }).join('\n');
      return rules(sheet.cssRules);
    };
    for (const el of root.querySelectorAll('style')) el.textContent = cleanStyle(el.textContent ?? '');
    return {html:doc.innerHTML,css:cleanStyle(css)};
  } catch (e) {
    return {html:'',css:'',error:String(e)};
  }
}

// 只保留运行时实际读取的计时字段，备注、作者、来源路径和任意扩展对象不进入网页。
const timingKeys = new Set(('main triggers hidden steps auto delay behaviours dur type keys attrs spid cmd begin iterate vol mute media sound '+
  'evt repeat repeatDur autoRev accel decel spd fill effect cls target additive chartEl chars calcmode valueType by from to tav tm val fmla '+
  'transition filter progress origin pathEditMode path rAng zoomContents clrSpc dir cmdType wrappers abs pct base backwards rgb hsl r g b a x y color lvl').split(' '));
function playbackFields(value:unknown):unknown {
  if (Array.isArray(value)) return value.map(playbackFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k])=>timingKeys.has(k)).map(([k,v])=>{
    if (k !== 'sound' || !v) return [k,playbackFields(v)];
    const {url,mime} = v;
    if (typeof url !== 'string' || !(mediaAssetId(url) || /^data:audio\/[\w.+-]+;base64,/.test(url)))
      throw Error('动画或转场包含未嵌入的声音。');
    return [k,{url,mime}];
  }));
}

export async function cleanWebContent(project:DeckProject) {
  const pages = Object.values(project.scenes);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'deckstage-pages-'));
  try {
    const scripts = pages.map(sc=>'('+visibleContent.toString()+')('+JSON.stringify({
      html:sc.html,css:resolveSceneCss(sc,project.sourceStyles),fonts:requiredFonts(sc),
    })+')');
    const results = await runChecks<CleanPage>(folder,scripts);
    for (const [i,sc] of pages.entries()) {
      const row = results[i];
      if (row.error) throw Error('第 '+sc.identity.originalSlideNumber+' 页'+row.error);
      const data = sc.playerSlideData as {timing?:unknown;mediaSounds?:unknown;transition?:unknown} | undefined;
      sc.playerSlideData = data ? {timing:playbackFields(data.timing),mediaSounds:playbackFields(data.mediaSounds),
        transition:playbackFields(data.transition)} : undefined;
      sc.html = row.html;
      sc.css = row.css;
    }
    project.sourceStyles = {};
  } finally { await fs.rm(folder,{recursive:true,force:true}); }
}
