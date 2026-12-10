import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Badge, Icon, SheetRow, type BadgeVariant } from '@/components/ui';
import type { CircleMember } from '@/api/circleMembers';
import { useAuthStore } from '@/store/authStore';
import { NotificationsOffBadge } from './NotificationsOffBadge';
import { fullName } from '@/lib/personName';

export interface MemberRowProps {
  member: CircleMember;
  /** Action slot for the owner / a manager (a `MoreMenu`: med reminders, manager role, remove). */
  actions?: ReactNode;
}

type RoleKey = 'owner' | 'manager' | 'caregiver' | 'careRecipient';

/**
 * Spec §6.7: owner `primary`, care recipient `coral`, caregiver `default`.
 * Manager `dusk` — distinct from the owner's moss, never terracotta (alarm).
 */
// Owner and manager share ONE filled style (owner decision 2026-10-18); the
// label tells them apart. Mobile: CircleDetailScreen adminPill / managerPill.
const roleBadgeVariant: Record<RoleKey, BadgeVariant> = {
  owner: 'primary',
  manager: 'primary',
  careRecipient: 'coral',
  caregiver: 'default',
};

function getRoleKey(member: CircleMember): RoleKey {
  if (member.is_care_recipient) return 'careRecipient';
  if (member.role === 'owner') return 'owner';
  return member.role === 'manager' ? 'manager' : 'caregiver';
}

function getDisplayName(member: CircleMember): string {
  return fullName(member.first_name, member.last_name) || member.email;
}

/** Spec §6.3.7 / §6.7: 16×16 ring-2 badge, care recipient coral + heart, medication-reminders recipient moss + bell. */
const OVERLAY_BASE =
  'absolute -bottom-0.5 -right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-cream';

/**
 * Read-only member list row (mirrors mobile's members sheet, ~CircleDetailScreen
 * L1384-1470). Avatar (initials — the backend members payload carries no
 * per-member photo) with an overlaid role indicator (heart = care recipient,
 * bell = gets the medication reminders), name + role `Badge`, and an email/role subtitle.
 * Owner-only management (set/clear medication reminders, remove) is the caller's
 * `actions` slot — a `MoreMenu` — so this component stays a pure display row.
 */
export function MemberRow({ member, actions }: MemberRowProps): ReactElement {
  const { t } = useTranslation('members');
  const currentUserId = useAuthStore((s) => s.user?.id);
  const roleKey = getRoleKey(member);

  const displayName = getDisplayName(member);
  const hasName = Boolean(fullName(member.first_name, member.last_name));
  const isCurrentUser = currentUserId != null && member.id === currentUserId;

  // Subtitle: prefer the email for named members (mobile convention); fall
  // back to the role label when there's no name. The role itself is also shown
  // as a Badge, so we never repeat the role label when an email is available.
  const roleLabel =
    roleKey === 'careRecipient'
      ? t('roles.careRecipient')
      : roleKey === 'owner'
        ? t('roles.owner')
        : roleKey === 'manager'
          ? t('roles.manager')
          : t('roles.caregiver');
  const subtitle = hasName ? member.email : roleLabel;

  return (
    <SheetRow as="li" className="gap-3 px-[18px] py-3.5">
      <div className="relative shrink-0">
        <Avatar
          size="sm"
          name={hasName ? displayName : member.email}
          colorKey={member.avatar_color}
        />
        {member.is_care_recipient ? (
          // Decorative: the role Badge right next to the name already
          // announces "Care recipient" — an aria-label here would repeat it.
          <span aria-hidden="true" className={`${OVERLAY_BASE} bg-coral`}>
            <Icon name="heart-outline" size={10} className="text-cream" />
          </span>
        ) : member.is_medication_responsible ? (
          <span
            role="img"
            aria-label={t('list.medResponsible')}
            className={`${OVERLAY_BASE} bg-moss`}
          >
            <Icon name="notifications-outline" size={10} className="text-cream" />
          </span>
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="m-0 truncate text-md font-semibold text-ink">
            {displayName}
            {isCurrentUser ? ` ${t('list.you')}` : ''}
          </p>
          <Badge variant={roleBadgeVariant[roleKey]} size="sm">
            {t(`roles.${roleKey}`)}
          </Badge>
          {member.view_only && (
            <Badge variant="default" size="sm" icon="eye-outline">
              {t('access.viewOnly')}
            </Badge>
          )}
          {member.push_reachable === false && (
            <NotificationsOffBadge firstName={member.first_name} />
          )}
        </div>
        <p className="m-0 mt-0.5 truncate text-sm text-ink-2">{subtitle}</p>
      </div>
      {actions ? <div className="shrink-0">{actions}</div> : null}
    </SheetRow>
  );
}
