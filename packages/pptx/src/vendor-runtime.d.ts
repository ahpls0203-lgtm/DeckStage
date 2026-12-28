// Type declarations for vendored PPTX2HTML runtime modules
declare module '*/runtime/engine.js' {
  export function evaluate(
    timing: unknown,
    pos: {
      step: number;
      t?: number;
      triggers?: Array<{ index: number; step: number; t?: number }>;
    },
    geoOf: (key: string) => { x: number; y: number; w: number; h: number; rot?: number } | null,
    colorsOf?: (key: string) => { fill: unknown; stroke: unknown; color: unknown } | null,
    countOf?: (key: string) => number,
    opts?: { aspect?: number }
  ): {
    states: Map<string, Record<string, unknown>>;
    commands: Array<{ b: Record<string, unknown>; tag: string }>;
    running: boolean;
  };
  export function stepEnd(step: unknown, countOf?: (key: string) => number): number;
}

declare module '*/runtime/effects.js' {
  export function filterStyle(filter: string, p: number): Record<string, string | number | undefined>;
}

declare module '*/runtime/layout.js' {
  export function layoutText(root: Element | ShadowRoot): void;
}
