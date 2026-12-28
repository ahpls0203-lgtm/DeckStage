export function runCss(st: any, rc: any, o?: {}): string;
/**
 * Render paragraphs of a text body.
 * @param {object} tb text body model
 */
export function paragraphsHtml(tb: object, rc: any, o?: {}): string;
/**
 * Render a text body positioned in a box.
 * @param {object} tb text body model
 * @param {{x:number,y:number,w:number,h:number}} box text rectangle (local px)
 * @param {object} o {flipH, flipV, rot, shapeEffects}
 */
export function textBodyHtml(tb: object, box: {
    x: number;
    y: number;
    w: number;
    h: number;
}, rc: any, o?: object): string;
//# sourceMappingURL=text.d.ts.map