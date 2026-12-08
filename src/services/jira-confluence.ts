import api, { route } from '@forge/api';

interface JiraProjectSearchResponse {
  values?: Array<{ id: string; key: string; name: string; projectTypeKey?: string; archived?: boolean }>;
}

interface JiraProjectDirectItem {
  id: string;
  key: string;
  name: string;
  projectTypeKey?: string;
  archived?: boolean;
}

interface JiraCreateMetaIssueTypesResponse {
  issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>;
  values?: Array<{ id: string; name: string; subtask?: boolean }>;
}

interface JiraIssueResponse {
  id: string;
  key: string;
  fields?: {
    summary?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    labels?: string[];
  };
}

interface JiraTransitionsResponse {
  transitions?: Array<{
    id: string;
    name: string;
    to?: { name?: string; statusCategory?: { key?: string } };
  }>;
}

interface ConfluenceSpacesResponse {
  results?: Array<{ id: string; key: string; name: string }>;
}

interface ConfluencePageResponse {
  id: string;
  title: string;
  authorId?: string;
  ownerId?: string;
  version?: { number?: number };
  body?: { storage?: { value?: string } };
  _links?: { webui?: string };
}

interface ConfluencePagesSearchResponse {
  results?: ConfluencePageResponse[];
}

export interface ConfluenceSopDetails {
  pageId: string;
  title: string;
  versionNumber: number;
  ownerAccountId: string | null;
  webUiPath: string | null;
  excerptText: string;
}

function getClient(useAsUser: boolean) {
  return useAsUser ? api.asUser() : api.asApp();
}

export async function getSiteBaseUrl(): Promise<string | null> {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
    if (!res.ok) return null;
    const data = (await res.json()) as { baseUrl?: string };
    return data.baseUrl ?? null;
  } catch {
    return null;
  }
}

function pickBestJiraProject(
  projects: readonly JiraProjectDirectItem[],
): string | null {
  const active = projects.filter((p) => !p.archived);
  const pool = active.length > 0 ? active : projects;
  const preferred =
    pool.find((p) => p.key.toUpperCase() === 'COLD') ??
    pool.find((p) => p.projectTypeKey === 'software' || p.projectTypeKey === 'business') ??
    pool[0];
  return preferred?.key ?? null;
}

export async function detectJiraProjectKey(): Promise<string | null> {
  const searchRes = await api.asApp().requestJira(route`/rest/api/3/project/search?maxResults=25`);
  if (searchRes.ok) {
    const data = (await searchRes.json()) as JiraProjectSearchResponse;
    const key = pickBestJiraProject(data.values ?? []);
    if (key) return key;
  }

  const listRes = await api.asApp().requestJira(route`/rest/api/3/project`);
  if (listRes.ok) {
    const projects = (await listRes.json()) as JiraProjectDirectItem[];
    const key = pickBestJiraProject(projects);
    if (key) return key;
  }

  return null;
}

export async function resolveDefaultIssueTypeName(projectKey: string): Promise<string> {
  try {
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
    if (res.ok) {
      const data = (await res.json()) as JiraCreateMetaIssueTypesResponse;
      const types = (data.issueTypes ?? data.values ?? []).filter((t) => !t.subtask);
      const preferred =
        types.find((t) => /incident/i.test(t.name)) ??
        types.find((t) => /bug/i.test(t.name)) ??
        types.find((t) => /task/i.test(t.name)) ??
        types[0];
      if (preferred) return preferred.name;
    }
  } catch {
    // Fallback below
  }
  return 'Task';
}

export async function createColdChainJiraIssue(params: {
  projectKey: string;
  summary: string;
  descriptionParagraphs: string[];
  labels: string[];
  issueTypeName?: string;
}): Promise<string | null> {
  const issueTypeName =
    params.issueTypeName ?? (await resolveDefaultIssueTypeName(params.projectKey));
  const body = {
    fields: {
      project: { key: params.projectKey },
      summary: params.summary,
      issuetype: { name: issueTypeName },
      labels: params.labels,
      description: {
        type: 'doc',
        version: 1,
        content: params.descriptionParagraphs.map((text) => ({
          type: 'paragraph',
          content: [{ type: 'text', text }],
        })),
      },
    },
  };

  const res = await api.asApp().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = (await res.text()).slice(0, 300);
    console.warn('Failed to create Jira issue:', res.status, errText);
    return null;
  }
  const created = (await res.json()) as { key: string };
  return created.key;
}

export async function jiraIssueExists(issueKey: string): Promise<boolean> {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
    return res.ok;
  } catch {
    return false;
  }
}

export async function addJiraComment(
  issueKey: string,
  paragraphs: string[],
): Promise<void> {
  const body = {
    body: {
      type: 'doc',
      version: 1,
      content: paragraphs.map((text) => ({
        type: 'paragraph',
        content: [{ type: 'text', text }],
      })),
    },
  };

  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    console.warn('Failed to post Jira comment on', issueKey, res.status, (await res.text()).slice(0, 300));
  }
}

export async function addJiraLabel(issueKey: string, label: string): Promise<void> {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      update: {
        labels: [{ add: label }],
      },
    }),
  });
  if (!res.ok) {
    console.warn('Failed to add Jira label on', issueKey, res.status);
  }
}

/**
 * Attempts to roll back an unauthorized "Done"/"Released" status transition on team-managed boards.
 */
export async function rollbackJiraStatusIfPossible(
  issueKey: string,
  preferredTargetStatus?: string,
): Promise<boolean> {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`);
    if (!res.ok) return false;
    const data = (await res.json()) as JiraTransitionsResponse;
    const transitions = data.transitions ?? [];

    const target =
      (preferredTargetStatus
        ? transitions.find((t) =>
            (t.to?.name ?? t.name).toLowerCase() === preferredTargetStatus.toLowerCase(),
          )
        : undefined) ??
      transitions.find((t) =>
        /in progress|review|hold|quarantine|open|to do|backlog|selected/i.test(t.to?.name ?? t.name),
      ) ??
      transitions.find(
        (t) => Boolean(t.to?.statusCategory?.key) && t.to?.statusCategory?.key !== 'done',
      );

    if (!target) return false;

    const postRes = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transition: { id: target.id } }),
    });
    return postRes.ok;
  } catch (err: unknown) {
    console.warn('Status rollback failed for', issueKey, err);
    return false;
  }
}

export async function getJiraIssueSummary(
  issueKey: string,
  useAsUser = false,
): Promise<JiraIssueResponse | null> {
  try {
    const res = await getClient(useAsUser).requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,status,labels`,
    );
    if (!res.ok) return null;
    return (await res.json()) as JiraIssueResponse;
  } catch {
    return null;
  }
}

const SOP_TITLE = 'SOP-COLD-104: Insulin Glargine 2–8°C Stability & Excursion Release Protocol';

function buildSopStorageHtml(): string {
  return [
    '<h1>SOP-COLD-104: Pharmaceutical Cold-Chain Thermal Stability Protocol</h1>',
    '<p><strong>Governed Asset Class:</strong> Temperature-Sensitive Biologics (Insulin Glargine, Pediatric Vaccines, mAbs) — Zero Patient PHI.</p>',
    '<h2>Section 4.1 — Approved Storage &amp; Transit Band</h2>',
    '<p>Standard refrigerated biologics must be maintained between <strong>2.0°C and 8.0°C</strong> across all air, sea, and tarmac handoffs. Any exposure below <strong>0.0°C</strong> constitutes immediate freeze denaturation and automatic lot rejection.</p>',
    '<h2>Section 4.2 — Cumulative USP &lt;1079&gt; Arrhenius MKT Ceiling</h2>',
    '<p>Release decisions MUST evaluate <strong>cumulative Mean Kinetic Temperature (MKT)</strong> and cumulative lifetime thermal budget across <em>all</em> prior transit legs (&Delta;H = 83.14472 kJ/mol). Maximum permitted cumulative MKT is <strong>8.0°C</strong> and remaining thermal stability budget must be strictly greater than <strong>0%</strong>. Isolated single-leg excursion readings must never override cumulative budget exhaustion.</p>',
    '<h2>Section 4.3 — Qualified Person (QP) Cryptographic Sign-Off</h2>',
    '<p>Any batch experiencing a tarmac or reefer excursion requires a SHA-256 hash-chained disposition (<code>REROUTE</code>, <code>QUARANTINE</code>, or <code>DESTROY</code>) authorized by a designated Qualified Person before clinic release.</p>',
  ].join('');
}

export async function ensureConfluenceSopPage(): Promise<ConfluenceSopDetails | null> {
  try {
    let spacesRes = await api
      .asApp()
      .requestConfluence(route`/wiki/api/v2/spaces?type=global&status=current&limit=15`);
    if (!spacesRes.ok) {
      console.warn('Confluence unavailable or unauthorized:', spacesRes.status);
      return null;
    }
    let spacesData = (await spacesRes.json()) as ConfluenceSpacesResponse;
    if (!spacesData.results?.length) {
      spacesRes = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?status=current&limit=15`);
      if (spacesRes.ok) {
        spacesData = (await spacesRes.json()) as ConfluenceSpacesResponse;
      }
    }
    const space = spacesData.results?.[0];
    if (!space) return null;

    const existingRes = await api
      .asApp()
      .requestConfluence(route`/wiki/api/v2/pages?space-id=${space.id}&title=${SOP_TITLE}`);
    if (existingRes.ok) {
      const existingData = (await existingRes.json()) as ConfluencePagesSearchResponse;
      const page = existingData.results?.[0];
      if (page) {
        return {
          pageId: page.id,
          title: page.title,
          versionNumber: page.version?.number ?? 1,
          ownerAccountId: page.ownerId ?? page.authorId ?? null,
          webUiPath: page._links?.webui ?? null,
          excerptText:
            'Section 4.2: Cumulative USP <1079> MKT <= 8.0°C and remaining thermal budget > 0% across all transit legs; freeze (< 0.0°C) mandates rejection; QP cryptographic sign-off required (Section 4.3).',
        };
      }
    }

    const createRes = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        spaceId: space.id,
        status: 'current',
        title: SOP_TITLE,
        body: {
          representation: 'storage',
          value: buildSopStorageHtml(),
        },
      }),
    });

    if (!createRes.ok) {
      console.warn('Failed creating Confluence SOP page:', createRes.status, (await createRes.text()).slice(0, 300));
      return null;
    }

    const created = (await createRes.json()) as ConfluencePageResponse;
    return {
      pageId: created.id,
      title: created.title,
      versionNumber: created.version?.number ?? 1,
      ownerAccountId: created.ownerId ?? created.authorId ?? null,
      webUiPath: created._links?.webui ?? null,
      excerptText:
        'Section 4.2: Cumulative USP <1079> MKT <= 8.0°C and remaining thermal budget > 0% across all transit legs; freeze (< 0.0°C) mandates rejection; QP cryptographic sign-off required (Section 4.3).',
    };
  } catch (err: unknown) {
    console.warn('Confluence SOP setup skipped:', err);
    return null;
  }
}

export async function readConfluenceSopPage(
  pageId: string,
  useAsUser = false,
): Promise<ConfluenceSopDetails | null> {
  if (!pageId || pageId.startsWith('sop-local-')) {
    return null;
  }
  try {
    const res = await getClient(useAsUser).requestConfluence(
      route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
    );
    if (!res.ok) return null;
    const page = (await res.json()) as ConfluencePageResponse;
    const html = page.body?.storage?.value ?? '';
    const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return {
      pageId: page.id,
      title: page.title,
      versionNumber: page.version?.number ?? 1,
      ownerAccountId: page.ownerId ?? page.authorId ?? null,
      webUiPath: page._links?.webui ?? null,
      excerptText: plain.slice(0, 480),
    };
  } catch {
    return null;
  }
}
