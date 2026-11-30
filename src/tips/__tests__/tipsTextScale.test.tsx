import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import '@/i18n';

vi.mock('@/api/tips', () => ({ patchTips: vi.fn(), TIPS_PATH: '/users/me/tips' }));
vi.mock('@/api/users', async (orig) => ({
  ...(await orig<typeof import('@/api/users')>()),
  getCurrentUser: vi.fn(),
}));

import { getCurrentUser } from '@/api/users';
import { useAuthStore } from '@/store/authStore';
import { queryClient } from '@/lib/queryClient';
import { cardButtonsStacked } from '../guides';
import { TipsProvider, tipContext, useTipGuide } from '../TipsProvider';
import { TipsOffer } from '../TipsOffer';
import { tipTargetProps } from '../targets';
import { STACK_FONT_SCALE, TIP_CHROME_TEXT, rootFontScale } from '../textScale';
import { __resetGuideHostsForTests } from '../tipsRuntime';
import { __resetTipsStoreForTests } from '../tipsStore';

const getUser = vi.mocked(getCurrentUser);
const BOX = { x: 20, y: 100, width: 220, height: 44, top: 100, left: 20, right: 240, bottom: 144, toJSON: () => ({}) };
const account = (over: Record<string, unknown> = {}) =>
  ({ id: 'u1', tips_enabled: true, tips_mode: 'on', tips_seen: {}, tips_row_until: '2099-01-01T00:00:00Z', ...over }) as never;

function Form(): ReactElement {
  useTipGuide({ guide: 'form_medication', ready: true, ctx: tipContext({ canEdit: true, isSelfCare: false, name: 'R' }) });
  return (
    <div>
      <button type="button" {...tipTargetProps('med_name')}>name</button>
      <button type="button" {...tipTargetProps('med_time')}>time</button>
      <button type="button" {...tipTargetProps('reminders_row')}>rem</button>
    </div>
  );
}
function renderIn(node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TipsProvider />
        {node}
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const setRootFont = (px: number | null) => {
  if (px === null) document.documentElement.style.removeProperty('font-size');
  else document.documentElement.style.fontSize = `${px}px`;
  fireEvent(window, new Event('resize'));
};

beforeEach(() => {
  window.localStorage.clear();
  queryClient.clear();
  __resetTipsStoreForTests();
  __resetGuideHostsForTests();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect);
  useAuthStore.setState({ user: { id: 'u1' } as never });
  getUser.mockResolvedValue(account());
});
afterEach(() => {
  setRootFont(null);
  vi.restoreAllMocks();
});

describe('item 5: text scaling of the tip chrome', () => {
  it('POSITIVE counter, Skip tips, Back and the primary share ONE size class; Skip is not larger than the counter', async () => {
    renderIn(<Form />);
    await screen.findByTestId('tip-card');
    await userEvent.click(screen.getByTestId('tip-next')); // tip 2 has Back too
    await screen.findByTestId('tip-back');
    for (const id of ['tip-progress', 'tip-skip', 'tip-back', 'tip-next']) {
      expect(screen.getByTestId(id).className, id).toContain(TIP_CHROME_TEXT);
    }
    // No larger size class on Skip than the counter (none of the bigger text-* steps).
    expect(screen.getByTestId('tip-skip').className).not.toMatch(/\btext-(md|lg|xl|2xl|base)\b/);
    expect(screen.getByTestId('tip-skip').className).toContain('font-normal');
  });

  it('POSITIVE a large default font size (200% of 16px): Back and the primary stack full width, primary first', async () => {
    setRootFont(32);
    expect(rootFontScale()).toBeGreaterThanOrEqual(STACK_FONT_SCALE);
    renderIn(<Form />);
    await screen.findByTestId('tip-card');
    await userEvent.click(screen.getByTestId('tip-next'));
    await screen.findByTestId('tip-back');
    const row = screen.getByTestId('tip-next').parentElement as HTMLElement;
    expect(row.className).toContain('flex-col');
    expect(row.className).not.toContain('flex-row-reverse');
    expect(screen.getByTestId('tip-next').className).toContain('w-full');
    expect(screen.getByTestId('tip-back').className).toContain('w-full');
    expect(row.firstElementChild).toBe(screen.getByTestId('tip-next'));
  });

  it('NEGATIVE normal text: the two buttons share a row (Back far left, primary far right), not stacked', async () => {
    renderIn(<Form />);
    await screen.findByTestId('tip-card');
    await userEvent.click(screen.getByTestId('tip-next'));
    await screen.findByTestId('tip-back');
    const row = screen.getByTestId('tip-next').parentElement as HTMLElement;
    expect(row.className).toContain('flex-row-reverse');
    expect(row.className).not.toContain('flex-col');
    expect(screen.getByTestId('tip-next').className).not.toContain('w-full');
  });

  it('POSITIVE the stacking estimate follows the font scale; NEGATIVE a narrow-card default still stacks', () => {
    expect(cardButtonsStacked(360, 'Next', 'Back', 1)).toBe(false);
    expect(cardButtonsStacked(360, 'Next', 'Back', 2)).toBe(true);
    expect(cardButtonsStacked(240, 'Next', null, 1)).toBe(true);
    expect(cardButtonsStacked(360, 'Next', null, 2)).toBe(false); // a single button never needs stacking by the estimate
  });

  it('POSITIVE the question row\'s two answers stack full width at large text and share one size class', async () => {
    setRootFont(32);
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true }));
    renderIn(<TipsOffer surface="today" />);
    const group = await screen.findByTestId('tips-offer-actions');
    await waitFor(() => expect(group.className).toContain('flex-col'));
    for (const id of ['tips-offer-show', 'tips-offer-no']) {
      expect(screen.getByTestId(id).className, id).toContain('w-full');
      expect(screen.getByTestId(id).className, id).toContain(TIP_CHROME_TEXT);
    }
  });

  it('NEGATIVE the question row at normal text keeps its answers side by side', async () => {
    getUser.mockResolvedValue(account({ tips_mode: 'ask', tips_offer_open: true }));
    renderIn(<TipsOffer surface="today" />);
    const group = await screen.findByTestId('tips-offer-actions');
    expect(group.className).not.toContain('flex-col');
    expect(screen.getByTestId('tips-offer-show').className).not.toContain('w-full');
  });
});
