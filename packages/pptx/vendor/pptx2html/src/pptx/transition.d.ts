/**
 * @param {import('../util/xml.js').XNode} sld p:sld
 */
export function parseTransition(sld: import("../util/xml.js").XNode, ctx: any): {
    type: string;
    dur: any;
    advClick: boolean;
    advTm: number | null;
    sound: null;
    loopSound: boolean;
    stopSound: boolean;
} | null;
//# sourceMappingURL=transition.d.ts.map