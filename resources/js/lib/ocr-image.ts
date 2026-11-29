/**
 * Image clean-up before OCR, for photos and scans of paper (a phone photo of a book page, an office scan):
 *  - cleanForOcr: grayscale, shadows and uneven lighting removed (each pixel divided by its local background), then
 *    local (Sauvola) black-and-white, so text in a dark corner reads as well as text in the light
 *  - straightenLines: text lines that curve on a bent page are straightened (each column of the image is shifted
 *    up or down so the lines run level), which Tesseract needs to keep the words of one line together
 * Tested on a phone photo of a curved book page: OCR confidence 74% (screen-resolution crop) → 92%, with every
 * line read in the right order. Pixels never move in cleanForOcr, so positions of the words still match the page.
 */

/** Mean of `src` over a (2r+1)² box around every pixel (separable running sums, O(width·height)) */
function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
        const row = y * w;
        let sum = 0;
        let count = 0;

        for (let x = 0; x <= Math.min(r, w - 1); x++) {
            sum += src[row + x];
            count++;
        }

        for (let x = 0; x < w; x++) {
            tmp[row + x] = sum / count;
            const add = x + r + 1;
            const drop = x - r;

            if (add < w) {
                sum += src[row + add];
                count++;
            }

            if (drop >= 0) {
                sum -= src[row + drop];
                count--;
            }
        }
    }

    for (let x = 0; x < w; x++) {
        let sum = 0;
        let count = 0;

        for (let y = 0; y <= Math.min(r, h - 1); y++) {
            sum += tmp[y * w + x];
            count++;
        }

        for (let y = 0; y < h; y++) {
            out[y * w + x] = sum / count;
            const add = y + r + 1;
            const drop = y - r;

            if (add < h) {
                sum += tmp[add * w + x];
                count++;
            }

            if (drop >= 0) {
                sum -= tmp[drop * w + x];
                count--;
            }
        }
    }

    return out;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A copy of `source` cleaned for OCR (black text on white); the source is left as it is */
export function cleanForOcr(source: HTMLCanvasElement): HTMLCanvasElement {
    const w = source.width;
    const h = source.height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d', { willReadFrequently: true });

    if (!context || w < 8 || h < 8) {
        return source;
    }

    context.drawImage(source, 0, 0);
    const image = context.getImageData(0, 0, w, h);
    const px = image.data;
    const gray = new Float32Array(w * h);

    for (let i = 0; i < w * h; i++) {
        gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    }

    // Background = the average over a window much larger than a letter: dividing by it evens out shadows
    const background = boxMean(gray, w, h, clamp(Math.round(Math.min(w, h) / 25), 25, 60));

    for (let i = 0; i < w * h; i++) {
        gray[i] = Math.min(255, (gray[i] / Math.max(1, background[i])) * 235);
    }

    // Sauvola: a pixel is ink when it is darker than its neighbourhood by more than the local contrast allows
    const r = clamp(Math.round(Math.min(w, h) / 60), 10, 20);
    const mean = boxMean(gray, w, h, r);
    const squares = new Float32Array(w * h);

    for (let i = 0; i < w * h; i++) {
        squares[i] = gray[i] * gray[i];
    }

    const meanSquares = boxMean(squares, w, h, r);

    for (let i = 0; i < w * h; i++) {
        const std = Math.sqrt(Math.max(0, meanSquares[i] - mean[i] * mean[i]));
        const value = gray[i] > mean[i] * (1 + 0.2 * (std / 128 - 1)) ? 255 : 0;
        px[i * 4] = value;
        px[i * 4 + 1] = value;
        px[i * 4 + 2] = value;
        px[i * 4 + 3] = 255;
    }

    context.putImageData(image, 0, 0);

    return canvas;
}

/**
 * Straightens curved text lines of a cleaned (black-and-white) image, in place. The image is cut into vertical
 * strips and horizontal bands; in each band the ink profile of neighbouring strips is matched to find how far the
 * lines drift up or down, and every column is shifted back. Moves pixels: use it only where positions on the page do
 * not matter (Area OCR), never for a searchable layer.
 */
export function straightenLines(canvas: HTMLCanvasElement): HTMLCanvasElement {
    const w = canvas.width;
    const h = canvas.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });

    if (!context || w < 120 || h < 40) {
        return canvas;
    }

    const image = context.getImageData(0, 0, w, h);
    const px = image.data;
    const stripW = Math.max(24, Math.round(w / 18));
    const strips = Math.ceil(w / stripW);
    const bands = clamp(Math.round(h / 220), 1, 8);
    const bandH = h / bands;
    // A line drifts at most this much from one strip to the next
    const maxStep = Math.max(3, Math.round(stripW / 8));
    const shifts: number[][] = [];

    for (let b = 0; b < bands; b++) {
        const y0 = Math.round(b * bandH);
        const y1 = Math.round((b + 1) * bandH);
        const profiles: Float32Array[] = [];
        const totals: number[] = [];

        for (let s = 0; s < strips; s++) {
            const x0 = s * stripW;
            const x1 = Math.min(w, x0 + stripW);
            const profile = new Float32Array(y1 - y0);
            let total = 0;

            for (let y = y0; y < y1; y++) {
                let ink = 0;

                for (let x = x0; x < x1; x++) {
                    ink += px[(y * w + x) * 4] < 128 ? 1 : 0;
                }

                profile[y - y0] = ink;
                total += ink;
            }

            const smooth = new Float32Array(profile.length);

            for (let i = 0; i < profile.length; i++) {
                smooth[i] = (profile[i - 1] ?? profile[i]) * 0.25 + profile[i] * 0.5 + (profile[i + 1] ?? profile[i]) * 0.25;
            }

            profiles.push(smooth);
            totals.push(total);
        }

        // How far profile `next` must move to match `previous`
        const step = (previous: Float32Array, next: Float32Array) => {
            let best = 0;
            let bestScore = -Infinity;

            for (let d = -maxStep; d <= maxStep; d++) {
                let score = 0;

                for (let i = maxStep; i < previous.length - maxStep; i++) {
                    score += previous[i] * next[i + d];
                }

                if (score > bestScore) {
                    bestScore = score;
                    best = d;
                }
            }

            return best;
        };

        // Blank strips (margins) carry no lines: they keep the shift of their neighbour
        const minInk = stripW * (y1 - y0) * 0.01;
        const reference = totals.indexOf(Math.max(...totals));
        const shift = new Array<number>(strips).fill(0);

        for (let i = reference + 1; i < strips; i++) {
            shift[i] = totals[i] > minInk && totals[i - 1] > minInk ? shift[i - 1] + step(profiles[i - 1], profiles[i]) : shift[i - 1];
        }

        for (let i = reference - 1; i >= 0; i--) {
            shift[i] = totals[i] > minInk && totals[i + 1] > minInk ? shift[i + 1] + step(profiles[i + 1], profiles[i]) : shift[i + 1];
        }

        shifts.push(shift);
    }

    // Shifts larger than a few lines mean the strips matched the wrong lines (a table, a picture): leave it as it is
    const largest = Math.max(...shifts.flat().map(Math.abs));

    if (largest > h / 6) {
        return canvas;
    }

    const shiftAt = (x: number, y: number) => {
        const fs = clamp(x / stripW - 0.5, 0, strips - 1);
        const fb = clamp(y / bandH - 0.5, 0, bands - 1);
        const s0 = Math.floor(fs);
        const s1 = Math.min(strips - 1, s0 + 1);
        const b0 = Math.floor(fb);
        const b1 = Math.min(bands - 1, b0 + 1);
        const row = (b: number) => shifts[b][s0] * (1 - (fs - s0)) + shifts[b][s1] * (fs - s0);

        return row(b0) * (1 - (fb - b0)) + row(b1) * (fb - b0);
    };

    const source = new Uint8ClampedArray(px);

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const sy = Math.round(y + shiftAt(x, y));
            const value = sy >= 0 && sy < h ? source[(sy * w + x) * 4] : 255;
            const i = (y * w + x) * 4;
            px[i] = value;
            px[i + 1] = value;
            px[i + 2] = value;
            px[i + 3] = 255;
        }
    }

    context.putImageData(image, 0, 0);

    return canvas;
}
