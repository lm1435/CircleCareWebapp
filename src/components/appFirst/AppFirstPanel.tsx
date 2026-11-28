import type { ReactElement } from 'react';
import { useAppFirstPanel } from '@/hooks/useAppFirstPanel';
import { AppFirstBlock } from './AppFirstBlock';
import { DesktopQrCard } from './DesktopQrCard';

/**
 * The first screen after a web join or web login (Today): phone and tablet get the "Get the app" block, a
 * desktop gets the QR card. Dismissible; back at most once a week; never when the account already has the app.
 * The desktop card shows only for accounts under 14 days (age from `GET /users/me`); desktop flows are otherwise unchanged.
 */
export function AppFirstPanel(): ReactElement | null {
  const { show, young, device, dismiss } = useAppFirstPanel();
  if (!show) return null;
  if (device.kind === 'desktop') return young ? <DesktopQrCard onDismiss={dismiss} /> : null;
  return <AppFirstBlock surface="post_join" onDismiss={dismiss} />;
}
