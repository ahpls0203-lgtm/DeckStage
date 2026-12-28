/** Reduce a relationship type URI to its short name ("slideLayout", "image"...). */
export function relTypeName(type: any): any;
/** Directory part of a part name ("/ppt/slides/slide1.xml" -> "/ppt/slides/"). */
export function partDir(partName: any): any;
/** Resolve a relationship target relative to the source part. */
export function resolvePartName(base: any, target: any): string;
export function extOf(name: any): any;
/** Sniff a media type from the first bytes. */
export function sniffMime(bytes: any): "image/png" | "image/jpeg" | "image/gif" | "image/bmp" | "image/tiff" | "image/svg+xml" | "image/webp" | "image/x-emf" | "image/x-wmf" | "image/vnd.ms-photo" | "image/heic" | "image/avif" | "video/mp4" | "video/quicktime" | "video/webm" | "video/x-msvideo" | "video/x-ms-wmv" | "audio/mpeg" | "audio/mp4" | "audio/wav" | "audio/ogg" | null;
export namespace REL {
    export let officeDocument: string;
    export let slide: string;
    export let slideLayout: string;
    export let slideMaster: string;
    export let notesSlide: string;
    export let notesMaster: string;
    export let handoutMaster: string;
    export let theme: string;
    export let themeOverride: string;
    export let image: string;
    export let chart: string;
    export let chartEx: string;
    export let hyperlink: string;
    export let media: string;
    export let video: string;
    export let audio: string;
    export let oleObject: string;
    let _package: string;
    export { _package as package };
    export let diagramData: string;
    export let diagramLayout: string;
    export let diagramQuickStyle: string;
    export let diagramColors: string;
    export let diagramDrawing: string;
    export let tableStyles: string;
    export let presProps: string;
    export let viewProps: string;
    export let font: string;
    export let comments: string;
    export let commentAuthors: string;
    export let tags: string;
    export let vmlDrawing: string;
    export let customXml: string;
    export let chartStyle: string;
    export let chartColorStyle: string;
    export let chartUserShapes: string;
    export let coreProperties: string;
    export let extendedProperties: string;
    export let thumbnail: string;
}
export namespace MIME_BY_EXT {
    let png: string;
    let jpg: string;
    let jpeg: string;
    let jpe: string;
    let gif: string;
    let bmp: string;
    let dib: string;
    let tif: string;
    let tiff: string;
    let svg: string;
    let webp: string;
    let ico: string;
    let emf: string;
    let wmf: string;
    let wdp: string;
    let jxr: string;
    let heic: string;
    let avif: string;
    let mp4: string;
    let m4v: string;
    let mov: string;
    let webm: string;
    let ogv: string;
    let avi: string;
    let wmv: string;
    let mpg: string;
    let mpeg: string;
    let mkv: string;
    let mp3: string;
    let m4a: string;
    let wav: string;
    let wma: string;
    let ogg: string;
    let oga: string;
    let aac: string;
    let mid: string;
    let midi: string;
    let aiff: string;
    let aif: string;
    let flac: string;
    let xml: string;
    let rels: string;
    let ttf: string;
    let otf: string;
    let woff: string;
    let woff2: string;
    let fntdata: string;
    let xlsx: string;
    let bin: string;
}
export class OpcPackage {
    /** @param {Uint8Array|ArrayBuffer} data */
    constructor(data: Uint8Array | ArrayBuffer);
    zip: ZipArchive;
    _xml: Map<any, any>;
    _rels: Map<any, any>;
    overrides: Map<any, any>;
    defaults: Map<any, any>;
    has(partName: any): boolean;
    bytes(partName: any): Uint8Array<ArrayBufferLike> | null;
    text(partName: any): string | null;
    /** Parsed XML of a part (cached), or null. */
    xml(partName: any): any;
    contentType(partName: any): any;
    /** Media type of a binary part, using content types, extension and magic. */
    mimeOf(partName: any): any;
    /** Relationship map for a part: id -> {id, type, target, external, partName}. */
    rels(partName: any): any;
    rel(partName: any, id: any): any;
    /** First relationship of a given short type. */
    relByType(partName: any, type: any): any;
    relsByType(partName: any, type: any): any[];
    /** Main document part ("/ppt/presentation.xml"). */
    mainPart(): any;
}
import { ZipArchive } from '../util/zip.js';
//# sourceMappingURL=package.d.ts.map