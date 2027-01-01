export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Box = Point & Size;
export type Transform = Point & { scale: number };
export const clamp = (n: number, end: number) => Math.max(0, Math.min(end, n));

export function viewport(frame: Size, extent: Size, zoom: number | undefined, pan: Point): Transform {
    const scale = zoom ?? Math.min(frame.width / extent.width, frame.height / extent.height);
    const offset = (span: number, length: number, shift: number) => {
        const spare = span - length * scale;
        return spare >= 0 ? spare / 2 : Math.min(0, Math.max(spare, spare / 2 + shift));
    };
    return {
        scale,
        x: offset(frame.width, extent.width, pan.x),
        y: offset(frame.height, extent.height, pan.y),
    };
}

// Pixel boundaries are half-open; dragging backwards or beyond the edge still
// produces an integer rectangle within the selected original, not the preview.
export function selection(a: Point, b: Point, view: Transform, size: Size): Box | undefined {
    const axis = (start: number, end: number, origin: number, max: number) => {
        const from = clamp((Math.min(start, end) - origin) / view.scale, max);
        const to = clamp((Math.max(start, end) - origin) / view.scale, max);
        return [Math.floor(from), to > from ? Math.ceil(to) - Math.floor(from) : 0];
    };
    const [x, width] = axis(a.x, b.x, view.x, size.width);
    const [y, height] = axis(a.y, b.y, view.y, size.height);
    if (width && height) return { x, y, width, height };
}

export function sameSize(a: Size, b: Size) {
    return a.width === b.width && a.height === b.height;
}

// Highlight changed pixels rather than subtracting colors (which loses
// alpha-only changes). Ignore invisible RGB in fully transparent pixels.
export function highlight(a: Uint8ClampedArray, b: Uint8ClampedArray) {
    let count = 0;
    for (let i = 0; i < a.length; i += 4) {
        const changed =
            a[i + 3] !== b[i + 3] ||
            (a[i + 3] !== 0 && (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]));
        if (changed) count++;
        a[i] = changed ? 255 : 32;
        a[i + 1] = changed ? 176 : 39;
        a[i + 2] = changed ? 32 : 48;
        a[i + 3] = 255;
    }
    return count;
}

export function canvas(size: Size) {
    const el = document.createElement('canvas');
    el.width = size.width;
    el.height = size.height;
    const ctx = el.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw Error();
    return ctx;
}

export async function difference(a: ImageBitmap, b: ImageBitmap, signal: AbortSignal) {
    if (!sameSize(a, b)) throw Error();
    const out = canvas(a);
    const height = Math.min(a.height, Math.max(1, Math.floor((512 * 1024) / a.width)));
    const strip = canvas({ width: a.width, height });
    let count = 0;
    for (let y = 0; y < a.height; y += height) {
        if (signal.aborted) return;
        const h = Math.min(height, a.height - y);
        const read = (image: ImageBitmap) => {
            strip.clearRect(0, 0, a.width, h);
            strip.drawImage(image, 0, -y);
            return strip.getImageData(0, 0, a.width, h);
        };
        const pixels = read(a);
        count += highlight(pixels.data, read(b).data);
        out.putImageData(pixels, 0, y);
        if (y + height < a.height) await new Promise(resolve => setTimeout(resolve, 0));
    }
    return { image: out.canvas, count };
}
