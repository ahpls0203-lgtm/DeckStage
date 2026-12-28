/**
 * Parse a chart part into a chart model.
 * @param {object} doc document state
 * @param {string} part chart part name
 * @param {import('../pptx/context.js').Ctx} ctx context bound to the chart part
 */
export function parseChartPart(doc: object, part: string, ctx: import("../pptx/context.js").Ctx, el: any, isChartEx?: boolean): {
    kind: string;
    plots: never[];
    series: never[];
    axes: {};
    title: null;
    legend: null;
    style: {};
} | {
    kind: string;
    style: any;
    date1904: any;
    roundedCorners: any;
    text: any;
    title: null;
    autoTitleDeleted: any;
    plots: never[];
    series: never[];
    axes: {};
    legend: null;
    plotArea: null;
    chartArea: null;
    dispBlanksAs: any;
    view3D: null;
} | {
    kind: string;
};
//# sourceMappingURL=parse.d.ts.map