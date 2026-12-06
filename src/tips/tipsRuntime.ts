import type { GuideId, TipContext } from './guides';

/**
 * Module state for the guide that is up (the host screen's context and what it accounts for on top of the page).
 * Kept out of the store because it is not data: it only exists while a guide runs.
 */

/** Dialogs, menus and sheets that count as "something on top". The tip card itself is excluded. */
const COVER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [data-tip-cover]';

function coverCount(): number {
  const found = new Set<Element>();
  document.querySelectorAll(COVER_SELECTOR).forEach((el) => {
    if (el.closest('[data-tip-card]')) return;
    found.add(el);
  });
  return found.size;
}

const FALLBACK_CTX: TipContext = { canEdit: false, canConfirmDose: false, isSelfCare: false, name: '' };

let runtime: { allowedCovers: number; ctx: TipContext } = { allowedCovers: 0, ctx: FALLBACK_CTX };

export function setActiveRuntime(next: { allowedCovers: number; ctx: TipContext }): void {
  runtime = next;
}

export function getActiveCtx(): TipContext {
  return runtime.ctx;
}

/** Is anything other than this guide's own screen on top right now? */
export function somethingOnTop(): boolean {
  return coverCount() > runtime.allowedCovers;
}

// ── guide hosts ──────────────────────────────────────────────────────────────
// A screen that offers a guide registers it here while it is settled, so "Replay page tips" can start THAT page's guide
// whatever was seen. Module state (not data): the store never sees it.

interface GuideHost {
  ctx: () => TipContext;
  /** Dialogs that belong to this guide's own screen (the add form is 1). */
  allowedDialogs: number;
  /** The REQUIRED first-run item form (the first-run marker does not block it). */
  firstRunForm: boolean;
}

const hosts = new Map<GuideId, GuideHost>();
const hostListeners = new Set<() => void>();
let hostVersion = 0;

function bumpHosts(): void {
  hostVersion += 1;
  hostListeners.forEach((fn) => fn());
}

/** Returns the unregister function; it only removes THIS registration (a later host for the same guide stays). */
export function registerGuideHost(guide: GuideId, host: GuideHost): () => void {
  hosts.set(guide, host);
  bumpHosts();
  return () => {
    if (hosts.get(guide) === host) {
      hosts.delete(guide);
      bumpHosts();
    }
  };
}

export function getGuideHost(guide: GuideId): GuideHost | undefined {
  return hosts.get(guide);
}

export function subscribeGuideHosts(fn: () => void): () => void {
  hostListeners.add(fn);
  return () => {
    hostListeners.delete(fn);
  };
}

export function guideHostsVersion(): number {
  return hostVersion;
}

export function __resetGuideHostsForTests(): void {
  hosts.clear();
  bumpHosts();
}

// ── text fields ──────────────────────────────────────────────────────────────

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden']);

/** A control the person types in (or picks from with the keyboard up): text-like inputs, textareas, selects, contenteditable. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type);
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable;
}

/** Does a text field have focus right now? (A guide never starts by itself over someone who is typing.) */
export function textFieldHasFocus(): boolean {
  return isTextField(document.activeElement);
}
