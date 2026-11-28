import { useCallback, useEffect, useRef, useState } from 'react';
import { addDays } from '@/components/calendar/dateMath';
import { isPendingInviteExpired } from '@/api/circleMembers';
import { useCircle } from '@/hooks/useCircle';
import { useCalendarEvents, useEventsPresence } from '@/hooks/useCalendarEvents';
import { countDistinctMedications } from '@/utils/medicationCount';
import { useQuery } from '@tanstack/react-query';
import { getCurrentUser } from '@/api/users';
import { queryKeys } from '@/lib/queryKeys';
import { Analytics } from '@/lib/analytics';
import { groupOn, type NotificationPrefs } from '@/lib/notificationGroups';
import {
  applicableNextSteps,
  confirmAllMeds as storeConfirmAllMeds,
  firstItemKind,
  hasConfirmedAllMeds,
  isNextStepSnoozed,
  nextStepViewerRole,
  snoozeNextStep,
  type NextStepKey,
} from '@/lib/todayCoaching';
import { useAuthStore } from '@/store/authStore';
import { getDateInTimezone } from '@/utils/timezone';

// The Today next-step card's state (docs/plans/simple-ui-1-3-1.md "Next-step
// card"). Steps in order, each shown only while not done:
//   1 add the first item   2 add more medications   3 turn on reminders   4 invite someone to help
// (1.4.4 rework, owner 2026-11-28: the first item is required now, so the card must not repeat asks the person
// just declined; the invite is last and stays quiet 48 hours after "later" on the first run's All set.)
// "Not now" hides the CURRENT step for 3 days (the card, not the next step: a
// dismissal must never be answered by a second card; same rule as mobile's
// utils/nextStep.ts). The card is gone for good once all three are done.
//
// WEB divergence (reported): mobile's "reminders" step is the push permission,
// which a browser cannot grant on the user's behalf. On web the step is the
// account's medication-reminder setting: it is open only when the viewer has
// switched that group off, and its button opens Profile.

export const NEXT_STEP_ORDER: readonly NextStepKey[] = ['first_med', 'more_meds', 'reminders', 'invite'];

export type NextStepState =
  | { status: 'unknown' }
  | { status: 'none' }
  | {
      status: 'step';
      step: NextStepKey;
      position: number;
      total: number;
      snooze: () => void;
      /** "That's all of them": the more-meds step is done for good. */
      confirmAllMeds?: () => void;
      /** The circle's medication count (0 when it has none; only meaningful for `more_meds`). */
      medCount?: number;
    };

export function useNextStep(circleId: string, timezone: string | null): NextStepState {
  const { circle, canEdit, canManageMembers, members, isLoading, isOwner } = useCircle(circleId);
  const currentUserId = useAuthStore((st) => st.user?.id);
  const userQuery = useQuery({ queryKey: queryKeys.currentUser, queryFn: getCurrentUser });
  const prefs: NotificationPrefs | undefined = userQuery.data?.notification_preferences as
    | NotificationPrefs
    | undefined;
  const today = timezone ? getDateInTimezone(timezone) : '';
  const presence = useEventsPresence(
    circleId,
    today ? addDays(today, -30) : '',
    today ? addDays(today, 180) : ''
  );
  // Bumped by "Not now" / "That's all of them" so the snooze read is re-evaluated.
  const [, setSnoozeTick] = useState(0);
  // "That's all of them" must never be answered by a SECOND card in the same breath: held until this card remounts.
  const [heldAfterConfirm, setHeldAfterConfirm] = useState(false);

  const blocked = !canEdit || circle?.view_only === true;

  // HOW MANY MEDICATIONS (the "more meds" step; mirror of mobile). Presence only says whether one exists, so once it
  // does, the distinct medications over the next 31 days are counted (series roots, not dose rows). Asked only when
  // the step could be the card (owner / recipient who can add). Unknown (loading, failed) is null, never 0.
  const isRecipientEarly = members.some((m) => m.is_care_recipient && m.id === currentUserId);
  const roleEarly = nextStepViewerRole({ isOwner, isRecipient: isRecipientEarly, canManageMembers });
  const medList = useCalendarEvents(circleId, today || '', today ? addDays(today, 30) : '', {
    enabled:
      !blocked && (roleEarly === 'owner' || roleEarly === 'recipient') && presence.data?.medication === true,
  });
  const counted = countDistinctMedications(medList.data);
  const medCount: number | null =
    presence.isSuccess && presence.data?.medication === false
      ? 0
      : counted === null
        ? null
        : Math.max(counted, presence.data?.medication === true ? 1 : 0);
  const known = !isLoading && !!circle && presence.isSuccess && !userQuery.isPending;

  const liveInvites = (circle?.pending_invites ?? []).filter((i) => !isPendingInviteExpired(i)).length;
  const done: Record<NextStepKey, boolean> = {
    // Any first item counts (medication, appointment or task): an owner may start with either (1.4.4).
    first_med: firstItemKind(presence.data) !== null,
    // Two or more medications, or "That's all of them" (stored for good for this user and circle).
    more_meds: (typeof medCount === 'number' && medCount >= 2) || hasConfirmedAllMeds(circleId),
    invite: members.length > 1 || liveInvites > 0,
    // Unknown prefs (still loading / failed) count as done: never nag on a guess.
    // The old Medications group is two switches since 1.4.2; "on" keeps its old meaning: either is on.
    reminders:
      prefs === undefined
        ? true
        : groupOn(prefs, 'doses_taken') || groupOn(prefs, 'doses_not_marked'),
  };
  // Steps THIS viewer can perform (1.4.4, role-aware; mirrors mobile's utils/nextStep): the checklist is the
  // owner's, and the recipient's in the first person; a manager gets invite + reminders; a plain helper
  // gets none (Today shows the helper card instead). Inviting also needs the invite right.
  const isRecipient = members.some((m) => m.is_care_recipient && m.id === currentUserId);
  const role = nextStepViewerRole({ isOwner, isRecipient, canManageMembers });
  const applicable = applicableNextSteps(role, NEXT_STEP_ORDER).filter((s) =>
    s === 'invite' ? canManageMembers : true
  );
  const open = applicable.filter((s) => !done[s]);
  // An unknown medication count shows nothing, and never skips ahead to a later step.
  const countUnknown = open[0] === 'more_meds' && medCount === null;

  // next_step_completed: a step that was open and became done while on screen.
  const wasOpen = useRef<Partial<Record<NextStepKey, boolean>>>({});
  useEffect(() => {
    if (!known || blocked) return;
    for (const s of applicable) {
      if (wasOpen.current[s] === true && done[s] && !(s === 'more_meds' && hasConfirmedAllMeds(circleId))) Analytics.nextStepCompleted(
          s,
          s === 'first_med' ? { first_item_kind: firstItemKind(presence.data) ?? 'other' } : undefined
        );
      wasOpen.current[s] = !done[s];
    }
  });

  const snooze = useCallback(
    (step: NextStepKey) => {
      snoozeNextStep(circleId, step);
      setSnoozeTick((n) => n + 1);
    },
    [circleId]
  );

  if (!known) return { status: 'unknown' };
  if (blocked || open.length === 0 || countUnknown || heldAfterConfirm) return { status: 'none' };
  const current = open[0];
  if (isNextStepSnoozed(circleId, current)) return { status: 'none' };
  return {
    status: 'step',
    step: current,
    position: applicable.indexOf(current) + 1,
    total: applicable.length,
    snooze: () => snooze(current),
    confirmAllMeds: () => {
      storeConfirmAllMeds(circleId);
      setHeldAfterConfirm(true);
      setSnoozeTick((n) => n + 1);
    },
    medCount: medCount ?? 0,
  };
}
