import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '@/i18n';
import { CircleCard } from '@/components/circles/CircleCard';
import { RecipientHeader } from '@/components/emergency/RecipientHeader';
import { Avatar } from '@/components/ui';
import type { Circle } from '@/api/circles';
import { getMedicationTodaySummary } from '@/api/medicationConfirmations';
import { getActivityFeed } from '@/api/activityFeed';

vi.mock('@/api/medicationConfirmations', () => ({ getMedicationTodaySummary: vi.fn() }));
vi.mock('@/api/activityFeed', () => ({ getActivityFeed: vi.fn() }));
vi.mock('@/lib/analytics', () => ({
  Analytics: { circleViewed: vi.fn(), circleSelected: vi.fn() },
}));

function makeCircle(overrides: Partial<Circle> = {}): Circle {
  return {
    id: 'c1',
    name: "Mom's Care",
    recipient_name: 'Rose',
    recipient_photo_url: null,
    role: 'owner',
    is_care_recipient: false,
    member_count: 2,
    created_at: '2026-01-01T00:00:00Z',
    access_level: 'full',
    is_premium_circle: true,
    can_edit: true,
    view_only: false,
    read_only: false,
    ...overrides,
  };
}

const styleOf = (el: Element | null | undefined): string | null =>
  el?.getAttribute('style')?.replace(/font-size:[^;]+;?/, '').trim() ?? null;
const reference = (name: string, colorKey: string | null): string | null =>
  styleOf(render(<Avatar name={name} colorKey={colorKey} />).container.firstElementChild);

async function cardAvatarStyle(circle: Circle): Promise<string | null> {
  vi.mocked(getMedicationTodaySummary).mockResolvedValue({
    total_today: 0, taken: 0, overdue: 0, not_marked_today: 0, not_marked_yesterday: 0,
    not_marked_total: 0, next_due: null, next_due_medication: null, timezone: 'America/New_York',
  });
  vi.mocked(getActivityFeed).mockResolvedValue({ activities: [], hasMore: false });
  const { container, unmount } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ul>
          <CircleCard circle={circle} />
        </ul>
      </MemoryRouter>
    </QueryClientProvider>
  );
  await screen.findByRole('link');
  const style = styleOf(container.querySelector('.avatar-dyn'));
  unmount();
  return style;
}

describe('recipient avatar colour across surfaces', () => {
  it('POSITIVE: the circle card shows the shared colour', async () => {
    const shown = await cardAvatarStyle(makeCircle({ recipient_avatar_color: 'plum' }));
    expect(shown).toContain('linear-gradient');
    // Same gradient as a bare avatar with that colour (the card's size only changes the font size).
    const strip = (v: string | null) => v?.replace(/font-size:[^;]+;?/, '').trim();
    expect(strip(shown)).toBe(strip(reference('Rose', 'plum')));
    expect(strip(shown)).not.toBe(strip(reference('Rose', null)));
    expect(shown).not.toBe(await cardAvatarStyle(makeCircle({ recipient_avatar_color: 'coral' })));
  });

  it('POSITIVE: the emergency recipient header shows the shared colour', () => {
    const { container } = render(<RecipientHeader name="Rose" colorKey="plum" />);
    const plum = reference('Rose', 'plum');
    const hash = reference('Rose', null);
    expect(styleOf(container.querySelector('.avatar-dyn'))).toBe(plum);
    expect(plum).not.toBe(hash);
  });

  it('NEGATIVE: a field the backend omits (undefined) keeps the name hash on card and header', async () => {
    const legacy = makeCircle();
    delete (legacy as { recipient_avatar_color?: unknown }).recipient_avatar_color;
    const cardStyle = await cardAvatarStyle(legacy);
    const nullStyle = await cardAvatarStyle(makeCircle({ recipient_avatar_color: null }));
    expect(cardStyle).toBe(nullStyle);
    const { container } = render(<RecipientHeader name="Rose" colorKey={undefined} />);
    expect(styleOf(container.querySelector('.avatar-dyn'))).toBe(reference('Rose', null));
  });

  it('NEGATIVE: a photo still wins over the colour', async () => {
    const { container } = render(
      <RecipientHeader name="Rose" photoUrl="https://x.supabase.co/p.jpg" colorKey="plum" />
    );
    expect(container.querySelector('img')).not.toBeNull();
    expect(container.querySelector('.avatar-dyn')).toBeNull();
  });
});
