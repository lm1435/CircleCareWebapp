import { apiClient } from '@/lib/api';
import { CIRCLE_PHOTO_MAX_BYTES, circlePhotoMaxLabel, deleteCirclePhoto, prepareCirclePhoto, uploadCirclePhoto } from '@/api/circlePhoto';

// `@/lib/api` is mocked globally (src/test/setup.ts); the envelope comes back already unwrapped.
const mockPost = vi.mocked(apiClient.post);
const mockPatch = vi.mocked(apiClient.patch);
const mockDelete = vi.mocked(apiClient.delete);
const fetchMock = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  // Back to the fallback limits (the server's numbers are kept for the session): an answer that restates them.
  mockPost.mockResolvedValueOnce({ success: true, data: { uploadUrl: null, path: 'reset', max_bytes: 524288, allowed_types: ['image/jpeg', 'image/png', 'image/webp'] } } as never);
  // (No upload url: the limits are learnt and then the call fails as "not uploaded"; only the limits matter here.)
  await uploadCirclePhoto('reset', file('a.png', 'image/png')).catch(() => undefined);
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue({ ok: true });
});
afterEach(() => vi.unstubAllGlobals());

const file = (name: string, type: string, bytes = 16) => new File([new Uint8Array(bytes)], name, { type });

describe('circle photo api', () => {
  it('POSITIVE: asks for an upload url, PUTs BYTES with an explicit Content-Type, never PATCHes the circle', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://s.example/u', token: 't', path: 'p/1.png' } } as never);
    await uploadCirclePhoto('c1', file('rose.png', 'image/png'));
    expect(mockPost).toHaveBeenCalledWith('/circles/c1/photo/upload-url', {
      fileExtension: 'png',
      deferred_save: true,
      size: 16,
      content_type: 'image/png',
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('PUT');
    expect(init.headers).toEqual({ 'Content-Type': 'image/png' });
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(mockPatch).not.toHaveBeenCalled();
  });

  // 2026-11-30 (manager photo never saved on the simulator): a local-dev backend answered success with NO upload url after
  // saving an initials placeholder, and this client resolved, so the page said the photo was saved. Now it FAILS.
  it('NEGATIVE: a null upload url (the picked photo was not stored) rejects PHOTO_NOT_UPLOADED; no PUT, no confirm', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: null, token: null, path: 'https://ui-avatars.com/api/?name=X' } } as never);
    await expect(uploadCirclePhoto('c1', file('rose.jpg', 'image/jpeg'))).rejects.toMatchObject({ error: { code: 'PHOTO_NOT_UPLOADED' } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockPost).toHaveBeenCalledTimes(1); // the upload-url only: no confirm
  });

  it('POSITIVE: deferred save as the real client sends it: upload-url (deferred_save), PUT, then confirm {path}', async () => {
    mockPost
      .mockResolvedValueOnce({ success: true, data: { uploadUrl: 'https://s.example/u', token: 't', path: 'circle-photos/c1/1.jpg', confirm_required: true } } as never)
      .mockResolvedValueOnce({ success: true } as never);
    await uploadCirclePhoto('c1', file('rose.jpg', 'image/jpeg'));
    expect(mockPost.mock.calls[0][0]).toBe('/circles/c1/photo/upload-url');
    expect(mockPost.mock.calls[0][1]).toMatchObject({ deferred_save: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://s.example/u');
    expect(mockPost.mock.calls[1]).toEqual(['/circles/c1/photo/confirm', { path: 'circle-photos/c1/1.jpg' }]);
    expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(mockPost.mock.invocationCallOrder[1]);
  });

  it('NEGATIVE: a refusal (403) from the upload-url route is thrown as is and nothing is PUT', async () => {
    mockPost.mockRejectedValue({ error: { code: 'FORBIDDEN' } });
    await expect(uploadCirclePhoto('c1', file('rose.png', 'image/png'))).rejects.toEqual({ error: { code: 'FORBIDDEN' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a 4xx on the PUT is final (no retry); a 5xx is retried once', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://s.example/u', token: 't', path: 'p' } } as never);
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    await expect(uploadCirclePhoto('c1', file('rose.png', 'image/png'))).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockClear();
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(uploadCirclePhoto('c1', file('rose.png', 'image/png'))).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('NEGATIVE: a too-large or wrong-type file never reaches the network', async () => {
    await expect(uploadCirclePhoto('c1', file('big.png', 'image/png', 3 * 1024 * 1024))).rejects.toThrow();
    await expect(uploadCirclePhoto('c1', file('x.gif', 'image/gif'))).rejects.toThrow();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('POSITIVE: delete calls DELETE /photo', async () => {
    mockDelete.mockResolvedValue({} as never);
    await deleteCirclePhoto('c1');
    expect(mockDelete).toHaveBeenCalledWith('/circles/c1/photo');
  });
});

describe('deferred save: upload-url, PUT, then one confirm', () => {
  const signed = (extra: Record<string, unknown> = {}) =>
    ({ success: true, data: { uploadUrl: 'https://s.example/u', path: 'c1/p.png', ...extra } }) as never;

  it('POSITIVE: the upload-url call declares deferred_save, size and content_type; with confirm_required the confirm follows the PUT exactly once', async () => {
    mockPost.mockResolvedValueOnce(signed({ confirm_required: true })).mockResolvedValueOnce({ success: true } as never);
    await uploadCirclePhoto('c1', file('rose.png', 'image/png', 100));
    expect(mockPost).toHaveBeenNthCalledWith(1, '/circles/c1/photo/upload-url', {
      fileExtension: 'png',
      deferred_save: true,
      size: 100,
      content_type: 'image/png',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenNthCalledWith(2, '/circles/c1/photo/confirm', { path: 'c1/p.png' });
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('POSITIVE: an older backend (no confirm_required) gets no confirm and no error', async () => {
    mockPost.mockResolvedValue(signed());
    await uploadCirclePhoto('c1', file('rose.png', 'image/png'));
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a failed PUT sends no confirm and nothing is rolled back (no DELETE)', async () => {
    mockPost.mockResolvedValue(signed({ confirm_required: true }));
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    await expect(uploadCirclePhoto('c1', file('rose.png', 'image/png'))).rejects.toThrow('Failed to upload circle photo');
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a failed confirm is a failure (the caller does not update its caches)', async () => {
    mockPost.mockResolvedValueOnce(signed({ confirm_required: true })).mockRejectedValueOnce({ error: { code: 'PHOTO_NOT_FOUND' } });
    await expect(uploadCirclePhoto('c1', file('rose.png', 'image/png'))).rejects.toEqual({ error: { code: 'PHOTO_NOT_FOUND' } });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('NEGATIVE: a double submit joins the running upload: one upload-url, one PUT, one confirm', async () => {
    mockPost.mockResolvedValueOnce(signed({ confirm_required: true })).mockResolvedValueOnce({ success: true } as never);
    const f = file('rose.png', 'image/png');
    await Promise.all([uploadCirclePhoto('c1', f), uploadCirclePhoto('c1', f)]);
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a refused upload-url call is thrown as is; a file over the limit never reaches the network', async () => {
    mockPost.mockRejectedValue({ error: { code: 'FORBIDDEN' } });
    await expect(uploadCirclePhoto('c1', file('rose.png', 'image/png'))).rejects.toBeTruthy();
    mockPost.mockClear();
    await expect(uploadCirclePhoto('c1', file('big.jpg', 'image/jpeg', CIRCLE_PHOTO_MAX_BYTES + 1))).rejects.toThrow();
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('server limits (max_bytes / allowed_types) with one named fallback', () => {
  it('POSITIVE: absent from the response the fallback (the 512 KB bucket) rules, and the label is built from it', () => {
    expect(CIRCLE_PHOTO_MAX_BYTES).toBe(524288);
    expect(circlePhotoMaxLabel()).toBe('512 KB');
  });
  it('POSITIVE: max_bytes from the server replaces the fallback (label and check follow it)', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://s.example/u', path: 'p', max_bytes: 1024 * 1024 } } as never);
    await uploadCirclePhoto('c1', file('a.jpg', 'image/jpeg'));
    expect(circlePhotoMaxLabel()).toBe('1 MB');
  });
  it('NEGATIVE: a file over the limit the server just announced is not PUT and not confirmed (nothing was saved)', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://s.example/u', path: 'p', max_bytes: 1000 } } as never);
    await expect(uploadCirclePhoto('c1', file('a.jpg', 'image/jpeg', 2000))).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
  it('NEGATIVE: a type the server does not allow is refused the same way', async () => {
    mockPost.mockResolvedValue({ success: true, data: { uploadUrl: 'https://s.example/u', path: 'p', allowed_types: ['image/png'] } } as never);
    await expect(uploadCirclePhoto('c1', file('a.jpg', 'image/jpeg'))).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('F4 prepareCirclePhoto: always re-encoded, always under the bucket limit', () => {
  const draws: Array<{ w: number; h: number }> = [];
  const qualities: number[] = [];
  let sizeFor: (w: number, quality: number) => number;
  beforeEach(() => {
    draws.length = 0;
    qualities.length = 0;
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close: vi.fn() })));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn(), set fillStyle(_v: string) {} } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, _t?: string, q?: number) {
      draws.push({ w: this.width, h: this.height });
      qualities.push(q ?? 1);
      cb(new Blob([new Uint8Array(sizeFor(this.width, q ?? 1))], { type: 'image/jpeg' }));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('POSITIVE: a small image is STILL re-encoded (metadata stripped) as JPEG at 800 px / 0.8', async () => {
    sizeFor = () => 1000;
    const original = file('tiny.jpg', 'image/jpeg', 500);
    const out = await prepareCirclePhoto(original);
    expect('file' in out && out.file).toBeTruthy();
    if ('file' in out) {
      expect(out.file).not.toBe(original);
      expect(out.file.type).toBe('image/jpeg');
    }
    expect(draws[0]).toEqual({ w: 800, h: 600 });
    expect(qualities[0]).toBe(0.8);
  });

  it('POSITIVE: steps quality down, then size down, until under the target (with margin below 512 KB)', async () => {
    sizeFor = (w, q) => (w >= 800 ? 900_000 : w >= 640 ? (q <= 0.6 ? 300_000 : 600_000) : 100_000);
    const out = await prepareCirclePhoto(file('a.png', 'image/png', 10));
    expect('file' in out).toBe(true);
    if ('file' in out) expect(out.file.size).toBeLessThan(CIRCLE_PHOTO_MAX_BYTES * 0.9);
    expect(draws.some((d) => d.w === 640)).toBe(true);
  });

  it('NEGATIVE: an image that cannot fit is refused as "size"; one the browser cannot decode as "type"; a gif as "type"', async () => {
    sizeFor = () => 900_000;
    expect(await prepareCirclePhoto(file('a.png', 'image/png', 10))).toEqual({ problem: 'size' });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('bad'); }));
    expect(await prepareCirclePhoto(file('a.png', 'image/png', 10))).toEqual({ problem: 'type' });
    expect(await prepareCirclePhoto(file('a.gif', 'image/gif', 10))).toEqual({ problem: 'type' });
  });
});
