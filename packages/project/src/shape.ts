import type {
  NormalizedPoint,
  PopupItem,
  PopupShape,
  PopupSurface,
  SlidePlateInfo,
} from './schema.js';

export const DEFAULT_POPUP_SURFACE: PopupSurface = {
  mode: 'solid',
  tint: 'adaptive',
  opacity: 0.45,
  blurPx: 14,
  hairline: true,
  stripPlates: true,
  keepChartPlate: false,
  solidFallbackOnHeavyLoad: false,
};

export interface GpuBlurBudgetOptions {
  stageWidth?: number;
  concurrentVideos?: number;
  frostedCardCount?: number;
  cardIndex?: number;
  gpuHardwareCompositing?: boolean;
}

export interface CompiledPopupChrome {
  isFrosted: boolean;
  resolvedTint: 'dark' | 'light';
  plateRgba: string;
  blurPx: number;
  hairlineColor: string | null;
  clipMode: 'border-radius' | 'polygon';
  borderRadiusCss: string;
  clipPathCss: string | null;
  polygonPoints: NormalizedPoint[] | null;
  svgPointsAttr: string | null;
  topRightOutside: boolean;
  stripCss: string;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function fmtPct(v: number): string {
  return `${(clamp01(v) * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
}

/**
 * Bake any preset shape into normalized 0..1 polygon vertices for direct vertex/pen editing.
 */
export function shapeToPolygonPoints(shape?: PopupShape): NormalizedPoint[] {
  if (!shape) {
    return [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
  }
  switch (shape.kind) {
    case 'polygon':
      return shape.points.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }));
    case 'trapezoid': {
      const inset = Math.max(0, Math.min(0.45, shape.topInset));
      return [
        { x: inset, y: 0 },
        { x: 1 - inset, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ];
    }
    case 'parallelogram': {
      const skew = Math.max(-0.4, Math.min(0.4, shape.skew));
      if (skew >= 0) {
        return [
          { x: skew, y: 0 },
          { x: 1, y: 0 },
          { x: 1 - skew, y: 1 },
          { x: 0, y: 1 },
        ];
      }
      const s = -skew;
      return [
        { x: 0, y: 0 },
        { x: 1 - s, y: 0 },
        { x: 1, y: 1 },
        { x: s, y: 1 },
      ];
    }
    case 'chamfer': {
      const c = Math.max(0, Math.min(0.4, shape.cut));
      return [
        { x: c, y: 0 },
        { x: 1 - c, y: 0 },
        { x: 1, y: c },
        { x: 1, y: 1 - c },
        { x: 1 - c, y: 1 },
        { x: c, y: 1 },
        { x: 0, y: 1 - c },
        { x: 0, y: c },
      ];
    }
    case 'ellipse':
    case 'capsule': {
      // 12-vertex smooth octagon/dodecagon approximation when entering vertex edit
      const pts: NormalizedPoint[] = [];
      const count = 12;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2;
        pts.push({
          x: clamp01(0.5 + 0.5 * Math.cos(angle)),
          y: clamp01(0.5 + 0.5 * Math.sin(angle)),
        });
      }
      return pts;
    }
    case 'rect':
    case 'path':
    default:
      return [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ];
  }
}

export function isPolygonClipShape(shape?: PopupShape): boolean {
  if (!shape) return false;
  return (
    shape.kind === 'trapezoid' ||
    shape.kind === 'parallelogram' ||
    shape.kind === 'chamfer' ||
    shape.kind === 'polygon'
  );
}

/**
 * Determine whether the top-right corner (1, 0) is clipped away by the shape,
 * so the small × close button should sit just outside the bounding box instead of being clipped.
 */
export function isTopRightClipped(shape?: PopupShape): boolean {
  if (!shape) return false;
  if (shape.kind === 'ellipse' || shape.kind === 'capsule') return true;
  if (shape.kind === 'rect') return shape.radius > 0.14;
  if (shape.kind === 'trapezoid') return shape.topInset > 0.03;
  if (shape.kind === 'chamfer') return shape.cut > 0.03;
  if (shape.kind === 'parallelogram') return shape.skew < -0.03;
  if (shape.kind === 'polygon') {
    const hasCornerNearTopRight = shape.points.some((p) => p.x >= 0.94 && p.y <= 0.06);
    return !hasCornerNearTopRight;
  }
  return false;
}

export function resolveFrostTint(
  surface?: PopupSurface,
  plate?: SlidePlateInfo
): 'dark' | 'light' {
  const tint = surface?.tint ?? 'adaptive';
  if (tint === 'dark' || tint === 'light') return tint;
  if (plate?.ink === 'dark') return 'light';
  return 'dark';
}

/**
 * Runtime GPU blur budget guard:
 * - Software compositing (SwiftShader) -> 0px (translucent fallback)
 * - >=3 concurrent videos & >=2 frosted cards -> max 2 blurred cards, <= 8px
 * - 4K stage (>=2560px) -> cap at 16px
 */
export function computeEffectiveBlurPx(
  requestedBlurPx: number,
  options: GpuBlurBudgetOptions = {}
): number {
  const clamped = Math.max(0, Math.min(28, requestedBlurPx));
  if (options.gpuHardwareCompositing === false) return 0;

  let effective = clamped;
  if ((options.stageWidth ?? 1920) >= 2560) {
    effective = Math.min(effective, 16);
  }
  if ((options.concurrentVideos ?? 0) >= 3 && (options.frostedCardCount ?? 0) >= 2) {
    if ((options.cardIndex ?? 0) >= 2) return 0;
    effective = Math.min(effective, 8);
  }
  return Math.round(effective);
}

/**
 * Shadow DOM CSS injected when a popup card uses frosted-glass surface mode.
 * Strips opaque slide background & detected full-bleed background plates without mutating stored HTML.
 */
export function buildShadowStripCss(
  plate?: SlidePlateInfo,
  options: { stripPlates?: boolean; keepChartPlate?: boolean } = {}
): string {
  const stripPlates = options.stripPlates ?? true;
  const keepChartPlate = options.keepChartPlate ?? false;

  const rules: string[] = [
    '.pp-slide { background: transparent !important; background-color: transparent !important; contain: none !important; }',
    '.pp-bg { display: none !important; }',
    '[data-bgfill="1"] { fill: transparent !important; }',
  ];

  if (stripPlates && !plate?.wouldHideAll) {
    rules.push('.ds-plate { opacity: 0 !important; pointer-events: none !important; }');
    if (plate?.hideElementIds?.length) {
      const sel = plate.hideElementIds
        .map((id) => `.pp-el[data-spid="${id.replace(/"/g, '\\"')}"]`)
        .join(', ');
      if (sel) {
        rules.push(`${sel} { opacity: 0 !important; pointer-events: none !important; }`);
      }
    }
  }

  if (!keepChartPlate) {
    rules.push(
      '.ds-chart-plate { fill: transparent !important; background: transparent !important; }',
      '.pp-chart svg > rect[fill="#ffffff"], .pp-chart svg > rect[fill="#FFFFFF"], .pp-chart svg > rect[fill="#fff"], .pp-chart svg > rect[fill="#FFF"], .pp-chart svg > rect[fill="white"], .pp-chart svg > rect[fill="rgb(255,255,255)"], .pp-chart svg > rect[fill="#fafafa"], .pp-chart svg > rect[fill="#f8f8f8"], .pp-chart svg > rect[fill="#f9f9f9"], .pp-chart svg > rect[fill="#f7f7f7"], .pp-chart svg > rect[fill="#fefefe"], .pp-chart svg > rect[fill="#fdfdfd"], .pp-chart svg > rect[fill="#fcfcfc"], .pp-chart svg > rect[fill="#fbfbfb"] { fill: transparent !important; }'
    );
  }

  return rules.join('\n');
}

/**
 * Single source of truth for rendering popup chrome across AudienceStage, StudioWorkbench preview,
 * PresenterView outline, and Light Single-File HTML export.
 */
export function compilePopupChrome(
  item: Pick<PopupItem, 'surface' | 'shape'>,
  boxWidth: number,
  boxHeight: number,
  plate?: SlidePlateInfo,
  budgetOpts: GpuBlurBudgetOptions = {}
): CompiledPopupChrome {
  const surface = item.surface;
  const isFrosted = surface?.mode === 'frosted-glass';
  const resolvedTint = resolveFrostTint(surface, plate);

  const isHeavyLoad =
    (budgetOpts.concurrentVideos ?? 0) >= 3 && (budgetOpts.frostedCardCount ?? 0) >= 2;
  const useOptionalSolidFallback = Boolean(isFrosted && isHeavyLoad && surface?.solidFallbackOnHeavyLoad);

  const blurPx = isFrosted
    ? useOptionalSolidFallback
      ? 0
      : computeEffectiveBlurPx(surface?.blurPx ?? DEFAULT_POPUP_SURFACE.blurPx, budgetOpts)
    : 0;

  // Support true 0% frameless glass: if opacity === 0 and blur === 0 -> transparent;
  // if opacity === 0 and blur > 0 -> imperceptible 0.005 alpha so Chromium still runs backdrop-filter.
  const rawOpacity = Math.max(0, Math.min(0.9, surface?.opacity ?? DEFAULT_POPUP_SURFACE.opacity));
  let plateRgba = 'transparent';
  if (isFrosted) {
    if (useOptionalSolidFallback) {
      plateRgba =
        resolvedTint === 'light' ? 'rgba(248, 250, 252, 0.96)' : 'rgba(15, 23, 42, 0.94)';
    } else if (rawOpacity <= 0 && blurPx <= 0) {
      plateRgba = 'transparent';
    } else {
      const effectiveAlpha = rawOpacity <= 0 ? 0.005 : rawOpacity;
      const alphaStr = rawOpacity <= 0 ? '0.005' : effectiveAlpha.toFixed(2);
      plateRgba =
        resolvedTint === 'light'
          ? `rgba(248, 250, 252, ${alphaStr})`
          : `rgba(10, 12, 16, ${alphaStr})`;
    }
  }

  const showHairline = isFrosted ? (surface?.hairline ?? true) : false;
  const hairlineColor = showHairline
    ? resolvedTint === 'light'
      ? 'rgba(15, 23, 42, 0.16)'
      : 'rgba(255, 255, 255, 0.22)'
    : null;

  const shape = item.shape;
  let clipMode: 'border-radius' | 'polygon' = 'border-radius';
  let borderRadiusCss = '12px'; // legacy v1 default when shape is undefined
  let clipPathCss: string | null = null;
  let polygonPoints: NormalizedPoint[] | null = null;
  let svgPointsAttr: string | null = null;

  if (shape) {
    if (isPolygonClipShape(shape)) {
      clipMode = 'polygon';
      borderRadiusCss = '0px';
      polygonPoints = shapeToPolygonPoints(shape);
      clipPathCss = `polygon(${polygonPoints.map((p) => `${fmtPct(p.x)} ${fmtPct(p.y)}`).join(', ')})`;
      svgPointsAttr = polygonPoints
        .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
        .join(' ');
    } else if (shape.kind === 'rect') {
      const minSide = Math.max(1, Math.min(boxWidth, boxHeight));
      borderRadiusCss = shape.radius <= 0 ? '0px' : `${Math.round(minSide * shape.radius)}px`;
    } else if (shape.kind === 'ellipse') {
      borderRadiusCss = '50%';
    } else if (shape.kind === 'capsule') {
      borderRadiusCss = '9999px';
    }
  }

  const stripCss = isFrosted
    ? buildShadowStripCss(plate, {
        stripPlates: surface?.stripPlates ?? true,
        keepChartPlate: surface?.keepChartPlate ?? false,
      })
    : '';

  return {
    isFrosted,
    resolvedTint,
    plateRgba,
    blurPx,
    hairlineColor,
    clipMode,
    borderRadiusCss,
    clipPathCss,
    polygonPoints,
    svgPointsAttr,
    topRightOutside: isTopRightClipped(shape),
    stripCss,
  };
}
