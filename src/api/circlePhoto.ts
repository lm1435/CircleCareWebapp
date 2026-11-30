import { apiClient } from '@/lib/api';
import { MEDICATION_PHOTO_ACCEPT } from '@/api/medicationPhoto';
import { reencodeImageToJpeg } from '@/lib/reencodeImage';

// The care recipient's shared photo. PORT of mobile/src/api/upload.ts (circle photo half), DEFERRED-SAVE flow, owner or a
// current manager (backend/src/routes/upload.ts):
//   POST /api/circles/:circleId/photo/upload-url { fileExtension, deferred_save: true, size, content_type }
//        -> { success, data: { uploadUrl, path, max_bytes, allowed_types, confirm_required } }  (uploadUrl null = nothing stored: an error)
//   PUT  <uploadUrl>  raw image bytes, Content-Type = the image type
//   POST /api/circles/:circleId/photo/confirm { path }   only when the response said `confirm_required: true`
//   DELETE /api/circles/:circleId/photo  (removes the object AND clears the column)
// The server saves nothing until the confirm: a failed PUT sends no confirm and there is nothing to roll back. A response without
// `confirm_required` is an older backend that already saved the path: the confirm is skipped (no error). Never log urls or paths.

/** What the file input offers (the bucket's allowlist). */
export const CIRCLE_PHOTO_ACCEPT = MEDICATION_PHOTO_ACCEPT;

const EXTENSION: Record<string, 'jpg' | 'png' | 'webp'> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function extensionOf(file: File): 'jpg' | 'png' | 'webp' | null {
  const mime = file.type?.toLowerCase().split(';')[0].trim();
  if (mime && EXTENSION[mime]) return EXTENSION[mime];
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'jpg';
  if (ext === 'png') return 'png';
  if (ext === 'webp') return 'webp';
  return null;
}

const MIME_OF = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;

interface SignedUploadEnvelope {
  success: boolean;
  data: { uploadUrl: string | null; path: string; max_bytes?: number; allowed_types?: string[]; confirm_required?: boolean };
}

/**
 * THE ONE FALLBACK for the limits: the `circle-photos` bucket's `file_size_limit` (512 KB) and allowed types. The server is
 * the source: `max_bytes` / `allowed_types` in the upload-url response replace these once seen (kept for the session, so the
 * next pick is prepared against them). Every size the person reads is built from the number in force.
 */
export const CIRCLE_PHOTO_MAX_BYTES = 524288;
const DEFAULT_ALLOWED_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];
let limits: { maxBytes: number; allowedTypes: readonly string[] } = { maxBytes: CIRCLE_PHOTO_MAX_BYTES, allowedTypes: DEFAULT_ALLOWED_TYPES };

function learnLimits(data: { max_bytes?: unknown; allowed_types?: unknown }): void {
  const maxBytes = typeof data.max_bytes === 'number' && data.max_bytes > 0 ? data.max_bytes : limits.maxBytes;
  const types = Array.isArray(data.allowed_types) ? data.allowed_types.filter((x): x is string => typeof x === 'string') : [];
  limits = { maxBytes, allowedTypes: types.length > 0 ? types : limits.allowedTypes };
}

/** The limit in force, as the text the person reads ("512 KB"). */
export function circlePhotoMaxLabel(): string {
  const kb = Math.floor(limits.maxBytes / 1024);
  return kb >= 1024 && kb % 1024 === 0 ? `${kb / 1024} MB` : `${kb} KB`;
}

/** What the re-encode aims under: 90% of the limit in force (mobile's CIRCLE_PHOTO_TARGET_FRACTION). */
const targetBytes = (): number => Math.floor(limits.maxBytes * 0.9);
/** Longest edge tried first (mobile's picker output is 800), then smaller ones when the quality steps are not enough. */
const EDGES = [800, 640, 512, 400, 320];
const QUALITIES = [0.8, 0.7, 0.6, 0.5, 0.4];

type CirclePhotoPrepared = { file: File } | { problem: 'type' | 'size' };

/**
 * ALWAYS re-encode through a canvas: it drops every piece of metadata (EXIF, GPS position, camera) that the original
 * carries, and it is the only way to be sure the bytes fit the bucket. JPEG (a transparent PNG gets a white ground),
 * longest edge 800 like mobile at quality 0.8, then quality and size step down until it is under the target.
 * A file the browser cannot decode is refused as a wrong type (never uploaded untouched: its metadata could not
 * be stripped); one that cannot be made small enough is refused as too large.
 */
export async function prepareCirclePhoto(file: File): Promise<CirclePhotoPrepared> {
  if (!extensionOf(file)) return { problem: 'type' };
  // The re-encode below always produces JPEG: refuse when the server does not take it.
  if (!limits.allowedTypes.includes('image/jpeg')) return { problem: 'type' };
  return reencodeImageToJpeg(file, { edges: EDGES, qualities: QUALITIES, maxBytes: targetBytes, name: 'circle.jpg' });
}

/** One upload per circle at a time: a double submit joins the one already running (no second upload-url, PUT or confirm). */
const inFlight = new Map<string, Promise<void>>();

/**
 * Upload the recipient photo (already through `prepareCirclePhoto`): upload-url (deferred save), PUT, then ONE confirm when the
 * server asked for it. Nothing is saved before the confirm, so any failure before it leaves the circle exactly as it was.
 */
export function uploadCirclePhoto(circleId: string, file: File): Promise<void> {
  const running = inFlight.get(circleId);
  if (running) return running;
  const p = doUpload(circleId, file).finally(() => {
    inFlight.delete(circleId);
  });
  inFlight.set(circleId, p);
  return p;
}

async function doUpload(circleId: string, file: File): Promise<void> {
  const extension = extensionOf(file);
  if (!extension) throw new Error('Unsupported image type');
  // The limit check comes before the network is touched.
  if (file.size > limits.maxBytes) throw new Error('Image too large');
  const envelope = (await apiClient.post(`/circles/${encodeURIComponent(circleId)}/photo/upload-url`, {
    fileExtension: extension,
    deferred_save: true,
    size: file.size,
    content_type: MIME_OF[extension],
  })) as unknown as SignedUploadEnvelope;
  if (!envelope?.success || !envelope.data?.path) throw new Error('Invalid upload URL response');
  learnLimits(envelope.data);
  // The server's limits win over the fallback; a server stricter than the picker refuses here, before the PUT.
  if (file.size > limits.maxBytes || !limits.allowedTypes.includes(MIME_OF[extension])) throw new Error('Image too large');
  // No upload url = the picked photo was NOT stored (a local-dev backend from before 2026-11-30 saved an initials
  // placeholder and answered success). Never let that read as saved: fail like any upload (mobile parity: api/upload.ts).
  if (!envelope.data.uploadUrl) throw Object.assign(new Error('Photo was not uploaded'), { error: { code: 'PHOTO_NOT_UPLOADED' } });
  // The PUT body is the BYTES with an explicit Content-Type (a Blob body lets the runtime substitute its own
  // type; see medicationPhoto.ts). One in-call retry for a no-answer failure or a 5xx; a 4xx is final.
  const bytes = new Uint8Array(await file.arrayBuffer());
  await putBytes(envelope.data.uploadUrl, bytes, MIME_OF[extension]);
  if (envelope.data.confirm_required === true) {
    await apiClient.post(`/circles/${encodeURIComponent(circleId)}/photo/confirm`, { path: envelope.data.path });
  }
}

async function putBytes(uploadUrl: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response | null = null;
    try {
      response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: bytes,
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      if (attempt >= 1) throw error;
      continue;
    }
    if (response.ok) return;
    if (attempt >= 1 || response.status < 500) throw new Error('Failed to upload circle photo');
  }
}

/** Remove the photo: the backend deletes the object and clears `recipient_photo_url`. */
export async function deleteCirclePhoto(circleId: string): Promise<void> {
  await apiClient.delete(`/circles/${encodeURIComponent(circleId)}/photo`);
}
