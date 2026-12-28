/** Find the fill element inside a properties container (spPr, bgPr, rPr, tcPr...). */
export function fillChild(container: any): any;
/**
 * Parse a fill element.
 * @param {import('../util/xml.js').XNode} node a fill element (a:solidFill, ...)
 * @param {import('./context.js').Ctx} ctx
 */
export function parseFillNode(node: import("../util/xml.js").XNode, ctx: import("./context.js").Ctx): any;
/** Parse a (a:|p:)blipFill element into a picture fill. */
export function parseBlipFill(node: any, ctx: any): {
    type: string;
    image: null;
    srcRect: {
        l: number;
        t: number;
        r: number;
        b: number;
    } | null;
    rotWithShape: any;
    dpi: any;
    alpha: number;
    effects: never[];
};
/** Parse the fill of a properties container; returns undefined when not specified. */
export function parseFill(container: any, ctx: any): any;
/**
 * Parse an a:ln element into a partial line model (only specified fields).
 */
export function parseLine(ln: any, ctx: any): {
    w: number;
    cap: any;
    cmpd: any;
    algn: any;
    fill: any;
    dash: any;
    custDash: any;
    join: string;
    miterLimit: number;
    head: {
        type: any;
        w: any;
        len: any;
    };
    tail: {
        type: any;
        w: any;
        len: any;
    };
} | null;
/** Merge partial line models (later arguments override earlier ones). */
export function mergeLines(...parts: any[]): {};
/** Finalise a merged line: returns null when there is no visible line. */
export function finalizeLine(l: any): {
    w: number;
    fill: any;
    dash: any;
    custDash: any;
    cap: any;
    cmpd: any;
    algn: any;
    join: any;
    miterLimit: any;
    head: any;
    tail: any;
} | null;
/** Parse an a:effectLst element. */
export function parseEffects(lst: any, ctx: any): {
    outerShadow: {
        color: {
            r: any;
            g: any;
            b: any;
            a: any;
        };
        blur: number;
        dx: number;
        dy: number;
        dist: number;
        dir: number;
    };
    innerShadow: {
        color: {
            r: any;
            g: any;
            b: any;
            a: any;
        };
        blur: number;
        dx: number;
        dy: number;
        dist: number;
        dir: number;
    };
    glow: {
        rad: number;
        color: {
            r: any;
            g: any;
            b: any;
            a: any;
        };
    };
    softEdge: {
        rad: number;
    };
    reflection: {
        blur: number;
        stA: number;
        stPos: number;
        endA: number;
        endPos: number;
        dist: number;
        dir: number;
        fadeDir: number;
        sx: number;
        sy: number;
        algn: any;
    };
    blur: {
        rad: number;
        grow: any;
    };
    fillOverlay: {
        blend: any;
        fill: any;
    };
} | null;
/** Colour of a style reference (a:fillRef etc.). */
export function refColor(ref: any, ctx: any): {
    r: any;
    g: any;
    b: any;
    a: any;
} | null;
/** Resolve a fill from a theme style reference (<a:fillRef idx="2"><a:schemeClr val="accent1"/></a:fillRef>). */
export function fillFromRef(ref: any, ctx: any): any;
export function lineFromRef(ref: any, ctx: any): {
    w: number;
    cap: any;
    cmpd: any;
    algn: any;
    fill: any;
    dash: any;
    custDash: any;
    join: string;
    miterLimit: number;
    head: {
        type: any;
        w: any;
        len: any;
    };
    tail: {
        type: any;
        w: any;
        len: any;
    };
} | {
    fill: {
        type: string;
        color: {
            r: any;
            g: any;
            b: any;
            a: any;
        };
    };
    w: number;
} | null;
export function effectsFromRef(ref: any, ctx: any): {
    outerShadow: {
        color: {
            r: any;
            g: any;
            b: any;
            a: any;
        };
        blur: number;
        dx: number;
        dy: number;
        dist: number;
        dir: number;
    };
    innerShadow: {
        color: {
            r: any;
            g: any;
            b: any;
            a: any;
        };
        blur: number;
        dx: number;
        dy: number;
        dist: number;
        dir: number;
    };
    glow: {
        rad: number;
        color: {
            r: any;
            g: any;
            b: any;
            a: any;
        };
    };
    softEdge: {
        rad: number;
    };
    reflection: {
        blur: number;
        stA: number;
        stPos: number;
        endA: number;
        endPos: number;
        dist: number;
        dir: number;
        fadeDir: number;
        sx: number;
        sy: number;
        algn: any;
    };
    blur: {
        rad: number;
        grow: any;
    };
    fillOverlay: {
        blend: any;
        fill: any;
    };
} | null;
export const FILL_NODES: Set<string>;
//# sourceMappingURL=fill.d.ts.map