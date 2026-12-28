import React, { useEffect, useId, useRef, useState } from 'react';
import type { NormalizedPoint } from '@deckstage/project';

export interface VertexShapeEditorProps {
  points: NormalizedPoint[];
  width: number;
  height: number;
  accentColor?: string;
  onCommitPoints: (nextPoints: NormalizedPoint[]) => void;
  onExit: () => void;
}

const MAX_VERTICES = 24;
const MIN_VERTICES = 3;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function snapValue(v: number, threshold = 0.025): number {
  for (const target of [0, 0.5, 1]) {
    if (Math.abs(v - target) <= threshold) return target;
  }
  return v;
}

function applyShiftConstraint(
  pt: NormalizedPoint,
  prev: NormalizedPoint
): NormalizedPoint {
  const dx = pt.x - prev.x;
  const dy = pt.y - prev.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.001) return pt;
  const angle = Math.atan2(dy, dx);
  const snappedAngle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: clamp01(snapValue(prev.x + Math.cos(snappedAngle) * dist)),
    y: clamp01(snapValue(prev.y + Math.sin(snappedAngle) * dist)),
  };
}

function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

function pointsToSvgStr(pts: NormalizedPoint[], w: number, h: number): string {
  return pts.map((p) => `${(p.x * w).toFixed(1)},${(p.y * h).toFixed(1)}`).join(' ');
}

/**
 * Lightweight Adobe Illustrator-style Direct-Selection / Pen Vertex Editor.
 * - Uses setPointerCapture + rAF direct SVG DOM mutation during drag (0 React re-renders per frame)
 * - Commits history exactly ONCE on pointerup, midpoint insert, or vertex delete
 * - Renders a single SVG <mask> ghost preview over the existing SlideRenderer (0 extra decoders)
 * - Shift locks 0°/45°/90° & snaps to edges/center; Backspace/double-click deletes vertex (min 3)
 */
export const VertexShapeEditor: React.FC<VertexShapeEditorProps> = ({
  points,
  width,
  height,
  accentColor = '#3B82F6',
  onCommitPoints,
  onExit,
}) => {
  const maskId = useId();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const polygonRef = useRef<SVGPolygonElement | null>(null);
  const maskPolyRef = useRef<SVGPolygonElement | null>(null);
  const handleRefs = useRef<Array<SVGGElement | null>>([]);

  const livePointsRef = useRef<NormalizedPoint[]>(points);
  const draggingIdxRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<{
    index: number;
    midX: number;
    midY: number;
  } | null>(null);

  useEffect(() => {
    livePointsRef.current = points;
  }, [points]);

  // Keyboard Backspace/Delete removes selected vertex; Esc exits vertex mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onExit();
        return;
      }
      if (
        (e.key === 'Backspace' || e.key === 'Delete') &&
        selectedIdx !== null &&
        livePointsRef.current.length > MIN_VERTICES
      ) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        e.stopPropagation();
        const next = livePointsRef.current.filter((_, idx) => idx !== selectedIdx);
        livePointsRef.current = next;
        setSelectedIdx(null);
        onCommitPoints(next);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [selectedIdx, onCommitPoints, onExit]);

  const flushDom = () => {
    rafIdRef.current = null;
    const pts = livePointsRef.current;
    const str = pointsToSvgStr(pts, width, height);
    polygonRef.current?.setAttribute('points', str);
    maskPolyRef.current?.setAttribute('points', str);
    pts.forEach((p, idx) => {
      const g = handleRefs.current[idx];
      if (g) {
        g.setAttribute('transform', `translate(${(p.x * width).toFixed(1)}, ${(p.y * height).toFixed(1)})`);
      }
    });
  };

  const getNormPos = (clientX: number, clientY: number): NormalizedPoint => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0.5, y: 0.5 };
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    };
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingIdxRef.current !== null) {
      const idx = draggingIdxRef.current;
      const pts = [...livePointsRef.current];
      let nextPt = getNormPos(e.clientX, e.clientY);
      if (e.shiftKey && pts.length >= 2) {
        const prev = pts[(idx - 1 + pts.length) % pts.length];
        nextPt = applyShiftConstraint(nextPt, prev);
      } else {
        nextPt = {
          x: snapValue(nextPt.x, 0.015),
          y: snapValue(nextPt.y, 0.015),
        };
      }
      pts[idx] = nextPt;
      livePointsRef.current = pts;
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(flushDom);
      }
      return;
    }

    // Hover edge midpoint detection (< 10px) for "+" vertex insertion
    if (livePointsRef.current.length >= MAX_VERTICES) {
      if (hoveredEdge) setHoveredEdge(null);
      return;
    }
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const pts = livePointsRef.current;
    let best: { index: number; dist: number; midX: number; midY: number } | null = null;

    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ax = a.x * width;
      const ay = a.y * height;
      const bx = b.x * width;
      const by = b.y * height;
      // Ignore near existing vertices
      if (Math.hypot(px - ax, py - ay) < 14 || Math.hypot(px - bx, py - by) < 14) continue;
      const d = pointToSegmentDistance(px, py, ax, ay, bx, by);
      if (d < 10 && (!best || d < best.dist)) {
        best = { index: i, dist: d, midX: (ax + bx) / 2, midY: (ay + by) / 2 };
      }
    }
    if (best) {
      setHoveredEdge({ index: best.index, midX: best.midX, midY: best.midY });
    } else if (hoveredEdge) {
      setHoveredEdge(null);
    }
  };

  const handleSvgPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingIdxRef.current !== null) {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        flushDom();
      }
      draggingIdxRef.current = null;
      try {
        svgRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      onCommitPoints([...livePointsRef.current]);
    }
  };

  const insertMidpointVertex = (edgeIndex: number) => {
    const pts = livePointsRef.current;
    if (pts.length >= MAX_VERTICES) return;
    const a = pts[edgeIndex];
    const b = pts[(edgeIndex + 1) % pts.length];
    const mid: NormalizedPoint = {
      x: clamp01((a.x + b.x) / 2),
      y: clamp01((a.y + b.y) / 2),
    };
    const next = [...pts.slice(0, edgeIndex + 1), mid, ...pts.slice(edgeIndex + 1)];
    livePointsRef.current = next;
    setSelectedIdx(edgeIndex + 1);
    setHoveredEdge(null);
    onCommitPoints(next);
  };

  const svgPoints = pointsToSvgStr(points, width, height);

  return (
    <svg
      ref={svgRef}
      width={width}
      height={height}
      onPointerMove={handleSvgPointerMove}
      onPointerUp={handleSvgPointerUp}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'visible',
        zIndex: 60,
        cursor: draggingIdxRef.current !== null ? 'grabbing' : 'crosshair',
      }}
    >
      <defs>
        <mask id={maskId}>
          <rect x="0" y="0" width={width} height={height} fill="white" />
          <polygon ref={maskPolyRef} points={svgPoints} fill="black" />
        </mask>
      </defs>

      {/* Single-SVG translucent ghost mask over cropped-out areas (zero extra SlideRenderer!) */}
      <rect
        x="0"
        y="0"
        width={width}
        height={height}
        fill="rgba(5, 5, 7, 0.56)"
        mask={`url(#${maskId})`}
        style={{ pointerEvents: 'none' }}
      />

      {/* Active polygon outline */}
      <polygon
        ref={polygonRef}
        points={svgPoints}
        fill="none"
        stroke={accentColor}
        strokeWidth="2"
        strokeDasharray="5 3"
        style={{ pointerEvents: 'none' }}
      />

      {/* Hover midpoint "+" handle for adding a vertex */}
      {hoveredEdge && (
        <g
          transform={`translate(${hoveredEdge.midX.toFixed(1)}, ${hoveredEdge.midY.toFixed(1)})`}
          style={{ cursor: 'pointer' }}
          onPointerDown={(e) => {
            e.stopPropagation();
            insertMidpointVertex(hoveredEdge.index);
          }}
        >
          <circle r="9" fill={accentColor} stroke="#FFFFFF" strokeWidth="1.5" />
          <line x1="-4" y1="0" x2="4" y2="0" stroke="#FFFFFF" strokeWidth="1.8" />
          <line x1="0" y1="-4" x2="0" y2="4" stroke="#FFFFFF" strokeWidth="1.8" />
        </g>
      )}

      {/* Draggable Vertex Handles (7px visual dot, 16px hit target) */}
      {points.map((p, idx) => {
        const isSel = selectedIdx === idx;
        return (
          <g
            key={`v_${idx}`}
            ref={(el) => {
              handleRefs.current[idx] = el;
            }}
            transform={`translate(${(p.x * width).toFixed(1)}, ${(p.y * height).toFixed(1)})`}
            style={{ cursor: 'grab' }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setSelectedIdx(idx);
              draggingIdxRef.current = idx;
              svgRef.current?.setPointerCapture(e.pointerId);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (livePointsRef.current.length <= MIN_VERTICES) return;
              const next = livePointsRef.current.filter((_, i) => i !== idx);
              livePointsRef.current = next;
              setSelectedIdx(null);
              onCommitPoints(next);
            }}
          >
            {/* 16px invisible hit target */}
            <circle r="8" fill="transparent" />
            {/* 7px crisp Linear × Apple Pro handle */}
            <circle
              r={isSel ? 5 : 4}
              fill={isSel ? accentColor : '#FFFFFF'}
              stroke={isSel ? '#FFFFFF' : accentColor}
              strokeWidth="2"
            />
          </g>
        );
      })}
    </svg>
  );
};
