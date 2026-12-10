import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, Eyebrow, Modal, Text } from '@/components/ui';
import { getCurrentUser } from '@/api/users';
import { Analytics } from '@/lib/analytics';
import { legalUrl } from '@/lib/legalLinks';
import { queryKeys } from '@/lib/queryKeys';
import { useAuthStore } from '@/store/authStore';

/**
 * The release this note describes. Web ships independently of the app, so the note is armed by this constant
 * (not by a build version). To announce something new: change it and the copy together (the seen-key follows it).
 */
export const WHATS_NEW_VERSION = '1.4.6';
/** Seen flag, one per account on this browser: `cc_whats_new_<version>:<userId>`. */
export const whatsNewSeenKey = (userId: string): string => `cc_whats_new_${WHATS_NEW_VERSION.replace(/\./g, '_')}:${userId}`;
/** An account created within this many days has seen no earlier version: nothing is new to it. */
export const WHATS_NEW_NEW_ACCOUNT_DAYS = 7;
/** e2e override (same idea as `cc:tips:force`): 'off' keeps the note away from specs about something else. */
export const WHATS_NEW_FORCE_KEY = 'cc:whats-new:force';

const DAY_MS = 24 * 60 * 60 * 1000;

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string): void {
  try {
    window.localStorage.setItem(key, 'true');
  } catch {
    // Storage blocked: the note still closes for this page's lifetime via state.
  }
}

/**
 * One-time "What's New" note, the web twin of mobile's WhatsNewModal (same three items, same order and wording in
 * both languages, then the Privacy Policy line). Shown once per account on this browser, never to an account
 * under 7 days old (stamped seen instead), never signed out (it lives inside the signed-in layout and also
 * waits for the profile read). An unreadable `created_at` fails open, like mobile.
 */
export function WhatsNewNotice(): ReactElement | null {
  const { t, i18n } = useTranslation('common');
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);
  const { data: profile } = useQuery({
    queryKey: queryKeys.currentUser,
    queryFn: getCurrentUser,
    enabled: isAuthenticated,
  });
  const [open, setOpen] = useState(false);
  // Decided to show, but waiting for any other dialog to close first (never stacked over a modal).
  const [pending, setPending] = useState(false);
  const decidedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !userId || !profile || decidedFor.current === userId) return;
    decidedFor.current = userId;
    if (read(WHATS_NEW_FORCE_KEY) === 'off') return;
    const key = whatsNewSeenKey(userId);
    if (read(key)) return;
    const created = Date.parse(profile.created_at);
    if (Number.isFinite(created) && Date.now() - created < WHATS_NEW_NEW_ACCOUNT_DAYS * DAY_MS) {
      write(key);
      return;
    }
    setPending(true);
  }, [isAuthenticated, userId, profile]);

  // NEVER OVER ANOTHER DIALOG: open only while no `aria-modal` element is in the page; re-check on DOM changes.
  useEffect(() => {
    if (!pending) return;
    const tryOpen = (): boolean => {
      if (document.querySelector('[aria-modal="true"]')) return false;
      setPending(false);
      setOpen(true);
      Analytics.whatsNewShown(WHATS_NEW_VERSION);
      return true;
    };
    if (tryOpen()) return;
    const observer = new MutationObserver(() => {
      if (tryOpen()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal'] });
    return () => observer.disconnect();
  }, [pending]);

  if (!open || !isAuthenticated || !userId) return null;

  const dismiss = (action: 'got_it' | 'close'): void => {
    Analytics.whatsNewDismissed(action);
    write(whatsNewSeenKey(userId));
    setOpen(false);
  };

  const items = [
    { title: t('whatsNew.editTimesTitle'), body: t('whatsNew.editTimesBody') },
    { title: t('whatsNew.doseReportTitle'), body: t('whatsNew.doseReportBody') },
    { title: t('whatsNew.vitalsTitle'), body: t('whatsNew.vitalsBody') },
  ];

  return (
    <Modal
      title={t('whatsNew.title')}
      onClose={() => dismiss('close')}
      closeLabel={t('close')}
      size="sm"
      footer={
        <Button variant="primary" onClick={() => dismiss('got_it')}>
          {t('whatsNew.gotIt')}
        </Button>
      }
    >
      <div data-testid="whats-new-notice">
        <Eyebrow>{t('whatsNew.badge', { version: WHATS_NEW_VERSION })}</Eyebrow>
        <ul className="m-0 mt-2 list-none p-0">
          {items.map((item, index) => (
            <li
              key={item.title}
              className={`flex flex-col gap-1 py-3 ${index > 0 ? 'border-t border-line' : ''}`}
            >
              <Text variant="bodySemiBold">{item.title}</Text>
              <Text variant="body" className="text-ink-2">
                {item.body}
              </Text>
            </li>
          ))}
        </ul>
        <a
          data-testid="whats-new-privacy-link"
          href={legalUrl('privacy', i18n.language)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => Analytics.whatsNewPrivacyLinkTapped()}
          className="mt-2 block border-t border-line pt-3 text-sm text-moss-mid underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {t('whatsNew.privacyNotice')}
        </a>
      </div>
    </Modal>
  );
}
