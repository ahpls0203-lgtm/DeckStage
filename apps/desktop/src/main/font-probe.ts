import { WebContentsView, dialog } from 'electron';
import { embeddedFaces, textRuns, type DeckProject } from '@deckstage/project';
import type { ConfirmFonts, FontProbe, FontSubstitution } from './delivery.js';

type Run = ReturnType<typeof textRuns>[number] & { sceneId: string };
type Face = ReturnType<typeof embeddedFaces>[number];
type PlatformFont = { familyName: string; isCustomFont: boolean; glyphCount: number };

// 在独立空白文档中只放文本与内嵌字体。用 Chromium 实际绘制的字族检查缺字和混排。
async function drawRuns(runs: Run[], faces: Face[]) {
  await Promise.all(faces.map(async f => {
    try {
      const font = new FontFace(f.family, 'url(' + f.data + ')', { weight: f.weight, style: f.style });
      document.fonts.add(await font.load());
    } catch { /* 无效字库继续由原字体链排版，随后按实际字形提示。 */ }
  }));
  for (const run of runs) {
    const node = document.createElement('span');
    node.style.fontFamily = run.stack;
    node.style.fontWeight = run.weight;
    node.style.fontStyle = run.style;
    node.textContent = run.text;
    document.body.appendChild(node);
  }
  await document.fonts.ready;
  return document.body.offsetHeight;
}

async function inspectSource(project: DeckProject, id: string, scenes: DeckProject['scenes'][string][]) {
  const rows = new Map<string, Run>();
  for (const scene of scenes) {
    for (const run of textRuns(scene.html)) {
      const key = JSON.stringify([scene.sceneId, run.stack, run.weight, run.style]);
      const previous = rows.get(key);
      if (previous) previous.text += run.text;
      else rows.set(key, { ...run, sceneId: scene.sceneId });
    }
  }
  const runs = [...rows.values()];
  if (!runs.length) return [];
  const faces = embeddedFaces(project.sourceStyles?.[id] ?? scenes[0].css);
  const view = new WebContentsView({ webPreferences: {
    sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
  } });
  const wc = view.webContents;
  wc.setAudioMuted(true);
  const cdp = wc.debugger;
  try {
    await wc.loadURL('about:blank');
    cdp.attach();
    await cdp.sendCommand('DOM.enable');
    await cdp.sendCommand('CSS.enable');
    await wc.executeJavaScriptInIsolatedWorld(1001, [
      { code: '(' + drawRuns.toString() + ')(' + JSON.stringify(runs) + ',' + JSON.stringify(faces) + ')' },
    ]);
    const { root } = await cdp.sendCommand('DOM.getDocument');
    const { nodeIds } = await cdp.sendCommand('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'span' });
    if (nodeIds.length !== runs.length) throw Error('字体实测节点不完整');
    const changes: FontSubstitution[] = [];
    await Promise.all(runs.map(async (run, i) => {
      const { fonts }: { fonts: PlatformFont[] } = await cdp.sendCommand('CSS.getPlatformFontsForNode', { nodeId: nodeIds[i] });
      const fallback = fonts.filter(f => f.glyphCount && !f.isCustomFont &&
        f.familyName.toLowerCase() !== run.family.toLowerCase()).map(f => f.familyName);
      if (fallback.length || !fonts.length) changes.push({ sceneId: run.sceneId, family: run.family,
        fallback: fallback.join('、') || '无法确认实际字族' });
    }));
    return changes;
  } finally {
    if (cdp.isAttached()) cdp.detach();
    if (!wc.isDestroyed()) wc.close();
  }
}

export const probeFonts: FontProbe = async (names, project) => {
  const scenes = Object.values(project.scenes);
  const results: FontSubstitution[] = [];
  try {
    for (const id of new Set(scenes.map(scene => scene.sourceId))) {
      results.push(...await inspectSource(project, id, scenes.filter(scene => scene.sourceId === id)));
    }
    return results;
  } catch {
    // 实测接口不可用时必须明示未核实，不把系统兜底字体写成已经命中的字体。
    return names;
  }
};

export function confirmFonts(action: '放映' | '导出', owner?: Electron.BrowserWindow, publicOutput = false): ConfirmFonts {
  const accepted = new Set<string>();
  return async warnings => {
    const lines = [...new Set(warnings.map(d => d.message))].filter(m => !accepted.has(m));
    if (!lines.length) return true;
    const options: Electron.MessageBoxOptions = {
      type: 'warning', title: '确认字体回退', message: '部分文字可能改变字形、换行或位置，是否继续' + action + '？',
      detail: publicOutput
        ? '有 ' + lines.length + ' 项字体需要替代。请在彩排时核对原稿字体和版式。'
        : lines.join('\n'), buttons: ['取消', '确认并继续' + action], cancelId: 0, defaultId: 0, noLink: true,
    };
    const answer = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
    if (answer.response !== 1) return false;
    lines.forEach(line => accepted.add(line));
    return true;
  };
}
