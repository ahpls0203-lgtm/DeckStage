/**
 * Decompress one LZCOMP block.
 * @param {Uint8Array} bytes
 * @param {number} [version] MTX version (1 has no run-length flag)
 */
export function lzcompDecode(bytes: Uint8Array, version?: number): any;
/** Rebuild a TrueType font from the three decompressed CTF blocks. */
export function ctfToTtf(font: any, pushData: any, codeData: any): Uint8Array<ArrayBuffer>;
/**
 * Decompress MTX data (the font data of a compressed EOT file) to TrueType.
 * @param {Uint8Array} bytes
 */
export function decodeMtx(bytes: Uint8Array): Uint8Array<ArrayBuffer>;
/** Adaptive Huffman model over the symbols [0, range) (shared with the test encoder). */
export class AHuff {
    constructor(bits: any, range: any);
    bits: any;
    up: Int32Array<ArrayBuffer>;
    left: Int32Array<ArrayBuffer>;
    right: Int32Array<ArrayBuffer>;
    code: Int32Array<ArrayBuffer>;
    weight: Int32Array<ArrayBuffer>;
    index: Int32Array<any>;
    swap(a: any, b: any): void;
    update(a: any): void;
    read(): number;
}
//# sourceMappingURL=mtx.d.ts.map