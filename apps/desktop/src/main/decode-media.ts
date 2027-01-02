import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { LocalAssetServer, MediaToolQueue } from '@deckstage/assets';
import { deliveryReferences, type AssetEntry, type DeckProject, type SourceRevision } from '@deckstage/project';
import { decodePage, type DecodeRequest, type DecodeResult } from './decode-page.js';
import { createHash, randomUUID } from 'node:crypto';

interface Stream {
  source: SourceRevision;
  asset: AssetEntry;
  optimized: boolean;
  mime: string;
  key: string;
}

// 只创建无窗口、无预加载脚本的检查页。此函数也供命令行直调发布时的独立 Electron 进程使用。
async function runView<T>(electron: typeof import('electron'), file: string, scripts: string[], signal?: AbortSignal) {
  const view = new electron.WebContentsView({
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true,
      backgroundThrottling: false, partition: 'deckstage-decode' },
  });
  const contents = view.webContents;
  contents.setAudioMuted(true);
  try {
    await contents.loadFile(file);
    const output: T[] = [];
    for (const code of scripts) {
      signal?.throwIfAborted();
      let cancel: () => void = () => {};
      try {
        const check = contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
        const aborted = new Promise<never>((_resolve, reject) => {
          cancel = () => reject(Error('已取消媒体检查'));
          signal?.addEventListener('abort', cancel, { once: true });
        });
        output.push(await Promise.race([check, aborted]));
      } finally { signal?.removeEventListener('abort', cancel); }
    }
    return output;
  } finally {
    if (!contents.isDestroyed()) contents.close();
  }
}

async function probe(folder: string, requests: DecodeRequest[], signal?: AbortSignal) {
  const scripts = requests.map(input => '(' + decodePage.toString() + ')(' + JSON.stringify(input) + ')');
  return runChecks(folder, scripts, signal);
}

export async function runChecks<T = DecodeResult>(folder: string, scripts: string[], signal?: AbortSignal) {
  const file = path.join(folder, 'check.html');
  await fs.writeFile(file, `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src http://127.0.0.1:*; img-src blob:; media-src http://127.0.0.1:*">`, { flag: 'wx' });
  return runPage<T>(folder,file,scripts,signal);
}

export async function runPage<T>(folder:string, file:string, scripts:string[], signal?:AbortSignal) {
  const load = createRequire(__filename);
  if (process.versions.electron) return runView<T>(load('electron'), file, scripts, signal);

  // 纯 Node 工程工具没有 Chromium 上下文，使用桌面包自己的 Electron，不能退化为假探针。
  const desktop = createRequire(path.resolve('apps/desktop/package.json'));
  const executable: string = desktop('electron');
  const entry = path.join(folder, 'probe.cjs');
  const profile = path.join(folder, 'profile');
  await fs.mkdir(profile);
  await fs.writeFile(path.join(folder, 'requests.json'), JSON.stringify(scripts), { flag: 'wx' });
  await fs.writeFile(entry, `
    const electron = require('electron'), fs = require('node:fs'), {app} = electron;
    if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
    app.on('browser-window-created', () => app.exit(81));
    app.setPath('userData', __dirname + '/profile');
    app.setPath('sessionData', __dirname + '/profile');
    app.setPath('crashDumps', __dirname);
    app.setAppLogsPath(__dirname + '/logs');
    app.whenReady().then(async () => {
      const scripts = JSON.parse(fs.readFileSync(__dirname + '/requests.json', 'utf8'));
      const data = await (${runView.toString()})(electron, ${JSON.stringify(file)}, scripts);
      fs.writeFileSync(__dirname + '/results.json', JSON.stringify(data), {flag:'wx'});
      app.exit(0);
    }).catch(() => app.exit(82));
  `, { flag: 'wx' });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: folder, TMPDIR: folder };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const call = promisify(execFile)(executable, [entry, '--user-data-dir=' + profile,
    '--disable-background-networking', '--mute-audio'], { env, cwd: folder, windowsHide: true, signal });
  try {
    await call;
  } finally {
    // 工程工具以逐行 JSON 采集回执，保留成功与异常退出的原始状态。
    console.info(JSON.stringify({ event: '离线媒体检查进程退出', pid: call.child.pid,
      code: call.child.exitCode, signal: call.child.signalCode }));
  }
  return JSON.parse(await fs.readFile(path.join(folder, 'results.json'), 'utf8')) as T[];
}

async function decode(streams: Stream[], signal?: AbortSignal) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'deckstage-check-'));
  const hashes = new Map<string, string>();
  const server = new LocalAssetServer(folder, (id, hash) => hashes.set(id, hash));
  try {
    await server.start();
    const requests: DecodeRequest[] = [];
    const requested: number[] = [];
    const output = new Array<DecodeResult>(streams.length);
    for (const [i, { source, asset, optimized, mime }] of streams.entries()) {
      signal?.throwIfAborted();
      const assetId = String(i);
      const size = optimized ? (await fs.stat(asset.optimizedFilePath!)).size : asset.uncompressedSize;
      server.registerAssets(source.originalPath, { [assetId]: { ...asset, assetId, mimeType: mime,
        optimizedFilePath: optimized ? asset.optimizedFilePath : undefined } });
      try {
        await server.prepareForDecode(assetId, signal);
      } catch {
        signal?.throwIfAborted();
        output[i] = { video: 0, audio: 0, pictures: 0, error: '待检媒体解压或原流校验失败' };
        continue;
      }
      requested.push(i);
      requests.push({ url: server.getMediaUrl(assetId), mime, size });
    }
    signal?.throwIfAborted();
    if (!requests.length) return output;
    const results = await probe(folder, requests, signal);
    if (results.length !== requests.length) throw Error('原生解码结果缺项');
    results.forEach((result, index) => {
      const i = requested[index];
      const { asset, optimized } = streams[i];
      const expected = optimized ? asset.optimizedSha256 : asset.sha256;
      // 视频走 Range 抽验。原流与完整 ZIP 在进入检查页前已逐字节校验，图片另核 HTTP 全件。
      output[i] = !streams[i].mime.startsWith('image/') || hashes.get(String(i)) === expected
        ? result : { ...result, error: '检查时实际读取的媒体与原流不一致' };
    });
    return output;
  } finally {
    await server.stop();
    await fs.rm(folder, { recursive: true, force: true });
  }
}

// 版本、运行平台、类型和原流 SHA-256 共同标识一次成功的原生抽验。只落盘小型结果。
function cacheFile(key: string) {
  const load = createRequire(__filename);
  const runtime = process.versions.electron ?? createRequire(path.resolve('apps/desktop/package.json'))('electron/package.json').version;
  const home = process.versions.electron ? load('electron').app.getPath('userData') : os.tmpdir();
  const name = createHash('sha256').update(['native-v1', process.platform, process.arch, os.release(), runtime, key].join('/')).digest('hex');
  return path.join(home, 'deckstage-media-checks', name + '.json');
}

async function cached(stream: Stream): Promise<DecodeResult | undefined> {
  try {
    const { key, result } = JSON.parse(await fs.readFile(cacheFile(stream.key), 'utf8'));
    if (key !== stream.key || result?.error || ![result.video, result.audio, result.pictures]
      .every(n => Number.isSafeInteger(n) && n >= 0)) return;
    if (stream.mime.startsWith('video/') ? result.video !== 3 || !result.width || !result.height
      : stream.mime.startsWith('image/') ? !result.pictures : result.audio !== 3) return;
    return result;
  } catch { return; }
}

async function store(key: string, result: DecodeResult) {
  const file = cacheFile(key);
  const temp = file + '.' + randomUUID();
  try {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(temp, JSON.stringify({ key, result }), { flag: 'wx', mode: 0o600 });
    await fs.rename(temp, file);
  } catch {
    await fs.rm(temp, { force: true }).catch(() => {});
    console.warn('媒体检查结果未能写入缓存，下次发布将重新检查。');
  }
}

// 旧工程没有生成时的双摘要与尺寸记录，只对已选副本补核原流。原稿始终先做完整索引校验。
export async function verifyVideoCopy(source: SourceRevision, asset: AssetEntry) {
  const proof = asset.optimizedProof;
  if (!asset.optimizedFilePath || !asset.sha256 || !asset.optimizedSha256) throw Error('副本未绑定');
  if (proof) {
    if (proof.source !== asset.sha256 || proof.copy !== asset.optimizedSha256) throw Error('副本与原稿不匹配');
    return;
  }
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'deckstage-verify-'));
  const server = new LocalAssetServer(folder);
  try {
    await server.start();
    server.registerAssets(source.originalPath, { [asset.assetId]:asset });
    const tools = new MediaToolQueue();
    const src = await tools.probeMedia(server.getOriginalMediaUrl(asset.assetId));
    const mp4 = await tools.probeMedia(asset.optimizedFilePath);
    if (!src.width || !src.height || mp4.width !== src.width || mp4.height !== src.height ||
        mp4.videoCodec !== 'h264' || !mp4.container.split(',').includes('mp4') ||
        mp4.audioTracks !== src.audioTracks) throw Error('副本的尺寸、编码或声轨无法核实');
    asset.optimizedProof = {source:asset.sha256,copy:asset.optimizedSha256,width:src.width,height:src.height,
      audioTracks:src.audioTracks,videoCodec:'h264'};
  } finally {
    await server.stop();
    await fs.rm(folder,{recursive:true,force:true});
  }
}

let pending = Promise.resolve();
export async function inspectStreams(project: DeckProject, sources: DeckProject['sources'], signal?: AbortSignal) {
  const streams: Stream[] = [];
  for (const source of Object.values(sources)) {
    const ids = new Set(Object.values(project.scenes).filter(scene => scene.sourceId === source.sourceId)
      .flatMap(scene => deliveryReferences(scene, project.sourceStyles?.[source.sourceId]).map(r => r.assetId)));
    for (const assetId of ids) {
      const asset = source.assets[assetId];
      if (!asset?.uncompressedSize || !asset.sha256) continue;
      // 不要求原生播放器能解码已完成选用与双流核验的旧格式，仍须抽验实际交付的 MP4。
      const converted = asset.optimizedFilePath && asset.optimizedProof && /\.(wmv|avi|asf)$/i.test(asset.partPath);
      if (!converted) streams.push({ source, asset, optimized: false, mime: asset.mimeType, key: asset.mimeType + ':' + asset.sha256 });
      if (asset.optimizedFilePath && asset.optimizedSha256) streams.push({
        source, asset, optimized: true, mime: 'video/mp4', key: 'video/mp4:' + asset.optimizedSha256,
      });
    }
  }
  const results = new Map<string, DecodeResult>();
  const fresh = new Map<string, DecodeResult>();
  pending = pending.then(async () => {
    signal?.throwIfAborted();
    const jobs: Stream[] = [];
    for (const s of new Map(streams.map(it => [it.key, it])).values()) {
      signal?.throwIfAborted();
      const prior = await cached(s);
      if (prior) results.set(s.key, prior);
      else jobs.push(s);
    }
    if (!jobs.length) return;
    const output = await decode(jobs, signal);
    if (output.length !== jobs.length) throw Error('解码结果缺项');
    for (const [i, result] of output.entries()) {
      const key = jobs[i].key;
      if (result.error || result.video || result.pictures || result.audio) results.set(key, result);
      if (!result.error && results.has(key)) fresh.set(key, result);
    }
  }).catch(() => { /* 未取得解码证据的成员逐一阻断，下一次可重试。 */ });
  await pending;
  signal?.throwIfAborted();
  const issues = [];
  for (const stream of streams) {
    const { source, asset, key, optimized } = stream;
    const result = results.get(key);
    let reason = result ? result.error : '未能完成媒体解码检查，请检查文件与可用空间后重试';
    const original = results.get(asset.mimeType + ':' + asset.sha256);
    const proof = asset.optimizedProof;
    if (!reason && optimized && proof && (result?.width !== proof.width || result?.height !== proof.height))
      reason = '优化副本与生成时的尺寸不符';
    if (!reason && optimized && proof?.audioTracks && !result?.audio) reason = '优化副本缺少原声轨';
    if (!reason && optimized && original?.audio && !result?.audio) reason = '优化副本缺少原声轨';
    if (!reason && optimized && original && (result?.width !== original.width || result?.height !== original.height))
      reason = '优化副本画面尺寸与原流不一致';
    if (reason) issues.push({ source, asset, message: (optimized ? '优化副本 · ' : '') + reason + '。请核对原稿或重新关联。' });
  }
  // 只有调用方在末次文件身份复核后才能提交本次结果，排队中的检查也看不到未提交记录。
  return { issues, async commit() {
    if (!issues.length) for (const [key, result] of fresh) await store(key, result);
  } };
}
