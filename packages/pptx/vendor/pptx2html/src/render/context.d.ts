export class RenderContext {
    /**
     * @param {object} pres presentation model
     * @param {object} opts
     *   mediaUrl(media) => string  custom media URL resolver
     *   idPrefix: prefix for generated ids (default "pp")
     */
    constructor(pres: object, opts?: object);
    pres: object;
    opts: object;
    prefix: any;
    seq: number;
    urls: Map<any, any>;
    slide: any;
    uid(kind?: string): string;
    /** URL for a media descriptor (data URI by default), escaped for use in attributes. */
    url(media: any): any;
}
//# sourceMappingURL=context.d.ts.map