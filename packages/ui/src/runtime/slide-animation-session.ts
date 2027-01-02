import { evaluate, filterStyle, layoutText, stepEnd } from '@deckstage/pptx/runtime';
import type { AnimationRecoveryState } from '@deckstage/project';
import type { MediaPlayback } from './media-playback.js';

export interface SlideTimingStep {
  auto?: boolean;
  delay?: number;
  behaviours: Array<{
    type: string;
    keys: string[];
    attrs?: string[];
    spid?: string;
    cmd?: string;
    begin?: number;
    iterate?: { type?: string };
    vol?: number;
    sound?: { url?: string };
  }>;
}

export interface SlideTimingData {
  main?: SlideTimingStep[];
  triggers?: Array<{ spid: string; evt?: string | null; steps: SlideTimingStep[] }>;
  hidden?: string[];
}

interface TargetEntry {
  els: HTMLElement[];
  kind: 'shape' | 'bg' | 'para' | 'iter';
  shape?: HTMLElement;
  geo?: { x: number; y: number; w: number; h: number; rot: number };
}

function rgbaCss(c: { r: number; g: number; b: number; a?: number } | undefined): string {
  if (!c) return '';
  const a = c.a === undefined ? 1 : c.a;
  return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${Math.round(a * 1000) / 1000})`;
}

function parseColor(s: string | null): { r: number; g: number; b: number; a: number } | null {
  if (!s) return null;
  let m = /^#([0-9a-f]{6})$/i.exec(s.trim());
  if (m) {
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  m = /rgba?\(([^)]+)\)/.exec(s);
  if (m) {
    const p = m[1].split(',').map((x) => parseFloat(x));
    return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
  }
  return null;
}

/**
 * Per-slide PresentationML animation runtime session inside a ShadowRoot.
 * Drives authentic PowerPoint initial visibility (`timing.hidden`), automatic
 * `withPrevious`/`afterPrevious` chains with exact millisecond delays,
 * onClick step progression, interactive shape triggers, media commands,
 * pause/resume clock freezing, and optional loop-on-end mode.
 */
export class SlideAnimationSession {
  private readonly section: HTMLElement;
  private readonly timing: SlideTimingData;
  private readonly mediaBySpid: ReadonlyMap<string, MediaPlayback>;
  private readonly firstClickStep: number;
  private readonly W: number;
  private readonly H: number;
  private readonly loopAuto: boolean;
  private readonly map = new Map<string, TargetEntry>();
  private readonly originals = new Map<HTMLElement, string>();
  private readonly counts = new Map<string, number>();
  private readonly doneCommands = new Set<string>();
  private readonly mediaControlledSpids = new Set<string>();

  private step = 0;
  private stepStart: number | null = null;
  private lastMainMediaAt: number | null = null;
  private triggers: Array<{ index: number; step: number; start: number | null }> = [];
  private raf = 0;
  private paused = false;
  private pausedAt = 0;
  private destroyed = false;

  constructor(
    section: HTMLElement,
    timing: SlideTimingData,
    width: number,
    height: number,
    options?: {
      loopAuto?: boolean;
      paused?: boolean;
      mediaBySpid?: ReadonlyMap<string, MediaPlayback>;
      restored?: AnimationRecoveryState;
    }
  ) {
    this.section = section;
    this.mediaBySpid = options?.mediaBySpid ?? new Map();
    this.timing = timing;
    this.firstClickStep = timing.main?.findIndex(step => !step.auto) ?? -1;
    this.W = width;
    this.H = height;
    this.loopAuto = Boolean(options?.loopAuto);
    this.paused = Boolean(options?.paused);

    try {
      layoutText(section);
    } catch {
      // ignore layout fallback
    }

    this.collectTargets();
    this.collectMediaControlledSpids();

    const now = performance.now();
    if (this.paused) this.pausedAt = now;
    if (options?.restored) this.restore(options.restored, now);
    // 重画只求值，不提交命令、不跨过步骤。暂停前尚未执行的动作留到继续后的第一帧。
    this.applyStates(this.evaluateAt(now).states);
    if (!this.paused) this.resumeClock(now);
  }

  /** Returns true if this slide's timing tree explicitly commands a given shape's media element. */
  isMediaControlledByTiming(spid: string | undefined): boolean {
    return Boolean(spid && this.mediaControlledSpids.has(spid));
  }

  private collectMediaControlledSpids(): void {
    const scan = (steps?: SlideTimingStep[]) => {
      for (const st of steps ?? []) {
        for (const b of st.behaviours ?? []) {
          if ((b.type === 'cmd' || b.type === 'media') && b.spid) {
            this.mediaControlledSpids.add(String(b.spid));
          }
        }
      }
    };
    scan(this.timing.main);
    for (const tr of this.timing.triggers ?? []) scan(tr.steps);
  }

  private shapeEl(spid: string): HTMLElement | null {
    const esc = String(spid).replace(/["\\]/g, '');
    return (
      (this.section.querySelector(`:scope > .pp-el[data-layer="slide"][data-spid="${esc}"]`) as HTMLElement | null) ??
      (this.section.querySelector(`.pp-el[data-layer="slide"][data-spid="${esc}"]`) as HTMLElement | null)
    );
  }

  private collectTargets(): void {
    const keys = new Set<string>(this.timing.hidden ?? []);
    const iterKeys = new Map<string, string>();
    const scan = (steps?: SlideTimingStep[]) => {
      for (const st of steps ?? []) {
        for (const b of st.behaviours ?? []) {
          for (const k of b.keys ?? []) keys.add(k);
          if (b.iterate?.type) {
            for (const k of b.keys ?? []) iterKeys.set(k, b.iterate.type);
          }
        }
      }
    };
    scan(this.timing.main);
    for (const tr of this.timing.triggers ?? []) scan(tr.steps);

    for (const key of keys) {
      const [spid, sub] = key.split(':');
      const el = this.shapeEl(spid);
      if (!el) continue;
      let els: HTMLElement[] = [el];
      if (sub === 'bg') {
        const g = el.querySelector(':scope > .pp-geom') as HTMLElement | null;
        els = g ? [g] : [];
      } else if (sub && sub[0] === 'p') {
        const n = sub.slice(1);
        els = Array.from(el.querySelectorAll(`.pp-p[data-para="${n}"]`)) as HTMLElement[];
      }
      if (!els.length) continue;
      this.map.set(key, {
        els,
        kind: sub === 'bg' ? 'bg' : sub ? 'para' : 'shape',
        shape: el,
      });
      for (const e of els) {
        if (!this.originals.has(e)) this.originals.set(e, e.getAttribute('style') || '');
      }
      if (iterKeys.has(key)) {
        this.splitText(key, els, iterKeys.get(key)!);
      }
    }
  }

  private splitText(key: string, els: HTMLElement[], type: string): void {
    const parts: HTMLElement[] = [];
    for (const root of els) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes: Node[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const tn of nodes) {
        if (!tn.parentElement || tn.parentElement.closest('.pp-bu') || !tn.nodeValue) continue;
        const text = tn.nodeValue;
        const pieces = type === 'lt' ? [...text] : text.split(/(\s+)/).filter((x) => x.length);
        const frag = document.createDocumentFragment();
        for (const piece of pieces) {
          if (/^\s+$/.test(piece) && type !== 'lt') {
            frag.appendChild(document.createTextNode(piece));
            continue;
          }
          const span = document.createElement('span');
          span.className = 'pp-it';
          span.style.display = 'inline-block';
          span.style.whiteSpace = 'pre';
          span.textContent = piece;
          frag.appendChild(span);
          parts.push(span);
        }
        tn.parentNode?.replaceChild(frag, tn);
      }
    }
    parts.forEach((p, i) => {
      const k = `${key}#${i}`;
      this.map.set(k, { els: [p], kind: 'iter' });
      this.originals.set(p, p.getAttribute('style') || '');
    });
    this.counts.set(key, parts.length);
  }

  private geo(key: string): { x: number; y: number; w: number; h: number; rot: number } | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (entry.geo) return entry.geo;
    const el = entry.els[0];
    if (entry.kind === 'shape' || entry.kind === 'bg') {
      const shape = entry.shape ?? el;
      const s = shape.style;
      const x = parseFloat(s.left) || 0;
      const y = parseFloat(s.top) || 0;
      const w = parseFloat(s.width) || 0;
      const h = parseFloat(s.height) || 0;
      entry.geo = {
        x: (x + w / 2) / this.W,
        y: (y + h / 2) / this.H,
        w: w / this.W,
        h: h / this.H,
        rot: parseFloat(shape.dataset.rot || '0'),
      };
    } else {
      const sr = this.section.getBoundingClientRect();
      const scale = sr.width / this.W || 1;
      const r = el.getBoundingClientRect();
      entry.geo = {
        x: ((r.left + r.right) / 2 - sr.left) / scale / this.W,
        y: ((r.top + r.bottom) / 2 - sr.top) / scale / this.H,
        w: r.width / scale / this.W,
        h: r.height / scale / this.H,
        rot: 0,
      };
    }
    return entry.geo;
  }

  private colors(key: string) {
    const entry = this.map.get(key);
    if (!entry) return null;
    const el = entry.els[0];
    const fillPath = el.querySelector('.pp-geom path[fill]:not([fill="none"])');
    const strokePath = el.querySelector('.pp-geom path[stroke]:not([stroke="none"])');
    const span = el.querySelector('.pp-p span');
    return {
      fill: fillPath ? parseColor(fillPath.getAttribute('fill')) : null,
      stroke: strokePath ? parseColor(strokePath.getAttribute('stroke')) : null,
      color: span ? parseColor(getComputedStyle(span).color) : null,
    };
  }

  private applyStates(states: Map<string, Record<string, unknown>>): void {
    for (const [key, entry] of this.map) {
      const st = states.get(key);
      for (const el of entry.els) {
        const orig = this.originals.get(el) || '';
        if (!st) {
          if ((el.getAttribute('style') || '') !== orig) el.setAttribute('style', orig);
          continue;
        }
        el.setAttribute('style', orig);
        const s = el.style;
        if (st.visible === false) s.visibility = 'hidden';

        let op = typeof st.opacity === 'number' ? st.opacity : 1;
        let extra = '';
        const effects = Array.isArray(st.effects)
          ? (st.effects as Array<{ filter: string; reveal: number }>)
          : [];
        for (const ef of effects) {
          const f = filterStyle(ef.filter, ef.reveal);
          if (typeof f.opacity === 'number') op *= f.opacity;
          if (typeof f.clipPath === 'string') {
            s.clipPath = f.clipPath;
            s.setProperty('-webkit-clip-path', f.clipPath);
          }
          if (typeof f.maskImage === 'string') {
            for (const mk of [
              'maskImage',
              'webkitMaskImage',
              'maskSize',
              'webkitMaskSize',
              'maskRepeat',
              'webkitMaskRepeat',
              'maskComposite',
              'webkitMaskComposite',
            ]) {
              const mv = f[mk];
              if (typeof mv === 'string') {
                (s as unknown as Record<string, string>)[mk] = mv;
              }
            }
          }
          if (typeof f.transform === 'string') extra += ` ${f.transform}`;
        }
        if (op < 1) s.opacity = String(Math.max(0, op));

        const g = this.geo(key) || { x: 0, y: 0, w: 1, h: 1, rot: 0 };
        const stX = typeof st.x === 'number' ? st.x : undefined;
        const stY = typeof st.y === 'number' ? st.y : undefined;
        const stDx = typeof st.dx === 'number' ? st.dx : 0;
        const stDy = typeof st.dy === 'number' ? st.dy : 0;
        const tx = ((stX !== undefined ? stX - g.x : 0) + stDx) * this.W;
        const ty = ((stY !== undefined ? stY - g.y : 0) + stDy) * this.H;
        const isShape = entry.kind === 'shape';
        const baseRot = isShape ? parseFloat(entry.shape?.dataset.rot || '0') : 0;
        const fh = isShape && entry.shape?.dataset.fh === '1' ? -1 : 1;
        const fv = isShape && entry.shape?.dataset.fv === '1' ? -1 : 1;
        const stRot = typeof st.rot === 'number' ? st.rot : 0;
        const stAbsRot = typeof st.absRot === 'number' ? st.absRot : undefined;
        const rot = baseRot + stRot + (stAbsRot !== undefined ? stAbsRot : 0);
        const stSx = typeof st.sx === 'number' ? st.sx : 1;
        const stSy = typeof st.sy === 'number' ? st.sy : 1;
        const stW = typeof st.w === 'number' ? st.w : undefined;
        const stH = typeof st.h === 'number' ? st.h : undefined;
        let sx = stSx * (stW !== undefined && g.w ? stW / g.w : 1);
        let sy = stSy * (stH !== undefined && g.h ? stH / g.h : 1);
        if (!Number.isFinite(sx)) sx = 1;
        if (!Number.isFinite(sy)) sy = 1;
        const skewX = typeof st.skewX === 'number' ? st.skewX : 0;
        const skewY = typeof st.skewY === 'number' ? st.skewY : 0;

        if (tx || ty || rot !== baseRot || sx !== 1 || sy !== 1 || skewX || skewY || extra) {
          let t = '';
          if (tx || ty) t += `translate(${tx.toFixed(2)}px,${ty.toFixed(2)}px) `;
          if (rot) t += `rotate(${rot.toFixed(3)}deg) `;
          if (sx * fh !== 1 || sy * fv !== 1) t += `scale(${(sx * fh).toFixed(4)},${(sy * fv).toFixed(4)}) `;
          if (skewX || skewY) t += `skew(${skewX * 45}deg,${skewY * 45}deg) `;
          s.transform = (t + extra).trim() || 'none';
        }

        if (st.fill) {
          for (const p of el.querySelectorAll('.pp-geom path')) {
            if (p.getAttribute('fill') && p.getAttribute('fill') !== 'none') {
              (p as SVGElement).style.fill = rgbaCss(st.fill as { r: number; g: number; b: number; a?: number });
            }
          }
        }
        if (st.color) {
          for (const sp of el.querySelectorAll('.pp-p span')) {
            (sp as HTMLElement).style.color = rgbaCss(st.color as { r: number; g: number; b: number; a?: number });
          }
        }
      }
    }
  }

  private runCommands(commands: Array<{ b: Record<string, unknown>; tag: string }>): void {
    for (const { b, tag } of commands) {
      const id = `${tag}|${b.begin ?? 0}|${b.spid ?? ''}|${b.cmd ?? b.type ?? ''}`;
      if (this.doneCommands.has(id)) continue;
      this.doneCommands.add(id);

      const spid = b.spid ? String(b.spid) : '';
      const media = this.mediaBySpid.get(spid);
      if (!media) continue;

      const rawCmd = String(b.cmd || (b.type === 'media' ? 'play' : ''));
      const index = tag.startsWith('main:') ? Number(tag.slice(5)) : -1;
      const automatic = this.timing.main?.[index]?.auto;
      const initial = this.firstClickStep < 0 || index < this.firstClickStep;
      media.command(rawCmd, !automatic ? 'interactive' : initial ? 'initial' : 'automatic');
      if (index >= 0) this.lastMainMediaAt = performance.now();
    }
  }

  private evaluateAt(now: number) {
    const pos = {
      step: this.step,
      t: this.stepStart !== null ? now - this.stepStart : undefined,
      triggers: this.triggers.map((tr) => ({
        index: tr.index,
        step: tr.step,
        t: tr.start !== null ? now - tr.start : undefined,
      })),
    };
    return evaluate(
      this.timing,
      pos,
      (k: string) => this.geo(k),
      (k: string) => this.colors(k),
      (k: string) => this.counts.get(k) || 0,
      { aspect: this.W / this.H }
    );
  }

  private renderAt(now: number): boolean {
    const res = this.evaluateAt(now);
    this.applyStates(res.states);
    this.runCommands(res.commands);

    let running = res.running;
    const main = this.timing.main ?? [];
    if (this.stepStart !== null) {
      const st = main[this.step];
      const end = st ? stepEnd(st, (k: string) => this.counts.get(k) || 0) : 0;
      if (!st || now - this.stepStart >= end) {
        this.step++;
        this.stepStart = null;
        const doneRes = evaluate(
          this.timing,
          {
            step: this.step,
            t: undefined,
            triggers: this.triggers.map((tr) => ({
              index: tr.index,
              step: tr.step,
              t: tr.start !== null ? now - tr.start : undefined,
            })),
          },
          (k: string) => this.geo(k),
          (k: string) => this.colors(k),
          (k: string) => this.counts.get(k) || 0,
          { aspect: this.W / this.H }
        );
        this.applyStates(doneRes.states);
        this.runCommands(doneRes.commands);
        this.startAutoChainIfReady(now);
        running = running || this.stepStart !== null;
      } else {
        running = true;
      }
    }

    for (const tr of this.triggers) {
      if (tr.start === null) continue;
      const seq = this.timing.triggers?.[tr.index];
      const st = seq?.steps[tr.step];
      const end = st ? stepEnd(st, (k: string) => this.counts.get(k) || 0) : 0;
      if (!st || now - tr.start >= end) {
        tr.step++;
        tr.start = null;
      } else {
        running = true;
      }
    }

    return running;
  }

  private startAutoChainIfReady(now: number): void {
    const main = this.timing.main ?? [];
    const nextStep = main[this.step];
    if (nextStep && nextStep.auto) {
      // RAF 帧时间可早于本帧实际执行的媒体命令，后继延迟不能提前起算。
      const delay = nextStep.delay ?? 0;
      this.stepStart = (delay > 0 ? Math.max(now, this.lastMainMediaAt ?? now) : now) + delay;
      this.ensureLoop();
    } else if (!nextStep && this.loopAuto && main.length > 0 && main.every((s) => s.auto)) {
      // Loop auto-only animation sequence from step 0 when playEndMode === 'loop'
      this.step = 0;
      this.doneCommands.clear();
      this.stepStart = now + (main[0].delay ?? 0);
      this.ensureLoop();
    }
  }

  private ensureLoop(): void {
    if (this.destroyed || this.paused || this.raf) return;
    this.raf = requestAnimationFrame(now => {
      this.raf = 0;
      if (!this.destroyed && !this.paused && this.renderAt(now)) this.ensureLoop();
    });
  }

  // 由内向外匹配原稿点击。组内子图元有自己的触发时，不得被外层组抢走。
  handleTrigger(target: Element): boolean {
    if (this.paused || this.destroyed) return false;
    const selector = '.pp-el[data-layer="slide"]';
    for (let el = target.closest(selector); el; el = el.parentElement?.closest(selector) ?? null) {
      const spid = el.getAttribute('data-spid');
      if (!spid) continue;
      const index = this.timing.triggers?.findIndex(tr =>
        tr.spid === spid && (!tr.evt || tr.evt === 'onClick')
      ) ?? -1;
      if (index >= 0) {
        this.fireTrigger(index);
        return true;
      }
    }
    return false;
  }

  advance(): boolean {
    if (this.paused || this.destroyed) return false;
    const main = this.timing.main ?? [];
    const now = performance.now();
    if (this.stepStart !== null) {
      this.step++;
      this.stepStart = null;
      // evaluate 已将前面的主步骤按完成态计算，独立交互仍须使用真实时钟。
      this.renderAt(now);
      return true;
    }
    if (this.step < main.length) {
      this.stepStart = now;
      this.ensureLoop();
      return true;
    }
    return false;
  }

  private fireTrigger(index: number): void {
    const seq = this.timing.triggers?.[index];
    if (!seq) return;
    let tr = this.triggers.find((x) => x.index === index);
    if (!tr) {
      tr = { index, step: 0, start: null };
      this.triggers.push(tr);
    }
    if (tr.start !== null) {
      tr.step++;
      tr.start = null;
    }
    if (tr.step >= seq.steps.length) {
      tr.step = 0;
      // 只为这次新交互清除该触发器的已执行记录，不重放主动画或其他图元。
      for (const key of this.doneCommands) {
        if (key.startsWith(`trig:${index}:`)) this.doneCommands.delete(key);
      }
    }
    tr.start = performance.now() + (seq.steps[tr.step]?.delay ?? 0);
    this.ensureLoop();
  }

  snapshot(now = performance.now()): AnimationRecoveryState {
    const at = this.paused ? this.pausedAt : now;
    return {
      step: this.step,
      elapsedMs: this.stepStart === null ? null : at - this.stepStart,
      lastMainMediaAgoMs: this.lastMainMediaAt === null ? null : at - this.lastMainMediaAt,
      doneCommands: [...this.doneCommands],
      triggers: this.triggers.map(({ index, step, start }) => ({
        index, step, elapsedMs: start === null ? null : at - start,
      })),
    };
  }

  private restore(saved: AnimationRecoveryState, now: number): void {
    const start = (step: number, elapsed: number | null, count: number) => {
      if (!Number.isInteger(step) || step < 0 || step > count ||
          (elapsed !== null && (!Number.isFinite(elapsed) || step === count))) {
        throw Error('动画步骤与原稿不符');
      }
      return elapsed === null ? null : now - elapsed;
    };
    this.step = saved.step;
    this.stepStart = start(saved.step, saved.elapsedMs, this.timing.main?.length ?? 0);
    this.lastMainMediaAt = saved.lastMainMediaAgoMs === null ? null : now - saved.lastMainMediaAgoMs;
    for (const id of saved.doneCommands) this.doneCommands.add(id);
    const seen = new Set<number>();
    this.triggers = saved.triggers.map(({ index, step, elapsedMs }) => {
      const branch = this.timing.triggers?.[index];
      if (!branch || seen.has(index)) throw Error('动画分支与原稿不符');
      seen.add(index);
      return { index, step, start: start(step, elapsedMs, branch.steps.length) };
    });
  }

  private resumeClock(now: number): void {
    if (this.stepStart === null) this.startAutoChainIfReady(now);
    if (this.stepStart !== null || this.triggers.some(tr => tr.start !== null)) this.ensureLoop();
  }

  setPaused(paused: boolean, now = performance.now()): void {
    if (this.destroyed || this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.pausedAt = now;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      return;
    }
    const delta = now - this.pausedAt;
    if (this.stepStart !== null) this.stepStart += delta;
    if (this.lastMainMediaAt !== null) this.lastMainMediaAt += delta;
    for (const tr of this.triggers) {
      if (tr.start !== null) tr.start += delta;
    }
    this.resumeClock(now);
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
  }
}
