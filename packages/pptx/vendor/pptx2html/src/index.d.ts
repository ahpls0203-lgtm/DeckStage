/**
 * Convert a PPTX file to a standalone HTML document.
 * @param {ArrayBuffer|Uint8Array} data PPTX bytes
 * @param {object} [options]
 * @param {'deck'|'list'} [options.mode] presentation player (default) or a static list of slides
 * @param {boolean} [options.player] embed the runtime player (default true)
 * @param {string} [options.title] document title
 * @param {(media: object) => string} [options.mediaUrl] custom URL for images/media (default: data URIs)
 * @returns {{html: string, presentation: object, diagnostics: object[]}}
 */
export function convert(data: ArrayBuffer | Uint8Array, options?: {
    mode?: "deck" | "list" | undefined;
    player?: boolean | undefined;
    title?: string | undefined;
    mediaUrl?: ((media: object) => string) | undefined;
}): {
    html: string;
    presentation: object;
    diagnostics: object[];
};
export { BASE_CSS } from "./render/styles.js";
export const version: "1.0.0";
import { loadPresentation } from './pptx/presentation.js';
import { renderDocument } from './render/document.js';
import { renderSlides } from './render/document.js';
import { playerData } from './render/document.js';
export { loadPresentation, renderDocument, renderSlides, playerData };
//# sourceMappingURL=index.d.ts.map