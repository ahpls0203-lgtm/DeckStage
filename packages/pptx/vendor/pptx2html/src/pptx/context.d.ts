export class Diagnostics {
    /** @type {Map<string, {kind: string, message: string, count: number, parts: Set<string>}>} */
    items: Map<string, {
        kind: string;
        message: string;
        count: number;
        parts: Set<string>;
    }>;
    add(kind: any, message: any, part: any): void;
    list(): {
        kind: string;
        message: string;
        count: number;
        parts: string[];
    }[];
    /** Items of a kind ("unsupported", "approx", "error", "missing"). */
    ofKind(kind: any): {
        kind: string;
        message: string;
        count: number;
        parts: string[];
    }[];
}
/** Media registry: every binary part referenced by the deck. */
export class MediaRegistry {
    constructor(pkg: any);
    pkg: any;
    /** @type {Map<string, object>} */
    items: Map<string, object>;
    externals: Map<any, any>;
    /** Register an internal part, returns a media descriptor. */
    part(partName: any): object | null;
    external(url: any, kind: any): any;
    bytes(id: any): any;
}
export class Ctx {
    /**
     * @param {object} doc document level state ({pkg, media, diag, options, ...})
     * @param {string} part current part name (used to resolve relationships)
     */
    constructor(doc: object, part: string);
    doc: object;
    part: string;
    theme: any;
    scheme: any;
    clrMap: any;
    phClr: any;
    groupFill: any;
    /** Shallow copy with overrides. */
    with(o: any): any;
    get pkg(): any;
    color(node: any): {
        r: any;
        g: any;
        b: any;
        a: any;
    } | null;
    rel(id: any): any;
    /** Resolve an image relationship to a media descriptor. */
    image(id: any): any;
    /** Resolve any binary relationship (media, audio, video). */
    mediaRel(id: any, kind: any): any;
    note(kind: any, message: any): void;
}
//# sourceMappingURL=context.d.ts.map