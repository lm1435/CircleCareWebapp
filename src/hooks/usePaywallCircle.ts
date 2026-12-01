import { useMemo } from 'react';
import { useCircles } from '@/hooks/useCircles';
import { useCircleMembers } from '@/hooks/useCircleMembers';
import { peekViewedCircle } from '@/lib/lastViewedCircle';
import { useAuthStore } from '@/store/authStore';
import type { Circle } from '@/api/circles';
import type { CircleMember } from '@/api/circleMembers';

/** The most member avatars the paywall hero draws before the "+N" chip. */
export const PAYWALL_HERO_MAX_AVATARS = 3;

export interface PaywallHeroPerson {
  id: string;
  /** First + last name, else email: drives the initial and the name-hash colour (never shown as text). */
  name: string;
  colorKey: string | null;
}

export interface PaywallCircle {
  /** The care recipient's name for the headline; null = use the context's existing headline. */
  recipientName: string | null;
  /** Up to three real members (owner, managers, recipient, caregivers). Empty below two members. */
  avatars: PaywallHeroPerson[];
  /** Members past the three drawn: the "+N" chip, 0 = no chip. */
  more: number;
}

const EMPTY: PaywallCircle = { recipientName: null, avatars: [], more: 0 };

function fullName(m: CircleMember): string {
  const name = [m.first_name, m.last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return name || m.email;
}

/**
 * Which circle the paywall speaks about: the explicit one (onboarding's parked circle), else the
 * circle last open, else the only circle the person has. It must be in the circles list to count.
 */
export function pickPaywallCircleId(
  circles: readonly Pick<Circle, 'id'>[] | undefined,
  preferred: string | null | undefined,
  lastViewed: string | null
): string | null {
  if (!circles || circles.length === 0) return null;
  const has = (id: string | null | undefined): id is string => !!id && circles.some((c) => c.id === id);
  if (has(preferred)) return preferred;
  if (has(lastViewed)) return lastViewed;
  return circles.length === 1 ? circles[0]!.id : null;
}

/**
 * The hero + headline data, pure so every rule is unit-testable.
 *
 * - Avatars only when the circle has at least TWO members: alone, the owner is no "circle" yet, and
 *   the hero shows the logo by itself (never placeholder people).
 * - The recipient's name only when it is someone else: not for a self-care circle, not when the
 *   viewer IS the recipient, not when it is blank.
 */
export function paywallCircleFrom(
  circle: Pick<Circle, 'recipient_name' | 'is_self_care' | 'is_care_recipient'> | undefined,
  members: readonly CircleMember[],
  viewerId: string | null | undefined
): PaywallCircle {
  if (!circle) return EMPTY;
  const viewerIsRecipient =
    circle.is_care_recipient === true ||
    (viewerId != null && members.some((m) => m.id === viewerId && m.is_care_recipient));
  const trimmed = circle.recipient_name?.trim() ?? '';
  const recipientName = !circle.is_self_care && !viewerIsRecipient && trimmed ? trimmed : null;
  if (members.length < 2) return { recipientName, avatars: [], more: 0 };
  const shown = members.slice(0, PAYWALL_HERO_MAX_AVATARS);
  return {
    recipientName,
    avatars: shown.map((m) => ({ id: m.id, name: fullName(m), colorKey: m.avatar_color ?? null })),
    more: members.length - shown.length,
  };
}

/** The paywall's circle: `preferredCircleId` is onboarding's parked circle (or null). */
export function usePaywallCircle(preferredCircleId: string | null | undefined): PaywallCircle {
  const { data: circles } = useCircles();
  // Read once per render from memory; the paywall never changes circle while it is open.
  const circleId = pickPaywallCircleId(circles, preferredCircleId, peekViewedCircle());
  const { members } = useCircleMembers(circleId ?? '');
  const viewerId = useAuthStore((s) => s.user?.id);
  const circle = useMemo(() => circles?.find((c) => c.id === circleId), [circles, circleId]);
  return useMemo(
    () => (circleId ? paywallCircleFrom(circle, members, viewerId) : EMPTY),
    [circleId, circle, members, viewerId]
  );
}
