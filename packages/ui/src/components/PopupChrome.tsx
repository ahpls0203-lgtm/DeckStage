import React, { useEffect, useState } from 'react';
import { motion, type TargetAndTransition, type Transition } from 'motion/react';
import { X } from 'lucide-react';
import type { CompiledPopupChrome } from '@deckstage/project';

export interface PopupChromeProps {
  chrome: CompiledPopupChrome;
  left: number;
  top: number;
  width: number;
  height: number;
  zIndex: number;
  exiting?: boolean;
  blocked?: boolean;
  initialMotion?: TargetAndTransition;
  animateMotion?: TargetAndTransition;
  transition?: Transition;
  onClose?: () => void;
  /** Top-left independent popup window indicators (rounded squares, shown even for 1 window) */
  windowCount?: number;
  activeWindowIndex?: number;
  pinnedWindowIndex?: number;
  windowVisibility?: boolean[];
  onSelectWindow?: (index: number) => void;
  /** Top-right pages-within-this-popup indicators (rotating circles, shown even for 1 page) */
  pageCount?: number;
  activePageIndex?: number;
  pagePinned?: boolean;
  pageManualTakeover?: boolean;
  pageAuto?: boolean;
  indicatorTone?: 'light' | 'dark';
  onSelectPage?: (index: number) => void;
  children: React.ReactNode;
}

/**
 * Unified GPU-composited Popup Chrome (Zero-Gap Rounded Border + Zero-Ghosting 60/120fps):
 * - During enter & exit transitions, shadow + translucent tint + slide content + hairline
 *   animate together inside a single GPU-composited `motion.div` with `backdrop-filter: none`.
 * - Content wrapper uses subtle 0.5px bleed inside clipped rounded shell + inset overlay stroke
 *   so rounded corners fit 100% flush against the slide image with zero visible seam.
 * - Top-left rounded squares & top-right rotating circles share exact top alignment, size, and tone.
 */
export const PopupChrome: React.FC<PopupChromeProps> = ({
  chrome,
  left,
  top,
  width,
  height,
  zIndex,
  exiting = false,
  blocked = false,
  initialMotion,
  animateMotion,
  transition,
  onClose,
  windowCount,
  activeWindowIndex = 0,
  pinnedWindowIndex = -1,
  windowVisibility,
  onSelectWindow,
  pageCount,
  activePageIndex = 0,
  pagePinned = false,
  pageManualTakeover = false,
  pageAuto = false,
  indicatorTone = 'light',
  onSelectPage,
  children,
}) => {
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (exiting) setSettled(false);
  }, [exiting]);

  const isPolygon = chrome.clipMode === 'polygon' && Boolean(chrome.clipPathCss);
  const clipStyle: {
    clipPath?: string;
    WebkitClipPath?: string;
    borderRadius?: string | number;
  } =
    isPolygon && chrome.clipPathCss
      ? { clipPath: chrome.clipPathCss, WebkitClipPath: chrome.clipPathCss, borderRadius: 0 }
      : { borderRadius: chrome.borderRadiusCss };

  const liveBlurActive = settled && !exiting && chrome.isFrosted && chrome.blurPx > 0;
  const controlEdgeAnchor = chrome.topRightOutside ? -6 : 8;
  const indicatorTop = controlEdgeAnchor + 32;
  const indicatorSideInset = controlEdgeAnchor;

  return (
    <div
      className="ds-popup-anchor"
      data-frosted={chrome.isFrosted ? 'true' : 'false'}
      data-clip-mode={chrome.clipMode}
      {...(blocked ? { inert: '' } : {})}
      style={{
        position: 'absolute',
        left,
        top,
        width,
        height,
        zIndex,
        pointerEvents: 'none',
      }}
    >
      {/* Settled Live Frosted Plate */}
      {liveBlurActive && (
        <div
          className="ds-popup-plate"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: blocked ? 'none' : 'auto',
            background: chrome.plateRgba,
            backdropFilter: `blur(${chrome.blurPx}px) saturate(140%)`,
            WebkitBackdropFilter: `blur(${chrome.blurPx}px) saturate(140%)`,
            ...clipStyle,
          }}
        />
      )}

      {/* Unified GPU-Composited Motion Shell */}
      <motion.div
        className="ds-popup-motion-shell"
        initial={initialMotion as React.ComponentProps<typeof motion.div>['initial']}
        animate={animateMotion as React.ComponentProps<typeof motion.div>['animate']}
        transition={transition}
        onAnimationComplete={() => {
          if (!exiting) setSettled(true);
        }}
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          willChange: settled && !exiting ? 'auto' : 'transform, opacity',
          backfaceVisibility: 'hidden',
          WebkitBackfaceVisibility: 'hidden',
          filter: isPolygon ? 'drop-shadow(0 18px 36px rgba(0, 0, 0, 0.48))' : undefined,
        }}
      >
        {/* Clipped Content + Zero-Gap Sub-Pixel Bleed */}
        <div
          className="ds-popup-content"
          style={{
            position: 'absolute',
            inset: 0,
            overflow: 'hidden',
            pointerEvents: blocked ? 'none' : 'auto',
            background: chrome.isFrosted && !liveBlurActive ? chrome.plateRgba : 'transparent',
            boxShadow: !isPolygon ? '0 18px 42px rgba(0, 0, 0, 0.48)' : undefined,
            ...clipStyle,
          }}
        >
          <div
            style={{
              position: 'absolute',
              inset: -0.5,
              width: 'calc(100% + 1px)',
              height: 'calc(100% + 1px)',
            }}
          >
            {children}
          </div>
        </div>

        {/* Inset Overlay Hairline Border (100% flush with clipped rounded corners, zero gap) */}
        {chrome.hairlineColor &&
          (isPolygon && chrome.svgPointsAttr ? (
            <svg
              className="ds-popup-stroke"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                overflow: 'visible',
              }}
            >
              <polygon
                points={chrome.svgPointsAttr}
                fill="none"
                stroke={chrome.hairlineColor}
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          ) : (
            <div
              className="ds-popup-stroke"
              style={{
                position: 'absolute',
                inset: 0,
                boxSizing: 'border-box',
                borderRadius: chrome.borderRadiusCss,
                border: `1px solid ${chrome.hairlineColor}`,
                pointerEvents: 'none',
              }}
            />
          ))}

        {/* Top-Left Rounded Squares for Independent Popup Windows (aligned with Top-Right circles) */}
        {windowCount !== undefined && windowCount >= 1 && !exiting && (
          <div
            className="ds-popup-win-squares"
            style={{
              pointerEvents: blocked ? 'none' : 'auto',
              top: indicatorTop,
              left: indicatorSideInset,
            }}
          >
            {Array.from({ length: windowCount }).map((_, idx) => {
              const isActive = idx === activeWindowIndex;
              const isPinned = idx === pinnedWindowIndex;
              const waiting = !isActive && windowVisibility?.[idx] === false;
              return (
                <button
                  key={idx}
                  type="button"
                  className="ds-popup-win-square"
                  data-state={isActive ? 'current' : waiting ? 'waiting' : 'visible'}
                  data-active={isActive ? 'true' : 'false'}
                  data-pinned={isPinned ? 'true' : 'false'}
                  data-tone={indicatorTone}
                  aria-label={`弹窗 ${idx + 1}${isActive ? isPinned ? '（已固定，点击解除）' : '（点击固定）' : waiting ? '（提前出场）' : '（切至前方）'}`}
                  title={
                    isPinned && isActive
                      ? `弹窗 ${idx + 1} / ${windowCount}（已固定，再次点击恢复计时）`
                      : isActive
                      ? `弹窗 ${idx + 1} / ${windowCount}（点击固定当前弹窗）`
                      : `切换到弹窗 ${idx + 1} / ${windowCount}`
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectWindow?.(idx);
                  }}
                >
                  <span className="ds-popup-win-square-frame" aria-hidden="true">
                    {isActive && (
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                        <rect className="ds-popup-square-gap" x="1" y="1" width="12" height="12" rx="2.5"
                          pathLength="100" stroke="currentColor" strokeWidth="2" strokeDasharray="93 7" />
                      </svg>
                    )}
                  </span>
                  <span className="ds-popup-win-square-core" />
                </button>
              );
            })}
          </div>
        )}

        {/* Unclipped small × close button (closes ONLY this popup window) */}
        {onClose && !exiting && (
          <button
            type="button"
            className="ds-popup-close-small"
            aria-label="关闭当前弹窗"
            title="关闭当前弹窗"
            style={{
              pointerEvents: blocked ? 'none' : 'auto',
              top: chrome.topRightOutside ? -6 : 8,
              right: chrome.topRightOutside ? -6 : 8,
              zIndex: 40,
            }}
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
          >
            <X size={14} strokeWidth={2.2} />
          </button>
        )}

        {/* Adaptive Rotating Transparent Page Indicator Rings below × (shown even for 1-page popups) */}
        {pageCount !== undefined && pageCount >= 1 && !exiting && (
          <div
            className="ds-popup-page-rings"
            style={{
              pointerEvents: blocked ? 'none' : 'auto',
              top: indicatorTop,
              right: indicatorSideInset,
            }}
          >
            {Array.from({ length: pageCount }).map((_, idx) => {
              const isActive = idx === activePageIndex;
              const last = idx === pageCount - 1;
              const stopped = isActive && (!pageAuto || pageManualTakeover || last);
              const isPinned = isActive && !stopped && pagePinned;
              const hint = !isActive ? '跳转到此页' : !pageAuto ? '手动翻页'
                : last ? '末页，保留当前画面' : pageManualTakeover ? '从本页重新计时'
                : isPinned ? '已固定，点击恢复剩余计时' : '点击固定在当前页';
              return (
                <button
                  key={idx}
                  type="button"
                  className="ds-popup-page-ring"
                  data-stopped={stopped}
                  data-takeover={isActive && pageManualTakeover}
                  data-last={last}
                  data-active={isActive ? 'true' : 'false'}
                  data-pinned={isPinned ? 'true' : 'false'}
                  data-tone={indicatorTone}
                  aria-label={`弹窗第 ${idx + 1} 页（${hint}）`}
                  title={`第 ${idx + 1} / ${pageCount} 页（${hint}）`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectPage?.(idx);
                  }}
                >
                  <span className="ds-popup-page-ring-spinner" />
                  <span className="ds-popup-page-ring-dot" />
                </button>
              );
            })}
          </div>
        )}
      </motion.div>
    </div>
  );
};
