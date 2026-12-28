/**
 * @typedef {object} LoadOptions
 * @property {boolean} [includeHidden] render hidden shapes
 * @property {boolean} [liveDates] update date fields to the current date (default true)
 * @property {boolean} [strict] rethrow parse errors
 * @property {number[]} [slides] only build these (0-based) slide indices
 */
/**
 * Parse a PPTX file into a presentation model.
 * @param {ArrayBuffer|Uint8Array} data
 * @param {LoadOptions} [options]
 */
export function loadPresentation(data: ArrayBuffer | Uint8Array, options?: LoadOptions): {
    width: number;
    height: number;
    slides: ({
        index: any;
        number: any;
        part: any;
        hidden: boolean;
        name: any;
        layoutName: any;
        layoutType: any;
        background: null;
        elements: never[];
        timing: null;
        transition: null;
        notes: null;
    } | {
        index: number;
        number: number;
        part: any;
        elements: never[];
        background: null;
        error: any;
    })[];
    slideCount: number;
    sections: {
        name: any;
        slides: number[];
    }[];
    customShows: {
        id: any;
        name: any;
        slides: number[];
    }[];
    show: {
        loop: boolean;
        kiosk: boolean;
        useTimings: boolean;
        showNarration: boolean;
        showAnimation: boolean;
    };
    fonts: {
        typeface: any;
        variants: {};
    }[];
    props: {};
    thumbnail: object | null;
    media: MediaRegistry;
    diagnostics: Diagnostics;
    parseTime: number;
};
export type LoadOptions = {
    /**
     * render hidden shapes
     */
    includeHidden?: boolean | undefined;
    /**
     * update date fields to the current date (default true)
     */
    liveDates?: boolean | undefined;
    /**
     * rethrow parse errors
     */
    strict?: boolean | undefined;
    /**
     * only build these (0-based) slide indices
     */
    slides?: number[] | undefined;
};
import { MediaRegistry } from './context.js';
import { Diagnostics } from './context.js';
//# sourceMappingURL=presentation.d.ts.map