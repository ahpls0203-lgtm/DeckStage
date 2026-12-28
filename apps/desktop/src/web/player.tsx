/// <reference types="vite/client" />
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { PlaybackEngine } from '@deckstage/playback';
import { AudienceStage } from '@deckstage/ui';
import { mediaBindingValid, webMediaSources, type DeckProject } from '@deckstage/project';
import tokens from '../../../../packages/ui/src/styles/tokens.css?inline';
import surfaces from '../../../../packages/ui/src/styles/surfaces.css?inline';
import components from '../../../../packages/ui/src/styles/components.css?inline';

declare global {
  interface Window {
    __DECKSTAGE_DATA__?: DeckProject & { assets: Record<string, string> };
  }
}

const start = document.querySelector<HTMLButtonElement>('#start')!;
const note = document.querySelector<HTMLElement>('#hint')!;
const styles = document.createElement('style');
styles.textContent = tokens + surfaces + components;
document.head.append(styles);

function prepare() {
  const data = window.__DECKSTAGE_DATA__;
  if (!data?.mainOrder.length || !data.assets) throw Error('缺少放映内容，请将整个目录解压后重新打开。');
  const urls = new Map<string, string>();
  for (const [key,url] of Object.entries(data.assets)) {
    if (!/^[a-f0-9]{64}\.[a-z0-9]+$/.test(key) ||
        (url !== './assets/'+key && !/^data:(image|audio)\/[\w.+-]+;base64,/.test(url))) throw Error('素材地址不属于本次交付。');
    urls.set(url,key);
  }
  // 单文件只保存每份原流一次。目录版直接保留相对路径，不读取 file 协议的 JSON。
  const expand = (text:string) => text.replace(/\.\/assets\/([a-f0-9]{64}\.[a-z0-9]+)/g, (_,id) => {
    if (!data.assets[id]) throw Error('放映清单缺少素材。');
    return data.assets[id];
  });
  for (const scene of Object.values(data.scenes)) {
    scene.html = expand(scene.html);
    scene.css = expand(scene.css);
    if (scene.playerSlideData) scene.playerSlideData = JSON.parse(expand(JSON.stringify(scene.playerSlideData)));
    for (const slot of scene.mediaSlots) if (slot.posterUrl) slot.posterUrl = expand(slot.posterUrl);
    Object.assign(scene, { [webMediaSources]: urls });
    if (!mediaBindingValid(scene)) throw Error(scene.title+'的音视频与图元不匹配，请重新导出。');
  }
  for (const [id,css] of Object.entries(data.sourceStyles ?? {})) data.sourceStyles![id] = expand(css);
  return data;
}

try {
  const project = prepare();
  const root = createRoot(document.getElementById('root')!);
  const engine = new PlaybackEngine(project);
  const dispatch = engine.dispatch.bind(engine);
  const exit = () => { if (document.fullscreenElement) void document.exitFullscreen(); };
  start.disabled = false;
  note.textContent = '↑ ↓ 翻页　·　H 显示热区　·　Esc 退出全屏';
  start.addEventListener('click', () => {
    // 同一个可信点击里同步挂载放映和请求全屏，不等待权限回调或异步数据。
    document.getElementById('cover')!.remove();
    flushSync(() => engine.subscribe(state => root.render(
      <AudienceStage project={project} state={state} dispatch={dispatch} onEscapeAtRoot={exit} />
    )));
    document.documentElement.requestFullscreen?.().catch(() => {
      const retry = document.createElement('button');
      retry.textContent = '进入全屏';
      retry.className = 'ds-btn';
      retry.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:1000';
      retry.onclick = () => void document.documentElement.requestFullscreen().then(() => retry.remove());
      document.body.append(retry);
    });
  }, {once:true});
  window.addEventListener('pagehide', () => { root.unmount(); engine.destroy(); }, {once:true});
} catch (err) {
  note.textContent = err instanceof Error ? err.message : '放映内容无法加载。';
}
