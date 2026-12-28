export function decodeUtf8(bytes: any): string;
export function decodeText(bytes: any): string;
export class ZipArchive {
    /** @param {Uint8Array|ArrayBuffer} data */
    constructor(data: Uint8Array | ArrayBuffer);
    data: Uint8Array<ArrayBufferLike>;
    view: DataView<ArrayBufferLike>;
    /** @type {Map<string, object>} */
    entries: Map<string, object>;
    lower: Map<any, any>;
    _readDirectory(): void;
    _readCentral(eocd: any): void;
    /** Rebuild the directory of a truncated archive by scanning local headers. */
    _recoverLocalHeaders(): void;
    _entry(name: any): any;
    has(name: any): boolean;
    names(): string[];
    /** @returns {Uint8Array|null} */
    read(name: any): Uint8Array | null;
    text(name: any): string | null;
}
//# sourceMappingURL=zip.d.ts.map