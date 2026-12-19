import { hasPermission } from './authorization';

/**
 * Own-versus-all scope for staff reports. `reports.view` holders see everyone and may pick a
 * staff member; holders of only `reports.own.view` see their own collections. This is a context
 * policy enforced in route code (ADR 0005), not a second configurable permission.
 */
export type StaffReportScope =
  | { ok: true; mode: 'all'; staffId: string | null }
  | { ok: true; mode: 'self'; staffId: string }
  | { ok: false; status: 401 | 403; code: string; error: string };

export function resolveStaffReportScope(
  userId: string,
  requestedStaffId: unknown,
): StaffReportScope {
  if (!userId) {
    return {
      ok: false,
      status: 401,
      code: 'authentication_required',
      error: 'Authentication required',
    };
  }
  const requested =
    typeof requestedStaffId === 'string' && requestedStaffId.trim()
      ? requestedStaffId.trim()
      : null;
  if (hasPermission(userId, 'reports.view')) return { ok: true, mode: 'all', staffId: requested };
  if (!hasPermission(userId, 'reports.own.view')) {
    return {
      ok: false,
      status: 403,
      code: 'permission_denied',
      error: 'Insufficient permissions',
    };
  }
  if (requested && requested !== userId) {
    return {
      ok: false,
      status: 403,
      code: 'staff_report_forbidden',
      error: "Only owners and managers can view another staff member's report",
    };
  }
  return { ok: true, mode: 'self', staffId: userId };
}
