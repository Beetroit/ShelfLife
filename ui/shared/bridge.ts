import { invoke, router, view } from '@forge/bridge';

export async function enableAtlassianTheme(): Promise<void> {
  try {
    await view.theme.enable();
  } catch {
    // Graceful no-op outside Forge iframe during local preview
  }
}

export async function invokeBridge<T>(
  functionKey: string,
  payload?: Record<string, unknown>,
): Promise<T> {
  const result = await invoke<T>(functionKey, payload);
  return result as T;
}

export async function openJiraIssue(issueKey: string): Promise<void> {
  try {
    await router.open(`/browse/${issueKey}`);
  } catch {
    window.open(`/browse/${issueKey}`, '_blank', 'noopener,noreferrer');
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  try {
    await router.open(url);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
