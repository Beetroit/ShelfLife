import api, { route } from '@forge/api';
import { getSettings } from '../db/repository';

export class AuthorizationError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = 'AuthorizationError';
    this.statusCode = statusCode;
  }
}

export interface VerifiedCallerIdentity {
  accountId: string;
  displayName: string;
  groups: Set<string>;
}

interface JiraMyselfResponse {
  accountId?: string;
  displayName?: string;
  groups?: {
    items?: Array<{ name?: string }>;
  };
}

interface JiraPermissionsResponse {
  permissions?: Record<string, { havePermission?: boolean }>;
}

export function parseCsvSet(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

/**
 * Resolves the authoritative Atlassian caller identity and group memberships
 * directly from Jira via api.asUser() (unforgeable by client or LLM payloads).
 */
export async function getVerifiedCallerIdentity(): Promise<VerifiedCallerIdentity> {
  let res: Awaited<ReturnType<ReturnType<typeof api.asUser>['requestJira']>>;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/myself?expand=groups`);
  } catch {
    throw new AuthorizationError('Authentication required: unable to verify Atlassian user.', 401);
  }

  if (!res.ok) {
    throw new AuthorizationError('Authentication required: Jira rejected user context.', 401);
  }

  const data = (await res.json()) as JiraMyselfResponse;
  const accountId = data.accountId?.trim();
  if (!accountId) {
    throw new AuthorizationError('Authentication required: missing caller accountId.', 401);
  }

  const groups = new Set(
    (data.groups?.items ?? [])
      .map((g) => g.name?.trim().toLowerCase())
      .filter((name): name is string => Boolean(name)),
  );

  return {
    accountId,
    displayName: data.displayName?.trim() || `User (${accountId.slice(0, 12)})`,
    groups,
  };
}

export async function getCallerJiraPermissions(
  permissions: readonly string[],
  issueKey?: string | null,
): Promise<Record<string, boolean>> {
  const permParam = permissions.join(',');
  const cleanIssueKey = issueKey?.trim();
  const path = cleanIssueKey
    ? route`/rest/api/3/mypermissions?permissions=${permParam}&issueKey=${cleanIssueKey}`
    : route`/rest/api/3/mypermissions?permissions=${permParam}`;

  let res: Awaited<ReturnType<ReturnType<typeof api.asUser>['requestJira']>>;
  try {
    res = await api.asUser().requestJira(path);
  } catch {
    throw new AuthorizationError('Unable to verify Jira permissions for caller.', 403);
  }

  if (!res.ok) {
    throw new AuthorizationError('Forbidden: Jira permission check failed.', 403);
  }

  const data = (await res.json()) as JiraPermissionsResponse;
  const out: Record<string, boolean> = {};
  for (const perm of permissions) {
    out[perm] = Boolean(data.permissions?.[perm]?.havePermission);
  }
  return out;
}

export async function isCallerJiraAdmin(): Promise<boolean> {
  try {
    const perms = await getCallerJiraPermissions(['ADMINISTER']);
    return Boolean(perms.ADMINISTER);
  } catch {
    return false;
  }
}

export async function assertAdminAuthorized(expectedAccountId?: string): Promise<VerifiedCallerIdentity> {
  const [identity, perms] = await Promise.all([
    getVerifiedCallerIdentity(),
    getCallerJiraPermissions(['ADMINISTER']),
  ]);

  if (expectedAccountId && expectedAccountId !== identity.accountId) {
    throw new AuthorizationError('Caller account mismatch.', 403);
  }
  if (!perms.ADMINISTER) {
    throw new AuthorizationError('Forbidden: Jira Administrator permission required.', 403);
  }
  return identity;
}

export async function assertIssueAccess(
  issueKey: string | null | undefined,
  permission: 'BROWSE_PROJECTS' | 'EDIT_ISSUES' = 'BROWSE_PROJECTS',
): Promise<void> {
  const perms = await getCallerJiraPermissions([permission, 'ADMINISTER'], issueKey);
  if (perms.ADMINISTER || perms[permission]) {
    return;
  }
  throw new AuthorizationError(`Forbidden: Jira ${permission} permission required.`, 403);
}

/**
 * Enforces strict Qualified Person (QP) authorization:
 * 1. Verified Atlassian user identity (unforgeable via api.asUser).
 * 2. Jira EDIT_ISSUES permission on the target issue (or Jira ADMINISTER).
 * 3. Membership in configured QP Jira group (default "shelflife-qp") OR explicit qp_account_ids allowlist.
 */
export async function assertQpAuthorized(
  expectedAccountId?: string,
  issueKey?: string | null,
): Promise<{ accountId: string; displayName: string }> {
  const [identity, perms, settings] = await Promise.all([
    getVerifiedCallerIdentity(),
    getCallerJiraPermissions(['EDIT_ISSUES', 'ADMINISTER'], issueKey),
    getSettings(['qp_group_name', 'qp_account_ids']),
  ]);
  const qpGroupName = settings.qp_group_name;
  const qpAccountIds = settings.qp_account_ids;

  if (expectedAccountId && expectedAccountId !== identity.accountId) {
    throw new AuthorizationError('Caller account mismatch.', 403);
  }

  if (!perms.ADMINISTER && !perms.EDIT_ISSUES) {
    throw new AuthorizationError(
      'Forbidden: Jira EDIT_ISSUES permission is required to sign a QP disposition.',
      403,
    );
  }

  const targetGroup = (qpGroupName?.trim() || 'shelflife-qp').toLowerCase();
  const allowlistedIds = parseCsvSet(qpAccountIds);

  const inGroup = identity.groups.has(targetGroup);
  const inAllowlist = allowlistedIds.has(identity.accountId);

  if (!inGroup && !inAllowlist) {
    throw new AuthorizationError(
      `Forbidden: Qualified Person (QP) authorization required (Jira group "${targetGroup}" or QP roster).`,
      403,
    );
  }

  return {
    accountId: identity.accountId,
    displayName: identity.displayName,
  };
}
