/** Rough text width estimate (no DOM needed). */
export function textWidth(str: any, sizePx: any, bold: any): number;
/** Automatic value axis scaling (Excel-like). */
export function autoScale(dmin: any, dmax: any, opts?: {}): {
    min: any;
    max: any;
    unit: any;
};
/** Least squares trend line fitting. Returns f(x) or null. */
export function fitTrend(t: any, data: any): ((x: any) => number) | null;
/** Render a chart element to SVG markup. */
export function chartHtml(el: any, rc: any): string;
export { applyTransforms };
import { applyTransforms } from '../pptx/color.js';
//# sourceMappingURL=render.d.ts.map