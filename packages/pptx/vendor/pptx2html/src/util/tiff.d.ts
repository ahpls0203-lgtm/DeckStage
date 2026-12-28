/**
 * Decode a TIFF file.
 * @param {Uint8Array} b
 * @returns {{width: number, height: number, rgba: Uint8Array} | null}
 */
export function decodeTiff(b: Uint8Array): {
    width: number;
    height: number;
    rgba: Uint8Array;
} | null;
//# sourceMappingURL=tiff.d.ts.map