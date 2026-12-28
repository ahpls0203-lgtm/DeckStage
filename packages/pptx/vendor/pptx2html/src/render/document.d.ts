/** Data consumed by the runtime player (timing, transitions, notes...). */
export function playerData(pres: any, rc: any): any;
/**
 * Render all slides.
 * @returns {{slides: string[], css: string, data: object, rc: RenderContext}}
 */
export function renderSlides(pres: any, opts?: {}): {
    slides: string[];
    css: string;
    data: object;
    rc: RenderContext;
};
/**
 * Render a standalone HTML document.
 * @param {object} pres presentation model
 * @param {object} opts
 *   title: document title
 *   player: runtime script source (string) to embed; omit for a static page
 *   mode: 'deck' (presentation) or 'list' (all slides stacked)
 */
export function renderDocument(pres: object, opts?: object): string;
import { RenderContext } from './context.js';
//# sourceMappingURL=document.d.ts.map