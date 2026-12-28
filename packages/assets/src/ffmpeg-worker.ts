import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface MediaProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  container: string;
  videoCodec: string;
  audioCodec: string;
  hasAudio: boolean;
  audioTracks: number;
  bitrateBps: number;
  browserCompatible: boolean;
  warning?: string;
}

export interface OptimizeVideoResult {
  outputPath: string;
  originalSize: number;
  optimizedSize: number;
  probe: MediaProbeInfo;
}

function missingTool(name: string) {
  return Error('未找到 '+name+'。视频优化需要 FFmpeg，请安装包含 ffmpeg 和 ffprobe 的完整版本，将工具目录加入系统 PATH 后重启 DeckStage。无需安装即可原生放映或导出兼容的网页。');
}

function findBinary(name: 'ffmpeg' | 'ffprobe', bundledDir?: string): string {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  if (bundledDir) {
    const bundled = path.join(bundledDir, exe);
    if (fs.existsSync(bundled)) return bundled;
  }
  const commonPaths = [
    `/usr/local/bin/${exe}`,
    `/opt/homebrew/bin/${exe}`,
    `/usr/bin/${exe}`,
  ];
  for (const p of commonPaths) {
    if (fs.existsSync(p)) return p;
  }
  return exe;
}

/**
 * Single-concurrency queue for FFmpeg poster extraction & video optimization
 * so 150 videos never saturate disk I/O or GPU.
 */
export class MediaToolQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly ffmpegPath: string;
  private readonly ffprobePath: string;

  constructor(bundledBinDir?: string) {
    this.ffmpegPath = findBinary('ffmpeg', bundledBinDir);
    this.ffprobePath = findBinary('ffprobe', bundledBinDir);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.catch(() => undefined);
    return next;
  }

  async probeMedia(inputUrlOrPath: string): Promise<MediaProbeInfo> {
    return this.enqueue(() => this.probeDirect(inputUrlOrPath));
  }

  // 队列任务内部直接探测，不能再排到自己身后等待。
  private async probeDirect(inputUrlOrPath: string): Promise<MediaProbeInfo> {
    try {
      const { stdout } = await execFileAsync(
        this.ffprobePath,
        [
          '-v',
          'quiet',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          inputUrlOrPath,
        ],
        { timeout: 15000 }
      );
      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string; bit_rate?: string; format_name?: string };
        streams?: Array<{
          codec_type?: string;
          codec_name?: string;
          width?: number;
          height?: number;
        }>;
      };
      const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
      const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
      const videoCodec = vStream?.codec_name ?? '';
      const audioCodec = aStream?.codec_name ?? '';
      const supportedVideo = ['', 'h264', 'vp8', 'vp9', 'av1', 'hevc'].includes(videoCodec);
      const supportedAudio = ['', 'aac', 'mp3', 'opus', 'vorbis', 'pcm_s16le'].includes(audioCodec);
      const browserCompatible = supportedVideo && supportedAudio;

      return {
        container: parsed.format?.format_name ?? '',
        durationSec: Number(parsed.format?.duration ?? 0) || 0,
        width: vStream?.width ?? 0,
        height: vStream?.height ?? 0,
        videoCodec,
        audioCodec,
        hasAudio: Boolean(aStream),
        audioTracks: parsed.streams?.filter(s => s.codec_type === 'audio').length ?? 0,
        bitrateBps: Number(parsed.format?.bit_rate ?? 0) || 0,
        browserCompatible,
        warning: browserCompatible
          ? undefined
          : `编码 (${videoCodec || '无'}/${audioCodec || '无'}) 可能无法在内置播放器流畅解码，建议使用“按需优化视频”。`,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw missingTool('ffprobe');
      return {
        container: '', durationSec: 0,
        width: 0,
        height: 0,
        videoCodec: 'unknown',
        audioCodec: 'unknown',
        hasAudio: false,
        audioTracks: 0,
        bitrateBps: 0,
        browserCompatible: true,
      };
    }

  }

  async extractPoster(inputUrlOrPath: string, outputJpgPath: string): Promise<string | null> {
    if (fs.existsSync(outputJpgPath)) return outputJpgPath;
    return this.enqueue(async () => {
      if (fs.existsSync(outputJpgPath)) return outputJpgPath;
      await fsp.mkdir(path.dirname(outputJpgPath), { recursive: true });
      try {
        await execFileAsync(
          this.ffmpegPath,
          [
            '-y',
            '-ss',
            '0.5',
            '-i',
            inputUrlOrPath,
            '-frames:v',
            '1',
            '-vf',
            'scale=640:-2',
            '-q:v',
            '4',
            outputJpgPath,
          ],
          { timeout: 20000 }
        );
        return fs.existsSync(outputJpgPath) ? outputJpgPath : null;
      } catch {
        return null;
      }
    });
  }

  async optimizeVideoForPlayback(
    inputUrlOrPath: string,
    outputMp4Path: string,
    originalSize: number
  ): Promise<OptimizeVideoResult> {
    return this.enqueue(async () => {
      for (const [name, exe] of [['ffmpeg',this.ffmpegPath],['ffprobe',this.ffprobePath]]) {
        try { await execFileAsync(exe, ['-version'], { timeout: 5000, windowsHide: true }); }
        catch { throw missingTool(name); }
      }
      await fsp.mkdir(path.dirname(outputMp4Path), { recursive: true });
      const original = await this.probeDirect(inputUrlOrPath);
      if (!original.width || !original.height) throw Error('无法核实原视频尺寸及声轨，已取消生成副本。');
      const tmpPath = outputMp4Path + '.' + randomUUID() + '.tmp.mp4';
      try {
        await execFileAsync(this.ffmpegPath, [
          '-n', '-noautorotate', '-i', inputUrlOrPath,
          '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast',
          '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', tmpPath,
        ], { timeout: 600000, windowsHide: true });
        const probe = await this.probeDirect(tmpPath);
        if (probe.videoCodec !== 'h264' || !probe.container.split(',').includes('mp4')) throw Error('未能生成 H.264 MP4 副本。');
        if (original.width !== probe.width || original.height !== probe.height ||
            original.audioTracks !== probe.audioTracks) {
          throw Error('副本分辨率或声轨数量不符，已取消生成。');
        }
        const st = await fsp.stat(tmpPath);
        // 即使调用方误复用路径也不能覆盖既有作品。只复制通过核对的本轮新件。
        await fsp.copyFile(tmpPath, outputMp4Path, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        return { outputPath: outputMp4Path, originalSize, optimizedSize: st.size, probe };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw missingTool('ffmpeg');
        throw error;
      } finally {
        await fsp.rm(tmpPath, { force: true });
      }
    });
  }
}
