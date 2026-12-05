import { putEmailPreferences } from '@/api/users';
import {
  clearEmailPreferences,
  flushEmailPreferences,
  hasQueuedEmailPreferences,
  queueEmailPreferencesForSignup,
} from '@/lib/emailPreferencesSync';

vi.mock('@/api/users', () => ({ putEmailPreferences: vi.fn() }));

describe('an answer changed while the older one is on the wire', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearEmailPreferences();
  });

  it('is sent afterwards, and is the last one the server sees', async () => {
    let release: () => void = () => {};
    vi.mocked(putEmailPreferences)
      .mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({} as never))))
      .mockResolvedValue({} as never);
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: false, path: 'apple' });
    const first = flushEmailPreferences('u1');
    queueEmailPreferencesForSignup('u1', { region: 'europe', consent: true, path: 'apple' });
    void flushEmailPreferences('u1');
    release();
    await first;
    await vi.waitFor(() => expect(hasQueuedEmailPreferences('u1')).toBe(false));
    expect(vi.mocked(putEmailPreferences).mock.calls.map((c) => c[0].marketing_consent)).toEqual([false, true]);
  });
});
