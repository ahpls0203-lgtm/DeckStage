export function evalFormula(fmla: any, env: any): any;
export function hasPreset(name: any): boolean;
export function presetNames(): string[];
/**
 * Parse a <a:custGeom> element into a geometry definition.
 * @param {import('../util/xml.js').XNode} node
 */
export function customGeometryDef(node: import("../util/xml.js").XNode): {
    av: any;
    gd: any;
    rect: any[] | null;
    cxn: never[];
    paths: never[];
};
/** Parse adjust values from <a:avLst> of a prstGeom: {adj: 50000, ...}. */
export function parseAvLst(avLst: any): {};
/**
 * Compute a geometry.
 * @param {object} def geometry definition (preset or custom)
 * @param {number} wEmu shape width in EMU
 * @param {number} hEmu shape height in EMU
 * @param {object} adj adjust value overrides
 * @param {number} scale EMU -> output unit factor
 */
export function computeGeometry(def: object, wEmu: number, hEmu: number, adj?: object, scale?: number): {
    paths: {
        segs: {
            c: any;
            p: number[];
        }[];
        fill: any;
        stroke: any;
        extrusionOk: any;
    }[];
    textRect: {
        l: number;
        t: number;
        r: number;
        b: number;
    };
    cxn: any;
};
/** Preset geometry by name (null when unknown). */
export function presetGeometry(name: any, wEmu: any, hEmu: any, adj: any, scale: any): {
    paths: {
        segs: {
            c: any;
            p: number[];
        }[];
        fill: any;
        stroke: any;
        extrusionOk: any;
    }[];
    textRect: {
        l: number;
        t: number;
        r: number;
        b: number;
    };
    cxn: any;
} | null;
/** Preset text warp geometry (prstTxWarp) by name, null when unknown. */
export function textWarpGeometry(name: any, wEmu: any, hEmu: any, adj: any, scale: any): {
    paths: {
        segs: {
            c: any;
            p: number[];
        }[];
        fill: any;
        stroke: any;
        extrusionOk: any;
    }[];
    textRect: {
        l: number;
        t: number;
        r: number;
        b: number;
    };
    cxn: any;
} | null;
/** Flatten path segments to a polyline [x0, y0, x1, y1, ...]. */
export function segsToPolyline(segs: any, steps?: number): number[];
export function presetAdjustNames(name: any): any;
/** Serialize path segments to an SVG path data string. */
export function segsToSvg(segs: any, dx?: number, dy?: number): string;
/** Bounding box of path segments (control points included). */
export function segsBounds(segs: any): {
    x: number;
    y: number;
    w: number;
    h: number;
};
/**
 * Tangent information at the ends of the open sub-paths of a path:
 * [{x, y, angle}] for the start (pointing outwards) and the end.
 */
export function pathEnds(segs: any): {
    start: {
        x: any;
        y: any;
        angle: number;
    };
    end: {
        x: any;
        y: any;
        angle: number;
    };
} | null;
//# sourceMappingURL=geometry.d.ts.map