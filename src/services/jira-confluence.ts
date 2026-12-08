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
  parsedMaxMktC: number | null;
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

export function parseSopMaxMktCeilingC(text: string): number | null {
  const normalized = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const patterns = [
    /maximum permitted cumulative mkt[^0-9\-+]*([+-]?\d+(?:\.\d+)?)\s*°?\s*c/i,
    /cumulative(?:\s+usp\s*<1079>)?\s+mkt\s*(?:<=|≤|<|ceiling|max|limit)[^0-9\-+]*([+-]?\d+(?:\.\d+)?)\s*°?\s*c/i,
    /sop\s*max\s*mkt[^0-9\-+]*([+-]?\d+(?:\.\d+)?)\s*°?\s*c/i,
  ];
  for (const re of patterns) {
    const m = re.exec(normalized);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val >= -90 && val <= 40) {
        return val;
      }
    }
  }
  return null;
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
          parsedMaxMktC: 8.0,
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
      parsedMaxMktC: 8.0,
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
      parsedMaxMktC: parseSopMaxMktCeilingC(plain),
    };
  } catch {
    return null;
  }
}

export interface PublishCertificateInput {
  batchCode: string;
  productName: string;
  doses: number;
  valueUsd: number;
  originHub: string;
  destHub: string;
  jiraIssueKey: string | null;
  sopPageId: string | null;
  sopTitle: string;
  sopCitation: string;
  cumulativeMktC: number;
  sopMaxMktC: number;
  remainingBudgetPct: number;
  riskLevel: string;
  legRows: Array<{
    legNumber: number;
    hubName: string;
    carrier: string;
    durationMins: number;
    avgTempC: number;
    peakTempC: number;
    legMktC: number;
    budgetBurnedPct: number;
  }>;
  decision: string;
  qpDisplayName: string;
  qpAccountId: string;
  rationale: string;
  prevHash: string;
  recordHash: string;
  timestampIso: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildCertificateStorageHtml(input: PublishCertificateInput): string {
  const legRowsHtml = input.legRows
    .map(
      (l) =>
        `<tr><td>Leg ${l.legNumber}</td><td>${escapeHtml(l.hubName)}</td><td>${escapeHtml(l.carrier)}</td><td>${l.durationMins}m</td><td>${l.avgTempC}°C</td><td>${l.peakTempC}°C</td><td>${l.legMktC}°C</td><td>${l.budgetBurnedPct}%</td></tr>`,
    )
    .join('');

  return [
    `<h1>21 CFR Part 11 / EU GDP Batch Disposition Certificate — ${escapeHtml(input.batchCode)}</h1>`,
    `<p><strong>Product:</strong> ${escapeHtml(input.productName)} | <strong>Corridor:</strong> ${escapeHtml(input.originHub)} &rarr; ${escapeHtml(input.destHub)} | <strong>Volume:</strong> ${input.doses.toLocaleString('en-US')} doses ($${input.valueUsd.toLocaleString('en-US')})</p>`,
    `<p><strong>Governing Protocol:</strong> ${escapeHtml(input.sopTitle)} (${escapeHtml(input.sopCitation)}) | <strong>Linked Jira Incident:</strong> ${escapeHtml(input.jiraIssueKey ?? 'N/A')}</p>`,
    '<h2>Deterministic USP &lt;1079&gt; Arrhenius MKT Summary</h2>',
    `<p><strong>Cumulative MKT:</strong> ${input.cumulativeMktC}°C (SOP Max ${input.sopMaxMktC}°C) | <strong>Remaining Thermal Budget:</strong> ${input.remainingBudgetPct}% | <strong>Risk Classification:</strong> ${escapeHtml(input.riskLevel)}</p>`,
    '<table><thead><tr><th>Leg</th><th>Location</th><th>Carrier / Sensor</th><th>Duration</th><th>Avg Temp</th><th>Peak Temp</th><th>Leg MKT</th><th>Burn %</th></tr></thead>',
    `<tbody>${legRowsHtml}</tbody></table>`,
    '<h2>Qualified Person (QP) Cryptographic Audit Receipt</h2>',
    `<p><strong>Authorized Decision:</strong> <code>${escapeHtml(input.decision)}</code></p>`,
    `<p><strong>Qualified Person:</strong> ${escapeHtml(input.qpDisplayName)} (<code>${escapeHtml(input.qpAccountId)}</code>)</p>`,
    `<p><strong>Timestamp (UTC):</strong> <code>${escapeHtml(input.timestampIso)}</code></p>`,
    `<p><strong>Rationale:</strong> ${escapeHtml(input.rationale)}</p>`,
    `<p><strong>SHA-256 Record Hash:</strong> <code>${escapeHtml(input.recordHash)}</code><br/><strong>Previous Chain Hash:</strong> <code>${escapeHtml(input.prevHash)}</code></p>`,
  ].join('');
}

export async function createOrUpdateConfluenceCertificatePage(
  input: PublishCertificateInput,
): Promise<{ ok: true; pageId: string; title: string; url: string | null } | { ok: false; error: string }> {
  try {
    let spaceId: string | null = null;
    if (input.sopPageId && !input.sopPageId.startsWith('sop-local-')) {
      const sopRes = await api
        .asUser()
        .requestConfluence(route`/wiki/api/v2/pages/${input.sopPageId}`);
      if (sopRes.ok) {
        const sopJson = (await sopRes.json()) as { spaceId?: string };
        spaceId = sopJson.spaceId ?? null;
      }
    }
    if (!spaceId) {
      const spacesRes = await api
        .asUser()
        .requestConfluence(route`/wiki/api/v2/spaces?type=global&status=current&limit=10`);
      if (!spacesRes.ok) {
        return {
          ok: false,
          error: `Confluence is unavailable (${spacesRes.status}). Ensure ShelfLife is installed on Confluence and you have space write access.`,
        };
      }
      const spacesData = (await spacesRes.json()) as ConfluenceSpacesResponse;
      spaceId = spacesData.results?.[0]?.id ?? null;
    }
    if (!spaceId) {
      return { ok: false, error: 'No accessible Confluence space found to publish the audit certificate.' };
    }

    const title = `ShelfLife GDP Audit Certificate — ${input.batchCode}`;
    const bodyHtml = buildCertificateStorageHtml(input);

    const existingRes = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}`);
    let page: ConfluencePageResponse | null = null;

    if (existingRes.ok) {
      const existingData = (await existingRes.json()) as ConfluencePagesSearchResponse;
      const found = existingData.results?.[0];
      if (found) {
        const nextVersion = (found.version?.number ?? 1) + 1;
        const updateRes = await api
          .asUser()
          .requestConfluence(route`/wiki/api/v2/pages/${found.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: found.id,
              status: 'current',
              title,
              body: { representation: 'storage', value: bodyHtml },
              version: { number: nextVersion, message: `Sealed ${input.decision} (${input.recordHash.slice(0, 12)})` },
            }),
          });
        if (!updateRes.ok) {
          return {
            ok: false,
            error: `Failed updating existing Confluence certificate (${updateRes.status}).`,
          };
        }
        page = (await updateRes.json()) as ConfluencePageResponse;
      }
    }

    if (!page) {
      const createRes = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spaceId,
          status: 'current',
          title,
          body: { representation: 'storage', value: bodyHtml },
        }),
      });
      if (!createRes.ok) {
        return {
          ok: false,
          error: `Failed creating Confluence audit certificate (${createRes.status}).`,
        };
      }
      page = (await createRes.json()) as ConfluencePageResponse;
    }

    const siteBase = await getSiteBaseUrl();
    const webUi = page._links?.webui ?? null;
    const url =
      siteBase && webUi
        ? `${siteBase.replace(/\/$/, '')}/wiki${webUi.startsWith('/') ? webUi : `/${webUi}`}`
        : null;

    if (input.jiraIssueKey && url) {
      await Promise.allSettled([
        api.asUser().requestJira(route`/rest/api/3/issue/${input.jiraIssueKey}/remotelink`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            globalId: `shelflife-cert-${input.batchCode}`,
            application: { type: 'com.atlassian.confluence', name: 'Confluence Audit Certificate' },
            relationship: 'documented by',
            object: {
              url,
              title,
              summary: `SHA-256 ${input.recordHash.slice(0, 16)}... (${input.decision})`,
            },
          }),
        }),
        addJiraComment(input.jiraIssueKey, [
          `📜 SEALED CONFLUENCE AUDIT CERTIFICATE PUBLISHED: ${title}`,
          `Confluence URL: ${url}`,
          `SHA-256 Receipt: ${input.recordHash} | Authorized by ${input.qpDisplayName}`,
        ]),
      ]);
    }

    return { ok: true, pageId: page.id, title: page.title, url };
  } catch (err: unknown) {
    console.warn('Confluence certificate publish failed:', err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Confluence certificate publish failed.',
    };
  }
}
