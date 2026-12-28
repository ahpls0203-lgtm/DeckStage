/**
 * @param {import('../util/xml.js').XNode} tbl
 * @param {import('./context.js').Ctx} ctx
 */
export function parseTable(tbl: import("../util/xml.js").XNode, ctx: import("./context.js").Ctx, doc: any, el: any, baseChain?: any[]): {
    cols: any;
    rows: {
        h: number;
        cells: never[];
    }[];
    flags: {
        firstRow: any;
        firstCol: any;
        lastRow: any;
        lastCol: any;
        bandRow: any;
        bandCol: any;
        rtl: any;
    };
    background: any;
    styleId: any;
};
//# sourceMappingURL=table.d.ts.map