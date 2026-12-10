/**
 * ANONYMOUS ANALYTICS FOR EVERYONE (owner decision 2026-12-05, 1.4.6).
 *
 * There is no usage-data consent any more: no question at sign-up or on first
 * run, no Settings switch, and the accounts that had agreed before are treated
 * exactly like everybody else. The web client is always the ANONYMOUS one:
 *
 *  - `persistence: 'memory'` (see lib/posthog): the distinct id lives in RAM
 *    for the life of the page and is never written to the device.
 *  - `identify()` is never called (`identifyAllowed` is false), so events are
 *    never joined to an account.
 *  - `before_send` strips every `*_id` property (circle_id included) and masks
 *    UUIDs in URLs and messages (`redactCaptureEvent`).
 *  - Session replay stays disabled (`disable_session_recording`).
 *
 * Mirrors mobile's always-anonymous client (services/analytics.ts). A stored
 * legacy `cc_analytics_enabled` value from an older build is simply never read.
 *
 * Kept as a module (rather than inlining `'anonymous'` at every call site) so
 * the emit-path gates keep one named seam, and so a test can pin that nothing
 * in this file can ever return a mode that identifies.
 */
export type AnalyticsMode = 'anonymous';

/** May anything at all be sent in this mode? Always: the mode is anonymous. */
export function collectionAllowed(_mode: AnalyticsMode): boolean {
  return true;
}

/**
 * May `identify()` be called in this mode? NEVER. Calling it would hand PostHog
 * the exact key the anonymous mode exists to withhold.
 */
export function identifyAllowed(_mode: AnalyticsMode): boolean {
  return false;
}

/** The mode this client runs in. Constant: no stored answer can change it. */
export function currentAnalyticsMode(): AnalyticsMode {
  return 'anonymous';
}

/** May anything at all be sent right now? The emit-path gate. */
export function analyticsCollectionAllowed(): boolean {
  return collectionAllowed(currentAnalyticsMode());
}
