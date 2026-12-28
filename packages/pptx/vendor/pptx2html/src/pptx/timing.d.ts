/** Parse a motion path string ("M 0 0 L 0.25 0.33 C ... E") into commands. */
export function parseMotionPath(s: any): (string | number)[][];
/**
 * Parse the timing of a slide.
 * @returns {object|null} {main: steps[], triggers: [{spid, steps}], hidden: keys[], builds}
 */
export function parseTiming(sld: any, ctx: any, slide: any): object | null;
//# sourceMappingURL=timing.d.ts.map