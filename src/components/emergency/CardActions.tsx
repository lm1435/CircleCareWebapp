import type { MouseEvent, ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { MoreMenu, type MoreMenuEntry } from '@/components/ui';
import { Analytics, type EmergencyItemType } from '@/lib/analytics';

export interface CardActionsProps {
  onEdit: () => void;
  onDelete: () => void;
  /** Present only when the item can become the primary one (not already primary). */
  onMakePrimary?: () => void;
  /** Which list the card is in (analytics enum). */
  itemType: EmergencyItemType;
  /** Item display name — builds the trigger's accessible label ("Actions for Dr. Chen"). */
  name: string;
  /** Accessible label for the Edit item (item-specific, e.g. "Edit doctor Dr. Chen"). */
  editLabel: string;
  /** Accessible label for the Delete item (item-specific, e.g. "Delete doctor Dr. Chen"). */
  deleteLabel: string;
}

/**
 * Was a menu (`role="menu"`, any `useMenu` panel) open when the current click's mousedown
 * happened? useMenu closes an open menu on an outside MOUSEDOWN, so by the time the click
 * reaches the card the menu is already gone: the click alone cannot tell "dismiss the menu"
 * from "open this card". A document-level CAPTURE listener runs before useMenu's (bubble)
 * one and records the answer. Installed once, on first use (no listener in a page without
 * a card).
 */
let menuOpenAtMouseDown = false;
let mouseDownWatchInstalled = false;
function watchMenuAtMouseDown(): void {
  if (mouseDownWatchInstalled || typeof document === 'undefined') return;
  mouseDownWatchInstalled = true;
  document.addEventListener(
    'mousedown',
    () => {
      menuOpenAtMouseDown = document.querySelector('[role="menu"]') !== null;
    },
    true
  );
}

/**
 * Clicking a card's body opens Edit, but never when the click lands on a real control inside
 * it (the "…" menu, a phone or maps link, the visits link), when it ends a text selection
 * (copying a member ID or a phone number), or when it only dismissed an open menu. Keyboard
 * users reach Edit through the menu, which is why the card itself is not made focusable.
 */
export function cardBodyEdit(onEdit?: () => void): ((event: MouseEvent<HTMLElement>) => void) | undefined {
  if (!onEdit) return undefined;
  watchMenuAtMouseDown();
  return (event) => {
    const dismissedMenu = menuOpenAtMouseDown;
    menuOpenAtMouseDown = false;
    const target = event.target as HTMLElement;
    if (target.closest('a, button, input, select, textarea, [role="menu"], [role="menuitem"]')) return;
    if (dismissedMenu) return;
    if ((window.getSelection()?.toString() ?? '').length > 0) return;
    onEdit();
  };
}

/**
 * Per-item overflow menu (spec §6.6): a single 44px `ellipsis-horizontal` `MoreMenu`
 * trigger, right-aligned in the card's header row, with Edit, Make primary (only while the
 * item is not primary) and Remove (destructive, last). Hidden in print (`no-print` +
 * `data-print-hide`). Each pick fires `emergency_item_menu` (enums only).
 */
export function CardActions({
  onEdit,
  onDelete,
  onMakePrimary,
  itemType,
  name,
  editLabel,
  deleteLabel,
}: CardActionsProps): ReactElement {
  const { t } = useTranslation('emergency');
  const { circleId = '' } = useParams<{ circleId: string }>();
  const items: MoreMenuEntry[] = [
    {
      id: 'edit',
      label: editLabel,
      icon: 'create-outline',
      onSelect: () => {
        Analytics.emergencyItemMenu(circleId, itemType, 'edit');
        onEdit();
      },
    },
    ...(onMakePrimary
      ? [
          {
            id: 'make-primary',
            label: t('edit.makePrimary'),
            icon: 'star' as const,
            onSelect: () => {
              Analytics.emergencyItemMenu(circleId, itemType, 'make_primary');
              onMakePrimary();
            },
          },
        ]
      : []),
    {
      id: 'delete',
      label: deleteLabel,
      icon: 'trash-outline',
      danger: true,
      onSelect: () => {
        Analytics.emergencyItemMenu(circleId, itemType, 'remove');
        onDelete();
      },
    },
  ];
  return (
    <div className="no-print" data-print-hide>
      <MoreMenu label={t('edit.itemActionsAria', { name })} items={items} />
    </div>
  );
}
