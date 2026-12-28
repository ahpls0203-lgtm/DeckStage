/** Parse dgm:dataModel into a tree of nodes with their transitions. */
export function parseDataModel(root: any): {
    doc: any;
    pts: Map<any, any>;
    pres: Map<any, any>;
};
/**
 * Lay out a diagram.
 * @param {object} parts {data, layout, style, colors} XML roots
 * @param {number} w frame width (px)
 * @param {number} h frame height (px)
 * @param {object} ctx colour context of the slide
 * @returns {XNode|null} a dsp:spTree with the diagram shapes
 */
/** Debug helper: the layout tree of a diagram. */
export function debugLayout(parts: any, w: any, h: any): string;
export function layoutDiagram(parts: any, w: any, h: any, ctx: any): XNode | null;
import { XNode } from '../util/xml.js';
//# sourceMappingURL=engine.d.ts.map