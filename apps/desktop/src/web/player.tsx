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
// 浏览器拒绝全屏后仍可手动重试。定格、黑屏、待核准或确认结束时均不可露出入口。
styles.textContent = tokens + surfaces + components + `
  #web-fullscreen { display:none; position:fixed; bottom:12px; right:12px; z-index:1000 }
  #root:has(> [data-stage-output="live"] > [data-stage-view="active"]:not([inert])) ~ #web-fullscreen {
    display:inline-flex;
  }
`;
document.head.append(styles);

class WebContentError extends Error {}

function prepare() {
  const data = window.__DECKSTAGE_DATA__;
  if (!data?.mainOrder?.length || !data.assets || !data.scenes?.[data.homeSceneId ?? data.mainOrder[0]] ||
      data.mainOrder.some(id => !data.scenes[id])) {
    throw new WebContentError('缺少放映内容，请将整个目录解压后重新打开。');
  }
  const urls = new Map<string, string>();
  for (const [key,url] of Object.entries(data.assets)) {
    if (!/^[a-f0-9]{64}\.[a-z0-9]+$/.test(key) ||
        (url !== './assets/'+key && !/^data:(image|audio)\/[\w.+-]+;base64,/.test(url))) throw new WebContentError('素材地址不属于本次交付。');
    urls.set(url,key);
  }
  // 单文件只保存每份原流一次。目录版直接保留相对路径，不读取 file 协议的 JSON。
  const expand = (text:string) => text.replace(/\.\/assets\/([a-f0-9]{64}\.[a-z0-9]+)/g, (_,id) => {
    if (!data.assets[id]) throw new WebContentError('放映清单缺少素材。');
    return data.assets[id];
  });
  for (const scene of Object.values(data.scenes)) {
    scene.html = expand(scene.html);
    scene.css = expand(scene.css);
    if (scene.playerSlideData) scene.playerSlideData = JSON.parse(expand(JSON.stringify(scene.playerSlideData)));
    for (const slot of scene.mediaSlots) if (slot.posterUrl) slot.posterUrl = expand(slot.posterUrl);
    Object.assign(scene, { [webMediaSources]: urls });
    if (!mediaBindingValid(scene)) throw new WebContentError('音视频与页面不匹配，请重新导出。');
  }
  for (const [id,css] of Object.entries(data.sourceStyles ?? {})) data.sourceStyles![id] = expand(css);
  return data;
}

try {
  const project = prepare();
  const cover = document.getElementById('cover')!;
  const viewer = document.getElementById('root')!;
  let close: (() => void) | undefined;
  start.disabled = false;
  start.setAttribute('aria-describedby', note.id);
  note.removeAttribute('role');
  note.replaceChildren();
  for (const [key, label] of [['方向键 / 翻页笔', '翻页'], ['F', '定格或继续'], ['B', '黑屏或撤黑'],
      ['H', '显示热区'], ['Ctrl+Shift+Q', '结束']]) {
    const item = document.createElement('span');
    const shortcut = document.createElement('kbd');
    shortcut.textContent = key;
    item.append(shortcut, label);
    note.append(item);
  }
  // 键盘确认结束后焦点回到封面，持续按住回车不能原地重开一场。
  start.addEventListener('keydown', event => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  });
  start.addEventListener('click', () => {
    if (close) return;
    const root = createRoot(viewer);
    const engine = new PlaybackEngine(project, { requireStageAck: true });
    let retry: HTMLButtonElement | undefined;
    const exit = () => {
      if (close !== exit) return;
      close = undefined;
      // 关闭本轮播放和定时器，再退全屏。再次进入需新的明确点击。
      engine.destroy();
      root.unmount();
      viewer.removeAttribute('aria-busy');
      retry?.remove();
      document.body.append(cover);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      start.focus({ preventScroll: true });
    };
    close = exit;
    // 同一个可信点击里同步挂载放映和请求全屏，不等待权限回调或异步数据。
    cover.remove();
    flushSync(() => engine.subscribe(state => {
      const busy = String(Boolean(state.live?.pending || state.live?.closingForNavigation));
      if (viewer.getAttribute('aria-busy') !== busy) viewer.setAttribute('aria-busy', busy);
      root.render(
        <AudienceStage project={project} state={state} dispatch={command => engine.dispatch({
          epoch: state.live?.epoch, instanceId: state.live?.instanceId, ...command,
        })} onConfirmEnd={exit} />
      );
    }));
    const enter = async () => {
      if (!document.documentElement.requestFullscreen || close !== exit) return;
      try {
        await document.documentElement.requestFullscreen();
        // 用户可能在权限返回前已收场。下一场已启动时不可再退出它的全屏。
        if (!close && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        retry?.remove();
      } catch {
        if (close !== exit || retry) return;
        retry = document.createElement('button');
        retry.id = 'web-fullscreen';
        retry.className = 'ds-btn';
        retry.textContent = '进入全屏';
        retry.onclick = enter;
        document.body.append(retry);
      }
    };
    void enter();
  });
  window.addEventListener('pagehide', () => close?.());
} catch (err) {
  // 观众屏不显示解析异常、文件内容或系统路径。
  note.textContent = err instanceof WebContentError ? err.message : '放映内容不完整，请核对文件后重新打开。';
}
