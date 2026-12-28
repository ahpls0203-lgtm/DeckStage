export function parseColorScheme(node: any, base?: {
    dk1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    lt1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    dk2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    lt2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent3: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent4: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent5: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent6: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    hlink: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    folHlink: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
}): {
    dk1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    lt1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    dk2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    lt2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent3: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent4: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent5: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    accent6: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    hlink: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    folHlink: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
};
export namespace DEFAULT_SCHEME {
    let dk1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let lt1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let dk2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let lt2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let accent1: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let accent2: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let accent3: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let accent4: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let accent5: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let accent6: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let hlink: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
    let folHlink: {
        r: number;
        g: number;
        b: number;
        a: number;
    };
}
export class Theme {
    /** @param {import('../util/xml.js').XNode|null} root a:theme element */
    constructor(root: import("../util/xml.js").XNode | null, partName: any);
    partName: any;
    name: any;
    colorScheme: {
        dk1: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        lt1: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        dk2: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        lt2: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        accent1: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        accent2: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        accent3: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        accent4: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        accent5: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        accent6: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        hlink: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
        folHlink: {
            r: number;
            g: number;
            b: number;
            a: number;
        };
    };
    majorFont: {
        latin: string;
        ea: string;
        cs: string;
        scripts: {};
    };
    minorFont: {
        latin: string;
        ea: string;
        cs: string;
        scripts: {};
    };
    fillStyles: any;
    lineStyles: any;
    effectStyles: any;
    bgFillStyles: any;
    objectDefaults: any;
    /** Resolve a theme font reference like "+mj-lt" or "+mn-ea". */
    font(ref: any, lang: any): any;
    /** Font for a theme font collection index ("major" / "minor"). */
    fontByIdx(idx: any, kind?: string): any;
}
//# sourceMappingURL=theme.d.ts.map