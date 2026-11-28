/**
 * Reading routing-slip QR codes in the browser (Routing Slips → Scan QR). A frame of the live camera, or a photo
 * taken with the phone's camera app, is drawn on a canvas and decoded with jsQR. Phone browsers only give live
 * camera video on HTTPS (or localhost); the photo route works on plain http:// over the office Wi-Fi too.
 */
import jsQR from 'jsqr';

/** Live camera video is allowed here (HTTPS or localhost, with a camera API) */
export function canUseLiveCamera(): boolean {
    return (
        typeof window !== 'undefined' &&
        window.isSecureContext &&
        Boolean(navigator.mediaDevices?.getUserMedia)
    );
}

/** Longest side a frame is scaled down to before decoding: plenty for a QR, and fast on phones */
const MAX_SIDE = 1024;

/** Decode the QR in what is drawn from `source` (a <video> frame, an <img> or an ImageBitmap); null when none is found */
export function decodeQr(
    source: CanvasImageSource,
    width: number,
    height: number,
    canvas?: HTMLCanvasElement,
): string | null {
    if (!width || !height) {
        return null;
    }

    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const target = canvas ?? document.createElement('canvas');
    target.width = w;
    target.height = h;
    const context = target.getContext('2d', { willReadFrequently: true });

    if (!context) {
        return null;
    }

    context.drawImage(source, 0, 0, w, h);
    const image = context.getImageData(0, 0, w, h);
    const found = jsQR(image.data, w, h, { inversionAttempts: 'attemptBoth' });

    return found?.data?.trim() || null;
}

/** Decode a QR from a photo (file picker / phone camera capture) */
export async function decodeQrFromFile(file: File): Promise<string | null> {
    const url = URL.createObjectURL(file);

    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () =>
                reject(new Error('The photo could not be opened.'));
            img.src = url;
        });

        return decodeQr(image, image.naturalWidth, image.naturalHeight);
    } finally {
        URL.revokeObjectURL(url);
    }
}
