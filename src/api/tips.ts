import { apiClient } from '@/lib/api';

/** The ONE place the Tips write path lives (backend: routes/users.ts `PATCH /me/tips`). */
export const TIPS_PATH = '/users/me/tips';

export type TipsMode = 'ask' | 'on' | 'off';
export type TipsSeenValue = 'done' | 'skipped';
export type TipsSeenMap = Record<string, TipsSeenValue>;

export interface TipsPatch {
  enabled?: boolean;
  seen?: TipsSeenMap;
  /** The question "Want tips as you go?" was drawn: the server stamps the offer's first-shown time once. */
  offer_shown?: boolean;
}

export interface TipsState {
  tips_enabled: boolean;
  tips_seen: TipsSeenMap;
  tips_row_until: string | null;
  /** Optional (newer backends): how tips behave for this account. */
  tips_mode?: TipsMode;
  tips_supported?: boolean;
  /** The "Tips are off" note shows until this instant (ISO) after the period ended by itself, else null. */
  tips_note_until?: string | null;
  /** NEW server (build 14): the question may still be shown (mode `ask`, offer not expired). Absent = an older server. */
  tips_offer_open?: boolean;
}

interface TipsEnvelope {
  data: TipsState;
}

/** PATCH the Tips switch / per-guide progress. The client interceptor already resends a no-answer failure. */
export async function patchTips(body: TipsPatch): Promise<TipsState> {
  const response = (await apiClient.patch(TIPS_PATH, body)) as unknown as TipsEnvelope;
  return response.data;
}
