export function decodeEntities(s: any): any;
/** OOXML escapes control characters as _xHHHH_ in some string values. */
export function decodeOoxmlEscapes(s: any): any;
/**
 * Parse an XML string. Returns the document root element (an XNode).
 * The parser is tolerant: malformed input yields a best-effort tree.
 */
export function parseXml(src: any): any;
/** Escape text for inclusion in XML/HTML text content. */
export function escapeXml(s: any): string;
/**
 * Small, fast, dependency free XML parser producing a light DOM.
 *
 * Element and attribute names are canonicalised: whatever prefix a document
 * uses for a namespace, the node name is rewritten with the canonical prefix
 * registered in NS (e.g. "p:sp", "a:solidFill").  This lets the rest of the
 * code base address nodes by their well known names even when a producer
 * chose unusual prefixes or a default namespace.
 */
export const NS: {
    'http://schemas.openxmlformats.org/presentationml/2006/main': string;
    'http://purl.oclc.org/ooxml/presentationml/main': string;
    'http://schemas.openxmlformats.org/drawingml/2006/main': string;
    'http://purl.oclc.org/ooxml/drawingml/main': string;
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships': string;
    'http://purl.oclc.org/ooxml/officeDocument/relationships': string;
    'http://schemas.openxmlformats.org/drawingml/2006/chart': string;
    'http://purl.oclc.org/ooxml/drawingml/chart': string;
    'http://schemas.openxmlformats.org/drawingml/2006/diagram': string;
    'http://schemas.microsoft.com/office/drawing/2008/diagram': string;
    'http://schemas.openxmlformats.org/drawingml/2006/picture': string;
    'http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas': string;
    'http://schemas.openxmlformats.org/drawingml/2006/compatibility': string;
    'http://schemas.openxmlformats.org/markup-compatibility/2006': string;
    'http://schemas.openxmlformats.org/package/2006/relationships': string;
    'http://schemas.openxmlformats.org/package/2006/content-types': string;
    'http://schemas.openxmlformats.org/officeDocument/2006/math': string;
    'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing': string;
    'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing': string;
    'http://schemas.openxmlformats.org/spreadsheetml/2006/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2010/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2012/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2015/09/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2015/10/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2017/10/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2018/8/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2019/12/main': string;
    'http://schemas.microsoft.com/office/powerpoint/2013/main/command': string;
    'http://schemas.microsoft.com/office/powerpoint/2006/main': string;
    'http://schemas.microsoft.com/office/drawing/2010/main': string;
    'http://schemas.microsoft.com/office/drawing/2012/main': string;
    'http://schemas.microsoft.com/office/drawing/2014/main': string;
    'http://schemas.microsoft.com/office/drawing/2016/11/main': string;
    'http://schemas.microsoft.com/office/drawing/2017/decorative': string;
    'http://schemas.microsoft.com/office/drawing/2016/SVG/main': string;
    'http://schemas.microsoft.com/office/drawing/2017/model3d': string;
    'http://schemas.microsoft.com/office/drawing/2016/ink': string;
    'http://schemas.microsoft.com/office/drawing/2014/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2015/9/8/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2015/10/21/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2016/5/9/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2016/5/10/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2016/5/11/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2016/5/12/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2016/5/13/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2016/5/14/chartex': string;
    'http://schemas.microsoft.com/office/drawing/2007/8/2/chart': string;
    'http://schemas.microsoft.com/office/drawing/2012/chart': string;
    'http://schemas.microsoft.com/office/drawing/2014/chart': string;
    'http://schemas.microsoft.com/office/drawing/2017/03/chart': string;
    'http://schemas.microsoft.com/office/thememl/2012/main': string;
    'http://schemas.microsoft.com/office/drawing/2013/main/command': string;
    'http://www.w3.org/XML/1998/namespace': string;
    'urn:schemas-microsoft-com:vml': string;
    'urn:schemas-microsoft-com:office:office': string;
    'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties': string;
    'http://schemas.openxmlformats.org/package/2006/metadata/core-properties': string;
    'http://purl.org/dc/elements/1.1/': string;
    'http://purl.org/dc/terms/': string;
    'http://www.w3.org/2001/XMLSchema-instance': string;
    'http://www.w3.org/2003/InkML': string;
};
export class XNode {
    constructor(name: any, attrs: any, parent: any);
    name: any;
    attrs: any;
    parent: any;
    children: any[];
    text: string;
    get local(): any;
    /** First direct child with the given name (or first child if no name). */
    child(name: any): any;
    /** All direct children with the given name (or all children). */
    all(name: any): any[];
    /** Walk a path of child names, returns null when any step is missing. */
    path(...names: any[]): this | null;
    attr(name: any, def: any): any;
    int(name: any, def: any): any;
    num(name: any, def: any): any;
    bool(name: any, def: any): any;
    /** Depth-first search for descendants with the given name. */
    find(name: any, out?: any[]): any[];
    /** First descendant with the given name. */
    first(name: any): any;
    /** Concatenated text of the node and all descendants. */
    textContent(): string;
}
//# sourceMappingURL=xml.d.ts.map