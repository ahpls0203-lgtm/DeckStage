/** Bitmap rows for a preset pattern name. */
export function patternBits(prst: any): any;
export function patternSvgMarkup(fill: any): string;
/**
 * Picture (blip) placement inside a box.
 * Returns {x, y, w, h} of the full image rectangle, for stretch mode.
 */
export function blipRect(fill: any, w: any, h: any): {
    x: number;
    y: number;
    w: number;
    h: number;
    clip: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
};
/** SVG <image> markup for a picture fill in a box. */
export function blipImageMarkup(fill: any, w: any, h: any, rc: any, defs: any): string | null;
/**
 * Convert a fill to an SVG paint.
 * @returns {{paint: string, opacity?: number}}
 * @param {object} o {rot, w, h} shape rotation for rotWithShape="0" handling
 */
export function svgPaint(fill: any, w: any, h: any, rc: any, defs: any, o?: object): {
    paint: string;
    opacity?: number;
};
/** CSS background for a fill (used by text runs, table cells, backgrounds). */
export function cssBackground(fill: any, rc: any, w?: number, h?: number): string;
/** A representative solid colour for a fill (for text colour fallbacks). */
export function fillColor(fill: any): any;
//# sourceMappingURL=paint.d.ts.map