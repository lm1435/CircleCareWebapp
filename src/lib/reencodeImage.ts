// THE ONE image re-encode for every photo the web uploads (circle photo, medication photo).
// ALWAYS re-encodes through a canvas: that drops every piece of metadata the original carries (EXIF, GPS position,
// camera) and it is the only way to be sure the bytes fit the bucket. Mobile does the same (useImagePicker.ts).
// JPEG output (a transparent PNG gets a white ground). Never returns the original File.

export type ReencodeResult = { file: File } | { problem: 'type' | 'size' };

export interface ReencodeOptions {
  /** Longest edges to try, first to last (each is capped at the image's own size). */
  edges: readonly number[];
  /** JPEG qualities to try at each edge, first to last. */
  qualities: readonly number[];
  /** The output must be at most this many bytes (read per call: callers may learn the limit later). */
  maxBytes: () => number;
  /** Name of the output File. */
  name: string;
}

/**
 * A file the browser cannot decode (or has no canvas for) is refused as 'type' (never passed through untouched: its
 * metadata could not be stripped); one that cannot be made small enough is refused as 'size'.
 */
export async function reencodeImageToJpeg(file: File, options: ReencodeOptions): Promise<ReencodeResult> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return { problem: 'type' };
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { problem: 'type' };
  }
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    for (const edge of options.edges) {
      const scale = Math.min(1, edge / longest);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) return { problem: 'type' };
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of options.qualities) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob) return { problem: 'type' };
        if (blob.size <= options.maxBytes()) return { file: new File([blob], options.name, { type: 'image/jpeg' }) };
      }
    }
    return { problem: 'size' };
  } finally {
    bitmap.close?.();
  }
}
