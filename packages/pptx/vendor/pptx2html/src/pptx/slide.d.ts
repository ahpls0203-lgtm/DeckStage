/** Choose the branch of an mc:AlternateContent element. */
export function chooseAlternate(node: any, prefer?: {}): any;
export function makeDocHelpers(doc: any): void;
/** Per-slide builder. */
export class SlideBuilder {
    constructor(doc: any, info: any);
    doc: any;
    info: any;
    part: any;
    root: any;
    layout: any;
    master: any;
    baseCtx: any;
    idSeq: number;
    ctxFor(part: any): any;
    build(): {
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
    };
    background(): {
        fill: any;
        effects: {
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
    } | {
        fill: any;
        effects?: undefined;
    };
    notes(): string | null;
    /** Parse a shape tree (spTree / grpSp). */
    tree(tree: any, ctx: any, o: any): any[];
    element(node: any, ctx: any, o: any): any;
    /** Common non-visual info and the placeholder inheritance chain. */
    common(node: any, ctx: any, o: any): {
        el: {
            id: any;
            name: any;
            descr: any;
            hidden: boolean;
            layer: any;
            ph: {
                type: any;
                idx: string | null;
                hasCustomPrompt: any;
                orient: any;
                sz: any;
            } | null;
            domId: string;
        };
        chain: {
            node: any;
            ctx: any;
        }[];
    };
    /** Resolve transform from the chain. */
    transform(chain: any, spPrName?: string): {
        x: any;
        y: any;
        cx: any;
        cy: any;
        chx: any;
        chy: any;
        chcx: any;
        chcy: any;
        rot: number;
        flipH: any;
        flipV: any;
        hasOff: boolean;
    } | null;
    applyXfrm(el: any, xf: any, o: any): void;
    geometry(chain: any, el: any, spPrName?: string): {
        paths?: {
            segs: {
                c: any;
                p: number[];
            }[];
            fill: any;
            stroke: any;
            extrusionOk: any;
        }[] | undefined;
        textRect?: {
            l: number;
            t: number;
            r: number;
            b: number;
        } | undefined;
        cxn?: any;
        name: any;
        adj: {};
    } | {
        paths?: {
            segs: {
                c: any;
                p: number[];
            }[];
            fill: any;
            stroke: any;
            extrusionOk: any;
        }[] | undefined;
        textRect?: {
            l: number;
            t: number;
            r: number;
            b: number;
        } | undefined;
        cxn?: any;
        name: string;
    };
    /** Visual properties (fill, line, effects) from spPr chain and style. */
    visual(chain: any, el: any, spPrName?: string): void;
    /** Text body with the full inheritance chain. */
    text(chain: any, el: any, o: any, ctx: any): {
        body: {
            lIns: number;
            tIns: number;
            rIns: number;
            bIns: number;
            anchor: any;
            anchorCtr: boolean;
            wrap: any;
            vert: any;
            rot: number;
            upright: boolean;
            numCol: number;
            spcCol: number;
            rtlCol: boolean;
            autofit: {
                type: string;
                fontScale: number;
                lnSpcReduction: number;
            };
            warp: any;
            fromWordArt: boolean;
            vertOverflow: any;
            horzOverflow: any;
        };
        paragraphs: {
            index: number;
            lvl: number;
            align: any;
            marL: number;
            marR: number;
            indent: number;
            rtl: boolean;
            defTab: number;
            lnSpc: {
                pct: number;
                pt?: undefined;
            } | {
                pt: number;
                pct?: undefined;
            } | null;
            spcBef: {
                pct: number;
                pt?: undefined;
            } | {
                pt: number;
                pct?: undefined;
            } | null;
            spcAft: {
                pct: number;
                pt?: undefined;
            } | {
                pt: number;
                pct?: undefined;
            } | null;
            fontAlgn: any;
            eaLnBrk: boolean;
            latinLnBrk: boolean;
            tabs: never[];
            bullet: null;
            runs: ({
                kind: string;
                style: {
                    size: number;
                    bold: boolean;
                    italic: boolean;
                    underline: any;
                    strike: any;
                    cap: any;
                    spacing: number;
                    baseline: number;
                    kern: number;
                    lang: any;
                    latin: any;
                    ea: any;
                    cs: any;
                    sym: any;
                    fill: null;
                    outline: null;
                    effects: null;
                    highlight: null;
                    uLine: null;
                    uFill: null;
                };
                text?: undefined;
                field?: undefined;
                link?: undefined;
                hover?: undefined;
            } | {
                kind: string;
                text: any;
                style: {
                    size: number;
                    bold: boolean;
                    italic: boolean;
                    underline: any;
                    strike: any;
                    cap: any;
                    spacing: number;
                    baseline: number;
                    kern: number;
                    lang: any;
                    latin: any;
                    ea: any;
                    cs: any;
                    sym: any;
                    fill: null;
                    outline: null;
                    effects: null;
                    highlight: null;
                    uLine: null;
                    uFill: null;
                };
                field: any;
                link: {
                    action: any;
                    tooltip: any;
                    url: null;
                    slidePart: null;
                    jump: null;
                    useTextColor: boolean;
                } | null;
                hover: {
                    action: any;
                    tooltip: any;
                    url: null;
                    slidePart: null;
                    jump: null;
                    useTextColor: boolean;
                } | null;
            })[];
            endStyle: {
                size: number;
                bold: boolean;
                italic: boolean;
                underline: any;
                strike: any;
                cap: any;
                spacing: number;
                baseline: number;
                kern: number;
                lang: any;
                latin: any;
                ea: any;
                cs: any;
                sym: any;
                fill: null;
                outline: null;
                effects: null;
                highlight: null;
                uLine: null;
                uFill: null;
            };
        }[];
    } | null;
    shape(node: any, ctx: any, o: any, isConnector: any): {
        id: any;
        name: any;
        descr: any;
        hidden: boolean;
        layer: any;
        ph: {
            type: any;
            idx: string | null;
            hasCustomPrompt: any;
            orient: any;
            sz: any;
        } | null;
        domId: string;
    } | null;
    picture(node: any, ctx: any, o: any): {
        id: any;
        name: any;
        descr: any;
        hidden: boolean;
        layer: any;
        ph: {
            type: any;
            idx: string | null;
            hasCustomPrompt: any;
            orient: any;
            sz: any;
        } | null;
        domId: string;
    } | null;
    mediaInfo(nvPr: any, ctx: any): {
        kind: string;
        src: any;
    } | null;
    group(node: any, ctx: any, o: any): {
        id: any;
        name: any;
        descr: any;
        hidden: boolean;
        layer: any;
        ph: {
            type: any;
            idx: string | null;
            hasCustomPrompt: any;
            orient: any;
            sz: any;
        } | null;
        domId: string;
    } | null;
    graphicFrame(node: any, ctx: any, o: any): any;
    ole(gd: any, ctx: any, o: any, el: any, chain: any): any;
    /** Preview picture of a legacy object: the VML shape with the given spid. */
    vmlImage(spid: any, ctx: any): any;
    /** VML shape by spid: its preview image and CSS-like position in px. */
    vmlShape(spid: any, ctx: any): {
        image: any;
        box: {};
    } | null;
    /** ActiveX controls: shown with their preview picture. */
    controls(node: any, ctx: any): {
        id: any;
        name: any;
        descr: any;
        hidden: boolean;
        layer: any;
        ph: {
            type: any;
            idx: string | null;
            hasCustomPrompt: any;
            orient: any;
            sz: any;
        } | null;
        domId: string;
    }[];
    diagram(gd: any, ctx: any, o: any, el: any): any;
    diagramTextFallback(dataRel: any, ctx: any, el: any): any;
    lockedCanvas(lc: any, ctx: any, o: any, el: any): any;
    lockedShape(node: any, ctx: any, o: any): {
        id: any;
        name: any;
        descr: any;
        hidden: boolean;
        layer: any;
        ph: {
            type: any;
            idx: string | null;
            hasCustomPrompt: any;
            orient: any;
            sz: any;
        } | null;
        domId: string;
    } | null;
    contentPart(node: any, ctx: any, o: any): null;
}
import { parseFillNode } from './fill.js';
import { fillChild } from './fill.js';
export { parseFillNode, fillChild };
//# sourceMappingURL=slide.d.ts.map