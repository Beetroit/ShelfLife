import { addJiraComment, addJiraLabel, rollbackJiraStatusIfPossible } from '../services/jira-confluence';
import { evaluateReleaseGate } from '../services/release-gate';

const RELEASE_STATUS_REGEX = /^(done|release|released|shipped|complete|completed|closed)$/i;

interface WorkflowValidatorEvent {
  issue?: { key?: string };
  transition?: {
    from?: { name?: string };
    to?: { name?: string };
    toStatus?: { name?: string };
  };
}

interface JiraUpdatedTriggerEvent {
  issue?: { key?: string };
  changelog?: {
    items?: Array<{
      field?: string;
      fromString?: string | null;
      toString?: string | null;
    }>;
  };
}

export function isReleaseTransitionStatus(statusName: string | null | undefined): boolean {
  if (!statusName) return false;
  return RELEASE_STATUS_REGEX.test(statusName.trim());
}

/**
 * Company-managed Jira workflow validator (pre-transition hard block).
 */
export async function handleWorkflowValidator(
  event: WorkflowValidatorEvent,
): Promise<{ result: boolean; errorMessage?: string }> {
  const issueKey = event.issue?.key;
  if (!issueKey) {
    return { result: true };
  }

  const targetStatus = event.transition?.to?.name ?? event.transition?.toStatus?.name;
  if (targetStatus && !isReleaseTransitionStatus(targetStatus)) {
    return { result: true };
  }

  const gate = await evaluateReleaseGate(issueKey);
  if (!gate.found || gate.allowed) {
    return { result: true };
  }

  return {
    result: false,
    errorMessage: gate.reason,
  };
}

/**
 * Universal post-transition guard (protects team-managed boards as well as company-managed).
 * Reverts unauthorized Done/Released transitions via Jira REST API and flags the issue.
 */
export async function handleReleaseGuardTrigger(
  event: JiraUpdatedTriggerEvent,
): Promise<void> {
  const issueKey = event.issue?.key;
  if (!issueKey) return;

  const statusChange = event.changelog?.items?.find(
    (item) => (item.field ?? '').toLowerCase() === 'status',
  );
  if (!statusChange || !isReleaseTransitionStatus(statusChange.toString)) {
    return;
  }
  if (isReleaseTransitionStatus(statusChange.fromString)) {
    return;
  }

  const gate = await evaluateReleaseGate(issueKey);
  if (!gate.found || gate.allowed) {
    return;
  }

  const rolledBack = await rollbackJiraStatusIfPossible(
    issueKey,
    statusChange.fromString ?? undefined,
  );
  await Promise.allSettled([
    addJiraLabel(issueKey, 'shelflife-release-blocked'),
    addJiraComment(issueKey, [
      `🚨 CRITICAL COMPLIANCE BREACH — RELEASE BLOCKED BY SHELFLIFE (${gate.batchCode})`,
      rolledBack
        ? `Status transition to "${statusChange.toString}" was automatically rolled back${statusChange.fromString ? ` to "${statusChange.fromString}"` : ''}.`
        : `Attempted transition to "${statusChange.toString}" violated ShelfLife release policy (automatic rollback unavailable on this workflow; label "shelflife-release-blocked" applied).`,
      `Violations (${gate.sopCitation}): ${gate.failedChecks.join(' | ')}`,
    ]),
  ]);
}
