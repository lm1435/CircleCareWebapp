import { apiClient } from '@/lib/api';
import {
  deleteMedicationPhoto,
  getMedicationFormDetails,
  prepareMedicationPhoto,
  uploadMedicationPhoto,
  MEDICATION_PHOTO_MAX_BYTES,
} from '@/api/medicationPhoto';

// `@/lib/api` is mocked globally (src/test/setup.ts); the envelope comes back already unwrapped.
const mockPost = vi.mocked(apiClient.post);
const mockGet = vi.mocked(apiClient.get);
const mockDelete = vi.mocked(apiClient.delete);
const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const file = (name: string, type: string, bytes = 16) => new File([new Uint8Array(bytes)], name, { type });

describe('uploadMedicationPhoto', () => {
  it('asks for a signed URL with the extension, PUTs BYTES with an explicit Content-Type, returns the path', async () => {
    mockPost.mockResolvedValue({
      success: true,
      data: { uploadUrl: 'https://storage.example/upload?token=t', token: 't', path: 'medication-photos/c/e/1.png' },
    } as never);
    const result = await uploadMedicationPhoto('c', 'e', file('pill.png', 'image/png'));
    expect(mockPost).toHaveBeenCalledWith('/circles/c/medications/e/photo/upload-url', { fileExtension: 'png' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://storage.example/upload?token=t');
    expect(init.method).toBe('PUT');
    expect(init.headers).toEqual({ 'Content-Type': 'image/png' });
    // Never a Blob/File body: its own type could replace the header (the mobile 1.1.11 outage).
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(init.body).not.toBeInstanceOf(Blob);
    expect(init.signal).toBeDefined();
    expect(result).toEqual({ storagePath: 'medication-photos/c/e/1.png' });
  });

  it('a typeless .jpg still goes out as image/jpeg', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://u', token: 't', path: 'p' } } as never);
    await uploadMedicationPhoto('c', 'e', file('IMG_1.JPG', ''));
    expect(mockPost).toHaveBeenCalledWith(expect.any(String), { fileExtension: 'jpg' });
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'image/jpeg' });
  });

  it('local dev (no upload URL): nothing is PUT, the path comes back', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: null, token: null, path: 'p' } } as never);
    expect(await uploadMedicationPhoto('c', 'e', file('a.webp', 'image/webp'))).toEqual({ storagePath: 'p' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a refused PUT throws', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://u', token: 't', path: 'p' } } as never);
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    await expect(uploadMedicationPhoto('c', 'e', file('a.png', 'image/png'))).rejects.toThrow();
  });
});

describe('uploadMedicationPhoto in-call retry (1.4.3 item 4)', () => {
  const signed = () =>
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://u', token: 't', path: 'p' } } as never);

  it('first PUT drops, the in-call retry succeeds: resolves, two PUTs', async () => {
    signed();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ ok: true });
    await expect(uploadMedicationPhoto('c', 'e', file('a.png', 'image/png'))).resolves.toEqual({ storagePath: 'p' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('a 503 is retried once; two failures reject (exactly 2 PUTs)', async () => {
    signed();
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(uploadMedicationPhoto('c', 'e', file('a.png', 'image/png'))).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('NEGATIVE: a 4xx refusal is NOT retried', async () => {
    signed();
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    await expect(uploadMedicationPhoto('c', 'e', file('a.png', 'image/png'))).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('deleteMedicationPhoto / getMedicationFormDetails', () => {
  it('DELETEs the photo route', async () => {
    mockDelete.mockResolvedValue({ success: true } as never);
    await deleteMedicationPhoto('c', 'e');
    expect(mockDelete).toHaveBeenCalledWith('/circles/c/medications/e/photo');
  });

  it('narrows the single-event GET to the More details columns; the signed URL is returned apart', async () => {
    mockGet.mockResolvedValue({
      success: true,
      data: {
        event: {
          id: 'e',
          title: 'X',
          track_refills: true,
          quantity_in_bottle: 30,
          prescriber_name: 'Dr. Lee',
          medication_photo_url: 'https://signed.example/p.png',
        },
      },
    } as never);
    const { details, photoUrl } = await getMedicationFormDetails('c', 'e');
    expect(mockGet).toHaveBeenCalledWith('/circles/c/events/e');
    expect(photoUrl).toBe('https://signed.example/p.png');
    expect(details).toMatchObject({ track_refills: true, quantity_in_bottle: 30, prescriber_name: 'Dr. Lee' });
    expect(details).not.toHaveProperty('title');
    // The details never carry the signed URL itself.
    expect(details.medication_photo_url).toBe('stored');
  });
});

describe('prepareMedicationPhoto: ALWAYS re-encoded (EXIF / GPS stripped), one shared helper with the circle photo', () => {
  const draws: Array<{ w: number; h: number; q: number | undefined }> = [];
  let blobSize = 1000;
  beforeEach(() => {
    draws.length = 0;
    blobSize = 1000;
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close: vi.fn() })));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn(), set fillStyle(_v: string) {} } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, _t?: string, q?: number) {
      draws.push({ w: this.width, h: this.height, q });
      cb(new Blob([new Uint8Array(blobSize)], { type: 'image/jpeg' }));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('POSITIVE: a small JPEG is re-encoded: the result is the canvas output, not the original File', async () => {
    const original = file('tiny.jpg', 'image/jpeg', 500);
    const out = await prepareMedicationPhoto(original);
    expect('file' in out).toBe(true);
    if ('file' in out) {
      expect(out.file).not.toBe(original);
      expect(out.file.type).toBe('image/jpeg');
      expect(out.file.name).toBe('medication.jpg');
      expect(out.file.size).toBe(1000);
    }
    expect(draws).toEqual([{ w: 800, h: 600, q: 0.8 }]);
  });

  it('POSITIVE: a large PNG is resized to 800 on the long edge and converted to JPEG', async () => {
    const out = await prepareMedicationPhoto(file('big.png', 'image/png', 10));
    expect('file' in out && out.file.type).toBe('image/jpeg');
    expect(draws[0]).toEqual({ w: 800, h: 600, q: 0.8 });
  });

  it('NEGATIVE: the original File is never uploaded: the PUT carries the canvas bytes', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://u', token: 't', path: 'p' } } as never);
    const original = file('exif.jpg', 'image/jpeg', 500);
    const out = await prepareMedicationPhoto(original);
    if (!('file' in out)) throw new Error('expected a file');
    await uploadMedicationPhoto('c', 'e', out.file);
    expect(out.file).not.toBe(original);
    expect(fetchMock.mock.calls[0][1].body.byteLength).toBe(1000);
  });

  it('NEGATIVE: an image the browser cannot decode is refused as "type" (existing error), nothing to upload', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('bad'); }));
    expect(await prepareMedicationPhoto(file('x.jpg', 'image/jpeg', 10))).toEqual({ problem: 'type' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a gif is refused as "type"; an output still over 2 MB as "size"', async () => {
    expect(await prepareMedicationPhoto(file('a.gif', 'image/gif', 10))).toEqual({ problem: 'type' });
    blobSize = MEDICATION_PHOTO_MAX_BYTES + 1;
    expect(await prepareMedicationPhoto(file('a.png', 'image/png', 10))).toEqual({ problem: 'size' });
  });
});
