/**
 * A photo (PNG, JPG, …) as a one-page PDF, for the document viewer only: the page is the picture, upright (EXIF
 * orientation applied), without margins, so a photo gets the same tools as a PDF (page navigation, Text Select,
 * Area OCR read at 300 dpi) and highlights given as fractions of the picture still line up. The stored file is
 * never changed; Download still gives the original.
 */
const MAX_SIDE = 4000;
/** A4 width in points: the page is shown at the size of a PDF page */
const PAGE_WIDTH = 595.28;

export async function photoPagePdf(image: Blob): Promise<Uint8Array> {
    const bitmap = await createImageBitmap(image, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d')!;
    // Transparent parts of a PNG show white, as on paper
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    const jpeg = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The image could not be prepared for viewing.'))), 'image/jpeg', 0.95);
    });

    const { PDFDocument } = await import('pdf-lib');
    const pdf = await PDFDocument.create();
    const picture = await pdf.embedJpg(await jpeg.arrayBuffer());
    const height = (PAGE_WIDTH * canvas.height) / canvas.width;
    pdf.addPage([PAGE_WIDTH, height]).drawImage(picture, { x: 0, y: 0, width: PAGE_WIDTH, height });

    return pdf.save();
}
