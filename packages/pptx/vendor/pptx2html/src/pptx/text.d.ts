/** Collect a run properties element (a:rPr, a:defRPr, a:endParaRPr) into a bag. */
export function rPrBag(node: any): {
    fill: any;
    ln: any;
    effectLst: any;
    highlight: any;
    uLn: any;
    uFill: any;
    latin: any;
    latinPitch: any;
    ea: any;
    cs: any;
    sym: any;
    hlinkClick: any;
    hlinkMouseOver: any;
    rtlRun: any;
};
/** Collect paragraph properties (a:pPr, a:lvlNpPr, a:defPPr) into a bag. */
export function pPrBag(node: any): {
    lnSpc: any;
    spcBef: any;
    spcAft: any;
    buClr: any;
    buSz: any;
    buFont: any;
    bu: any;
    tabLst: any;
    defRPr: {
        fill: any;
        ln: any;
        effectLst: any;
        highlight: any;
        uLn: any;
        uFill: any;
        latin: any;
        latinPitch: any;
        ea: any;
        cs: any;
        sym: any;
        hlinkClick: any;
        hlinkMouseOver: any;
        rtlRun: any;
    };
};
export function mergePBags(a: any, b: any): any;
/** Parse an a:lstStyle (or p:titleStyle, p:bodyStyle, defaultTextStyle) into level bags. */
export function listStyle(node: any): {
    def: null;
    lvls: never[];
} | null;
/** Merge a chain of list styles (low priority first) for a given level (0-8). */
export function levelBag(chain: any, lvl: any): {};
export function bodyPrBag(node: any): {
    autofit: any;
    warp: any;
    scene3d: any;
    sp3d: any;
    flatTx: any;
};
/** Resolve merged bodyPr bag into a body model. */
export function resolveBodyPr(bag: any): {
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
/** Resolve a run property bag into a run style model. */
export function resolveRunProps(bag: any, ctx: any, opts?: {}): {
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
/** Hyperlink model from a:hlinkClick / p:cNvPr hlinkClick. */
export function parseHyperlink(node: any, ctx: any): {
    action: any;
    tooltip: any;
    url: null;
    slidePart: null;
    jump: null;
    useTextColor: boolean;
} | null;
/** Auto-numbering formatter (ST_TextAutonumberScheme). */
export function autoNumber(scheme: any, n: any): any;
/** Format the current date for a datetimeN field. */
export function formatDateField(type: any, date: any, lang: any): string;
/**
 * Parse a text body.
 * @param {import('../util/xml.js').XNode} txBody p:txBody / a:txBody / c:rich
 * @param {import('./context.js').Ctx} ctx
 * @param {object} o
 *   chain: list styles, low priority first (excluding the body's own lstStyle)
 *   bodyChain: bodyPr bags, low priority first (excluding the body's own)
 *   fontRef: {font, color} from shape style
 *   slideNumber: number for slidenum fields
 */
export function parseTextBody(txBody: import("../util/xml.js").XNode, ctx: import("./context.js").Ctx, o?: object): {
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
/** Whether a text body has any visible text. */
export function hasVisibleText(tb: any): any;
/** Font reference from a shape style (<a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef>). */
export function fontRefInfo(styleNode: any, ctx: any): {
    font: string | null;
    color: {
        r: any;
        g: any;
        b: any;
        a: any;
    } | null;
    style: {
        def: {
            defRPr: {
                latin: string;
                ea: string;
                cs: string;
                fill: {
                    name: string;
                    local: string;
                    attrs: {};
                    children: any[];
                    child(): null;
                    all(): never[];
                };
            };
        };
        lvls: never[];
    };
} | null;
//# sourceMappingURL=text.d.ts.map