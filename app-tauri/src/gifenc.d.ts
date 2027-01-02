declare module "gifenc" {
  type Palette = number[][];
  export function GIFEncoder(): {
    writeFrame(data: Uint8Array, width: number, height: number,
      options: {palette: Palette; delay: number; repeat: number}): void;
    finish(): void;
    bytes(): Uint8Array<ArrayBuffer>;
  };
  export function quantize(data: Uint8ClampedArray, colors: number, options: {format: "rgb444"}): Palette;
  export function applyPalette(data: Uint8ClampedArray, palette: Palette, format: "rgb444"): Uint8Array;
}
