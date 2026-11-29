export interface DownscaledImageResult {
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to encode image as data URL.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Downscales an image File/Blob so its longest edge is <= maxEdge (default 1024px)
 * and encodes it as JPEG for fast cloud or local WebGPU vision analysis.
 */
export async function downscaleImageToMaxEdge(
  input: Blob,
  maxEdge = 1024,
  quality = 0.85
): Promise<DownscaledImageResult> {
  const bitmap = await createImageBitmap(input);
  try {
    const { width: srcW, height: srcH } = bitmap;
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH, 1));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context.');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Canvas JPEG export failed.'))),
        'image/jpeg',
        quality
      );
    });

    const dataUrl = await blobToDataUrl(blob);
    return { blob, dataUrl, width, height };
  } finally {
    bitmap.close();
  }
}
