export type DecodeRequest = { url: string; mime: string; size: number };
export type DecodeResult = {
  video: number; audio: number; pictures: number; width?: number; height?: number; error?: string;
};

// 在隔离页中调用与放映相同的原生媒体栈。抽验结果只说明关键位置可解码。
export async function decodePage(input: DecodeRequest): Promise<DecodeResult> {
  const result: DecodeResult = { video: 0, audio: 0, pictures: 0 };
  const { mime } = input;
  let stage = '原流';
  try {
    if (mime.startsWith('image/')) {
      const response = await fetch(input.url, { cache: 'no-store', redirect: 'error', credentials: 'omit' });
      const blob = await response.blob();
      if (!response.ok || !blob.size || blob.size !== input.size) throw Error('未读到完整图片');
      stage = '图片';
      const raw = await blob.arrayBuffer();
      const bytes = new Uint8Array(raw);
      // 部分图像解码器容忍缺少结束块。保留完整性检查，同时验证真正输出的每一帧。
      const ends = (...tail: number[]) => tail.every((v, i) => bytes[bytes.length - tail.length + i] === v);
      if ((mime === 'image/png' && !ends(0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130)) ||
        (mime === 'image/jpeg' && !ends(255, 217)) || (mime === 'image/gif' && !ends(59))) {
        throw Error('结束标记缺失或异常');
      }
      if (await ImageDecoder.isTypeSupported(mime)) {
        const decoder = new ImageDecoder({ data: raw, type: mime, preferAnimation: true });
        try {
          await decoder.tracks.ready;
          await decoder.completed;
          const count = decoder.tracks.selectedTrack?.frameCount;
          if (!count || !decoder.complete) throw Error('找不到完整图帧');
          for (let i = 0; i < count; i++) {
            const { image, complete } = await decoder.decode({ frameIndex: i, completeFramesOnly: true });
            image.close();
            if (!complete) throw Error('图帧不完整');
            result.pictures++;
          }
        } finally { decoder.close(); }
      } else {
        if (mime === 'image/svg+xml') {
          const text = new TextDecoder().decode(bytes);
          if (/<(?:script|foreignObject)\b|@import\b|(?:\bhref\s*=\s*["']|\burl\(\s*["']?)(?!#|data:)/i.test(text))
            throw Error('矢量图片中含未核对的嵌套引用');
        }
        const url = URL.createObjectURL(new Blob([raw], { type: mime }));
        try {
          const img = new Image();
          img.src = url;
          await img.decode();
          if (!img.naturalWidth || !img.naturalHeight) throw Error('无可用图像');
          result.pictures = 1;
        } finally { URL.revokeObjectURL(url); }
      }
    } else {
      const video = mime.startsWith('video/');
      const media = document.createElement('video') as HTMLVideoElement & { webkitAudioDecodedByteCount?: number };
      media.preload = 'auto';
      media.playsInline = true;
      media.crossOrigin = 'anonymous';
      media.muted = true;
      const wait = (type: string, action: () => void) => new Promise<void>((resolve, reject) => {
        const done = (error?: Error) => {
          clearTimeout(timer);
          media.removeEventListener(type, ready);
          media.removeEventListener('error', fail);
          if (error) reject(error); else resolve();
        };
        const fail = () => done(Error('原生播放器报错 ' + (media.error?.code ?? '')));
        const ready = () => media.error ? fail() : done();
        const timer = setTimeout(() => done(Error('原生播放器响应超时')), 20000);
        media.addEventListener(type, ready);
        media.addEventListener('error', fail);
        try { action(); } catch { fail(); }
      });
      try {
        stage = video ? '视频元数据' : '原声元数据';
        await wait('loadeddata', () => { media.src = input.url; });
        const duration = media.duration;
        if (!Number.isFinite(duration) || duration <= 0) throw Error('时长无效');
        if (video && !(media.videoWidth && media.videoHeight)) throw Error('未发现可播放画面');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const points = [0, duration / 2, Math.max(duration / 2, duration - .025)];
        for (const [i, time] of points.entries()) {
          stage = (video ? '视频' : '原声') + ['开头', '中段', '末尾'][i];
          if (i) await wait('seeked', () => { media.currentTime = time; });
          if (media.error || media.readyState < 2) throw Error('未取得该位置的媒体数据');
          if (video) {
            if (!ctx || !media.videoWidth || !media.videoHeight) throw Error('无可用图帧');
            ctx.drawImage(media, 0, 0, 8, 8);
            ctx.getImageData(0, 0, 8, 8);
            result.width = media.videoWidth;
            result.height = media.videoHeight;
            result.video++;
          }
          if (!video || (media.webkitAudioDecodedByteCount ?? 0) > 0) result.audio++;
        }
      } finally {
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
    }
  } catch (e) {
    const detail = e instanceof Error ? '，' + e.message : '';
    result.error = stage + '无法解码' + detail;
  }
  return result;
}
