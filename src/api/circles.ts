import { z } from 'zod';
import { apiClient } from '@/lib/api';

// PORT of mobile/src/api/circles.ts (subset needed by the layout shell +
// circle picker). The apiClient response interceptor already unwraps axios'
// `response.data`, so the value resolves to the `{ success, data }` envelope.

export type CircleAccessLevel = 'full' | 'edit' | 'view';

/**
 * A member's role in a circle. 'manager' (Premium, owner-picked) can invite and
 * remove plain members; it is only ever served while the backend's
 * `manager_role_enabled` switch is on, so a build must render it but never
 * assume it exists.
 */
export type CircleRole = 'owner' | 'manager' | 'member';

/**
 * `viewer_permissions` on GET /circles and GET /circles/:id.
 *   manage_members  invite, resend/cancel any invite, see pending invites and
 *                   push reachability, remove members (a manager: plain members only).
 *   assign_manager  make / remove managers (owner only, switch on). Served to a
 *                   FREE owner too: the endpoint answers 402 so the owner sees
 *                   the upgrade path.
 */
export type ViewerPermission = 'manage_members' | 'assign_manager';

export interface Circle {
  id: string;
  name: string;
  recipient_name: string;
  recipient_photo_url: string | null;
  /**
   * The shared colour of the care recipient's avatar (palette key or `hue:0-359`), set by the owner or a
   * manager. Optional: a backend that predates the feature omits it, and consumers treat undefined as
   * null (the name hash). A photo still wins over it.
   */
  recipient_avatar_color?: string | null;
  // NOTE: GET /circles (list) does NOT return a timezone. The care recipient's
  // timezone lives only on GET /circles/:circleId → care_recipient_timezone.
  // Use useCareRecipientTimezone(circleId) for any date/time math.
  /** 'manager' only while the backend's manager switch is on. */
  role: CircleRole;
  is_care_recipient: boolean;
  member_count: number;
  created_at: string;
  // Subscription-aware access level
  access_level: CircleAccessLevel;
  is_premium_circle: boolean;
  can_edit: boolean;
  // Membership-level view-only (set by tier downgrade caregiver cap)
  view_only: boolean;
  is_self_care?: boolean;
  // True when circle is non-selected on free tier (read-only access)
  read_only?: boolean;
  /**
   * The viewer's role and what it lets them do, served by the backend so the
   * client never derives permissions itself. OPTIONAL: a backend older than the
   * manager role omits both, and consumers then fall back to `owner_id === me`
   * (see `lib/premiumOwnership.ts`).
   */
  viewer_role?: CircleRole;
  viewer_permissions?: ViewerPermission[];
}

interface CirclesEnvelope {
  success: boolean;
  data: { circles: Circle[] };
}

export async function getCircles(): Promise<Circle[]> {
  const response = (await apiClient.get('/circles')) as unknown as CirclesEnvelope;
  return response.data.circles;
}

// ===========================================================================
// Circle edit / delete WRITE functions (plan Stage 8, Task 8.1)
// ---------------------------------------------------------------------------
// Mirrors mobile/src/api/circles.ts (updateCircle, deleteCircle). Backend
// contracts verified against backend/src/routes/circles.ts:
//   - PATCH  /circles/:circleId  (requireAuth + owner; validateBody(updateCircleSchema))
//       body { recipient_name?, recipient_dob?, recipient_conditions? }
//       (recipient_photo_url is also accepted but photo upload is out of scope)
//   - DELETE /circles/:circleId  (requireAuth + owner; soft-delete via archived_at)
// Both return the `{ success, data }` envelope (unwrapped by the interceptor).
// ===========================================================================

/**
 * Web mirror of the backend `updateCircleSchema` (backend/src/routes/circles.ts).
 * Field rules kept in lock-step with the server so client + server agree:
 *   - recipient_name: non-empty, ≤100 chars
 *   - recipient_dob: YYYY-MM-DD format + a valid calendar date
 *   - recipient_conditions: array of strings
 * All fields optional (partial update); `.strict()` rejects unknown keys.
 *
 * VALIDATION MESSAGES are i18n KEY NAMES, never prose — same contract as
 * `src/lib/vitals.ts` (`'valueOutOfRange'`, `'notesTooLong'`). Consumers map
 * them through a `messageFor()` helper into `circles:validation.*` (see
 * CreateCircleModal / EditCirclePage, mirroring VitalFormModal). Emitting prose
 * here would surface untranslated developer jargon (column names, Zod's own
 * English defaults) directly in the field-error UI.
 */
const recipientDobSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'dobFormat')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  }, 'dobInvalidDate');

export const updateCircleSchema = z
  .object({
    recipient_name: z
      .string()
      .min(1, { message: 'nameRequired' })
      .max(100, { message: 'nameTooLong' })
      .optional(),
    // `null` clears a stored date of birth (backend nullable since 2026-11-08).
    recipient_dob: recipientDobSchema.nullable().optional(),
    recipient_conditions: z.array(z.string()).optional(),
    // Owner-set circle time zone (IANA). `null` clears the override back to
    // automatic (recipient device → owner device → America/New_York). The
    // backend validates against Intl.supportedValuesOf('timeZone').
    timezone: z.string().min(1).nullable().optional(),
    // Shared colour of the recipient's avatar: a palette key or `hue:0-359`; `null` goes back to the
    // automatic (name-hash) colour. A manager may send ONLY this field.
    recipient_avatar_color: z.string().min(1).max(32).nullable().optional(),
  })
  .strict();

export type UpdateCircleRequest = z.infer<typeof updateCircleSchema>;

/**
 * PATCH /circles/:circleId — owner edits recipient name / DOB / conditions / colour; a manager may send
 * only `recipient_avatar_color`. Resolves with the saved circle when the server returns one (the colour
 * save checks it echoes the field), else undefined.
 */
export async function updateCircle(
  circleId: string,
  data: UpdateCircleRequest
): Promise<Partial<Circle> | undefined> {
  const response = (await apiClient.patch(`/circles/${circleId}`, data)) as unknown as
    | { data?: { circle?: Partial<Circle> } }
    | undefined;
  return response?.data?.circle;
}

/** DELETE /circles/:circleId — owner deletes (soft-archives) the circle. */
export async function deleteCircle(circleId: string): Promise<void> {
  await apiClient.delete(`/circles/${circleId}`);
}

// ===========================================================================
// Circle CREATE WRITE function (plan Stage 8, Task 8.6a)
// ---------------------------------------------------------------------------
// Mirrors mobile/src/api/circles.ts (circlesApi.create) + the backend contract
// in backend/src/routes/circles.ts:
//   - POST /circles  (requireAuth; validateBody(createCircleSchema))
//       body { recipient_name?, recipient_dob?, recipient_conditions?, is_self_care? }
//       (recipient_photo_url is also accepted but photo upload is out of scope)
//   - Returns 201 { success, data: { circle } } (envelope unwrapped by interceptor).
//   - Freemium: free tier owning ≥1 circle → 402 SUBSCRIPTION_REQUIRED;
//     any tier owning ≥5 circles → 403 CIRCLE_LIMIT_REACHED.
// ===========================================================================

/**
 * Web mirror of the backend `createCircleSchema` (backend/src/routes/circles.ts).
 * Field rules kept in lock-step with the server so client + server agree:
 *   - recipient_name: non-empty, ≤100 chars (required by the form — self-care
 *     resolves a name on the client before submit, see CreateCircleModal)
 *   - recipient_dob: YYYY-MM-DD format + a valid calendar date (reuses the
 *     shared `recipientDobSchema` above)
 *   - recipient_conditions: array of strings
 *   - is_self_care: boolean
 * `.strict()` rejects unknown keys.
 *
 * Validation messages are i18n KEY NAMES (see `recipientDobSchema` above).
 */
export const createCircleSchema = z
  .object({
    recipient_name: z.string().min(1, { message: 'nameRequired' }).max(100, {
      message: 'nameTooLong',
    }),
    recipient_dob: recipientDobSchema.optional(),
    recipient_conditions: z.array(z.string()).optional(),
    is_self_care: z.boolean().optional(),
    // Optional circle time zone (IANA). Omitted = automatic (today's behavior).
    timezone: z.string().min(1).optional(),
  })
  .strict();

export type CreateCircleRequest = z.infer<typeof createCircleSchema>;

/**
 * POST /circles — create a new care circle. Returns the created `Circle` so the
 * caller can navigate straight to its calendar. The backend wraps the new row
 * in `{ success, data: { circle } }`; the apiClient interceptor unwraps axios'
 * `response.data` to that envelope.
 */
export async function createCircle(
  data: CreateCircleRequest,
  opts: { idempotencyKey?: string } = {}
): Promise<Circle> {
  // First run v2 (1.4.3): the AUTOMATIC create sends an `Idempotency-Key` (16-128 of [A-Za-z0-9_-],
  // backend/src/routes/circles.ts): a replay with the same key answers 200 with the SAME circle.
  // The Create circle form sends none (unchanged).
  const response = (await apiClient.post(
    '/circles',
    data,
    opts.idempotencyKey ? { headers: { 'Idempotency-Key': opts.idempotencyKey } } : undefined
  )) as unknown as {
    success: boolean;
    data: { circle: Circle };
  };
  return response.data.circle;
}
