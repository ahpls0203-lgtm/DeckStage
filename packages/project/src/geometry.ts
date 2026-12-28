import type { FitMode, NormalizedRect } from './schema.js';

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FitLayout {
  contentRect: PixelRect;
  scaleX: number;
  scaleY: number;
}

/**
 * Clamp a normalized rectangle inside [0, 1] with positive area.
 */
export function clampNormalizedRect(rect: NormalizedRect, minSize = 0.015): NormalizedRect {
  const width = Math.min(1, Math.max(minSize, rect.width));
  const height = Math.min(1, Math.max(minSize, rect.height));
  const x = Math.min(1 - width, Math.max(0, rect.x));
  const y = Math.min(1 - height, Math.max(0, rect.y));
  return { x, y, width, height };
}

/**
 * Compute how a slide of (slideW x slideH) renders inside a pixel container according to FitMode.
 */
export function computeFitLayout(
  containerW: number,
  containerH: number,
  slideW: number,
  slideH: number,
  fitMode: FitMode
): FitLayout {
  if (containerW <= 0 || containerH <= 0 || slideW <= 0 || slideH <= 0) {
    return {
      contentRect: { x: 0, y: 0, width: 0, height: 0 },
      scaleX: 1,
      scaleY: 1,
    };
  }

  if (fitMode === 'stretch') {
    return {
      contentRect: { x: 0, y: 0, width: containerW, height: containerH },
      scaleX: containerW / slideW,
      scaleY: containerH / slideH,
    };
  }

  // contain and native both preserve aspect ratio inside container
  const scale = Math.min(containerW / slideW, containerH / slideH);
  const w = slideW * scale;
  const h = slideH * scale;
  const x = (containerW - w) / 2;
  const y = (containerH - h) / 2;
  return {
    contentRect: { x, y, width: w, height: h },
    scaleX: scale,
    scaleY: scale,
  };
}

/**
 * Convert a container-local pixel point into slide-normalized coordinates (0..1).
 * Returns null if the point falls outside the actual slide content (e.g. letterbox area in contain mode).
 */
export function containerPointToSlideNormalized(
  px: number,
  py: number,
  containerW: number,
  containerH: number,
  slideW: number,
  slideH: number,
  fitMode: FitMode
): { x: number; y: number } | null {
  const layout = computeFitLayout(containerW, containerH, slideW, slideH, fitMode);
  const { x, y, width, height } = layout.contentRect;
  if (width <= 0 || height <= 0) return null;
  if (px < x || px > x + width || py < y || py > y + height) return null;
  return {
    x: (px - x) / width,
    y: (py - y) / height,
  };
}

/**
 * Snap a stage-normalized display box to match a slide's native aspect ratio within the stage bounds.
 */
export function snapStageRectToNativeRatio(
  rect: NormalizedRect,
  stageW: number,
  stageH: number,
  slideW: number,
  slideH: number,
  anchorAxis: 'width' | 'height' = 'width'
): NormalizedRect {
  const stageAspect = stageW / stageH;
  const slideAspect = slideW / slideH;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;

  let width = rect.width;
  let height = rect.height;

  if (anchorAxis === 'width') {
    height = (width * stageAspect) / slideAspect;
    if (height > 0.96) {
      height = 0.96;
      width = (height * slideAspect) / stageAspect;
    }
  } else {
    width = (height * slideAspect) / stageAspect;
    if (width > 0.96) {
      width = 0.96;
      height = (width * stageAspect) / slideAspect;
    }
  }

  return clampNormalizedRect({
    x: cx - width / 2,
    y: cy - height / 2,
    width,
    height,
  });
}

export function rectContainsPoint(rect: NormalizedRect, x: number, y: number): boolean {
  return (
    x >= rect.x &&
    x <= rect.x + rect.width &&
    y >= rect.y &&
    y <= rect.y + rect.height
  );
}

export function normalizedToPixelRect(
  rect: NormalizedRect,
  boundsW: number,
  boundsH: number
): PixelRect {
  return {
    x: rect.x * boundsW,
    y: rect.y * boundsH,
    width: rect.width * boundsW,
    height: rect.height * boundsH,
  };
}

/**
 * Default golden-ratio centered modal box on the stage.
 */
export function defaultGoldenStageRect(offsetIndex = 0): NormalizedRect {
  const shift = (offsetIndex % 4) * 0.03;
  return clampNormalizedRect({
    x: 0.12 + shift,
    y: 0.1 + shift,
    width: 0.76,
    height: 0.78,
  });
}
