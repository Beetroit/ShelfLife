import { randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import * as jose from 'jose';

const PORT = Number(process.env.PORT ?? 8787);
const FORGE_APP_ID =
  process.env.FORGE_APP_ID ??
  'ari:cloud:ecosystem::app/ca60d385-64f2-4265-98cd-c742e2fa0d7c';
const FORGE_BRIDGE_URL = (process.env.FORGE_BRIDGE_URL ?? '').trim();
const FORGE_BRIDGE_MAP_RAW = (process.env.FORGE_BRIDGE_MAP_JSON ?? '').trim();
const FORGE_ALLOW_SINGLE_TENANT_FALLBACK =
  process.env.FORGE_ALLOW_SINGLE_TENANT_FALLBACK === 'true';
const FORGE_BRIDGE_SECRET = (process.env.SHELFLIFE_A2A_SECRET ?? '').trim();
const JWKS_URL =
  process.env.FORGE_JWKS_URL ??
  'https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json';
const MAX_JSON_RPC_BYTES = 65_536;

interface ForgeTokenPayload extends jose.JWTPayload {
  app?: { id?: string; installationId?: string };
  context?: { cloudId?: string };
}

function isAllowedForgeBridgeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return (
      parsed.hostname.endsWith('.atlassian.app') ||
      parsed.hostname.endsWith('.atlassian-dev.net') ||
      parsed.hostname.endsWith('.atlassian.net')
    );
  } catch {
    return false;
  }
}

function parseBridgeMap(rawJson: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawJson) return map;
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  for (const [tenantKey, urlVal] of Object.entries(parsed)) {
    if (typeof urlVal === 'string' && isAllowedForgeBridgeUrl(urlVal.trim())) {
      map.set(tenantKey.trim(), urlVal.trim());
    }
  }
  return map;
}

const TENANT_BRIDGE_MAP = parseBridgeMap(FORGE_BRIDGE_MAP_RAW);

function resolveTenantBridgeUrl(payload: ForgeTokenPayload): string | null {
  const tenantIds = [
    payload.context?.cloudId,
    payload.app?.installationId,
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  for (const tid of tenantIds) {
    const mapped = TENANT_BRIDGE_MAP.get(tid);
    if (mapped) return mapped;
  }

  if (
    FORGE_ALLOW_SINGLE_TENANT_FALLBACK &&
    FORGE_BRIDGE_URL &&
    isAllowedForgeBridgeUrl(FORGE_BRIDGE_URL)
  ) {
    return FORGE_BRIDGE_URL;
  }
  return null;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

const jwks = jose.createRemoteJWKSet(new URL(JWKS_URL));

interface A2aPart {
  kind?: string;
  type?: string;
  text?: string;
}

interface A2aMessage {
  role?: string;
  parts?: A2aPart[];
  messageId?: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: {
    id?: string;
    message?: A2aMessage;
  };
}

interface BridgeSingleBatchResponse {
  ok: boolean;
  mode: 'SINGLE_BATCH';
  batch: {
    batchCode: string;
    productName: string;
    doses: number;
    valueUsd: number;
    originHub: string;
    destHub: string;
    jiraIssueKey: string | null;
  };
  thermalState: {
    cumulativeMktC: number;
    sopMaxMktC: number;
    remainingBudgetPct: number;
    spoilageCountdownMins: number | null;
    singleExcursionLooksSafe: boolean;
    cumulativeBreached: boolean;
    riskLevel: string;
  };
  releaseGate: {
    allowed: boolean;
    reason: string;
    sopCitation: string;
    failedChecks: string[];
  };
  stakeholders: {
    sopTitle: string;
    sopOwnerName: string;
    qualifiedPersons: string[];
    depotTeams: string[];
  };
  rescueOptions: Array<{
    rank: number;
    decision: string;
    title: string;
    dosesSaved: number;
    netRoiUsd: number;
    feasible: boolean;
    rationale: string;
  }>;
}

interface BridgeCorridorResponse {
  ok: boolean;
  mode: 'CORRIDOR_SUMMARY';
  batches: Array<{
    batch: {
      batchCode: string;
      productName: string;
      doses: number;
      valueUsd: number;
      jiraIssueKey: string | null;
    };
    thermalState: {
      cumulativeMktC: number;
      sopMaxMktC: number;
      remainingBudgetPct: number;
      riskLevel: string;
    };
    topRescue: {
      title: string;
      dosesSaved: number;
    } | null;
  }>;
}

type BridgeResponse = BridgeSingleBatchResponse | BridgeCorridorResponse;

async function verifyForgeInvocationToken(
  authHeader: string | undefined,
): Promise<ForgeTokenPayload> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Missing Bearer Forge Invocation Token.');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const { payload } = await jose.jwtVerify(token, jwks, {
    issuer: 'forge/invocation-token',
    audience: FORGE_APP_ID,
    algorithms: ['RS256'],
  });
  return payload as ForgeTokenPayload;
}

function extractMessageText(params: JsonRpcRequest['params']): string {
  const parts = params?.message?.parts ?? [];
  const texts = parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .filter((t) => t.length > 0);
  return texts.join('\n').trim() || 'Inspect active cold-chain batches';
}

async function fetchDeterministicForensics(
  messageText: string,
  bridgeUrl: string | null,
): Promise<BridgeResponse | null> {
  if (!bridgeUrl || !FORGE_BRIDGE_SECRET) {
    return null;
  }
  const res = await fetch(bridgeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-shelflife-secret': FORGE_BRIDGE_SECRET,
    },
    body: JSON.stringify({ messageText }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Forge bridge HTTP ${res.status}`);
  }
  return (await res.json()) as BridgeResponse;
}

function formatForensicsMarkdown(
  messageText: string,
  data: BridgeResponse | null,
): string {
  if (!data || !data.ok) {
    return [
      '### ShelfLife Commander — Cold-Chain Assessment',
      'Unable to reach Forge SQL bridge for live telemetry. Ensure `FORGE_BRIDGE_URL` is configured and Demo Crisis World is seeded.',
    ].join('\n\n');
  }

  if (data.mode === 'SINGLE_BATCH') {
    const { batch, thermalState, releaseGate, stakeholders, rescueOptions } = data;
    const trapBanner = thermalState.singleExcursionLooksSafe
      ? '> **⚠️ Isolated AI Trap Detected:** Latest spike alone looks under 50% allowance, but connected multi-leg history proves cumulative budget is critically depleted.\n\n'
      : '';

    const rescueLines = rescueOptions
      .map(
        (opt) =>
          `${opt.rank}. **${opt.title}** (${opt.decision}) — ${opt.feasible ? `Saves ${opt.dosesSaved.toLocaleString('en-US')} doses · Net ROI $${opt.netRoiUsd.toLocaleString('en-US')}` : 'Infeasible'} — ${opt.rationale}`,
      )
      .join('\n');

    return [
      `### 🧬 ShelfLife Commander — Batch \`${batch.batchCode}\` (${batch.productName})`,
      `${trapBanner}**Risk:** \`${thermalState.riskLevel}\` · **Cumulative USP <1079> MKT:** \`${thermalState.cumulativeMktC}°C\` (SOP Max \`${thermalState.sopMaxMktC}°C\`) · **Budget Left:** \`${thermalState.remainingBudgetPct}%\` · **Spoilage Countdown:** \`${thermalState.spoilageCountdownMins === null ? 'Stable' : `${thermalState.spoilageCountdownMins}m`}\``,
      `<details>\n<summary>1. Confluence SOP &amp; Teamwork Graph Stakeholders</summary>\n\n- **SOP:** ${stakeholders.sopTitle} (${releaseGate.sopCitation})\n- **SOP Owner:** ${stakeholders.sopOwnerName}\n- **Qualified Persons:** ${stakeholders.qualifiedPersons.join(', ')}\n- **Depot Teams:** ${stakeholders.depotTeams.join(', ')}\n\n</details>`,
      `<details open>\n<summary>2. ROI-Ranked Rescue Dispositions &amp; Release Gate</summary>\n\n${rescueLines}\n\n**Release Gate Verdict:** ${releaseGate.allowed ? '✅ AUTHORIZED' : '🛑 BLOCKED'} — ${releaseGate.reason}\n\n</details>`,
    ].join('\n\n');
  }

  const rows = data.batches
    .map(
      (b) =>
        `- **${b.batch.batchCode}** (${b.batch.productName}${b.batch.jiraIssueKey ? ` · ${b.batch.jiraIssueKey}` : ''}): \`${b.thermalState.riskLevel}\` · MKT \`${b.thermalState.cumulativeMktC}°C\` / \`${b.thermalState.sopMaxMktC}°C\` · Budget \`${b.thermalState.remainingBudgetPct}%\`${b.topRescue ? ` · Top Action: ${b.topRescue.title}` : ''}`,
    )
    .join('\n');

  return [
    `### 🧬 ShelfLife Commander — Active Cold-Chain Corridors`,
    `Prompt: _${escapeMarkdown(messageText.slice(0, 180))}_`,
    `<details open>\n<summary>Active Shipments (${data.batches.length})</summary>\n\n${rows || 'No batches seeded yet.'}\n\n</details>`,
  ].join('\n\n');
}

const app = new Hono();

app.get('/health', (c) => {
  return c.json({ ok: true, service: 'shelflife-a2a-commander', protocol: 'A2A-1.0' });
});

const agentCard = {
  name: 'ShelfLife Commander',
  description:
    'Assignable pharmaceutical cold-chain USP <1079> MKT forensics and excursion rescue commander.',
  url: 'https://agent.ckellz.dev/a2a/json-rpc',
  version: '1.0.0',
  capabilities: {
    streaming: true,
    pushNotifications: false,
  },
  defaultInputModes: ['text'],
  defaultOutputModes: ['text'],
  skills: [
    {
      id: 'cold-chain-forensics',
      name: 'USP <1079> Cold-Chain Forensics & Rescue',
      description:
        'Evaluates cumulative multi-leg thermal budget, Confluence SOP thresholds, and ROI-ranked rescue transfers.',
    },
  ],
};

app.get('/.well-known/agent.json', (c) => c.json(agentCard));
app.get('/.well-known/agent-card.json', (c) => c.json(agentCard));

app.post('/a2a/json-rpc', async (c) => {
  let tokenPayload: ForgeTokenPayload;
  try {
    tokenPayload = await verifyForgeInvocationToken(c.req.header('authorization'));
  } catch (err: unknown) {
    console.warn('Forge FIT verification failed:', err instanceof Error ? err.message : err);
    return c.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32001,
          message: 'Unauthorized',
        },
      },
      401,
    );
  }

  const tenantBridgeUrl = resolveTenantBridgeUrl(tokenPayload);
  if (!tenantBridgeUrl) {
    return c.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32003,
          message: 'Tenant bridge mapping not configured.',
        },
      },
      403,
    );
  }

  const rawBody = await c.req.text();
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_JSON_RPC_BYTES) {
    return c.json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body too large' } },
      413,
    );
  }

  let rpc: JsonRpcRequest;
  try {
    rpc = JSON.parse(rawBody || '{}') as JsonRpcRequest;
  } catch {
    return c.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } },
      400,
    );
  }

  const rpcId = rpc.id ?? randomUUID();
  const method = rpc.method ?? 'message/send';
  const taskId = rpc.params?.id ?? `task-${randomUUID()}`;
  const contextId = `ctx-${randomUUID()}`;
  const messageText = extractMessageText(rpc.params);

  if (method === 'message/stream') {
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        data: JSON.stringify({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            kind: 'status-update',
            taskId,
            contextId,
            status: {
              state: 'working',
              message: {
                kind: 'message',
                role: 'agent',
                messageId: randomUUID(),
                parts: [
                  {
                    kind: 'text',
                    text: 'Running deterministic USP <1079> cumulative thermal forensics & Teamwork Graph lookup...',
                  },
                ],
              },
              timestamp: new Date().toISOString(),
            },
            final: false,
          },
        }),
      });

      let forensics: BridgeResponse | null = null;
      try {
        forensics = await fetchDeterministicForensics(messageText, tenantBridgeUrl);
      } catch (err: unknown) {
        console.warn('Forge bridge fetch failed:', err);
      }
      const reportMarkdown = formatForensicsMarkdown(messageText, forensics);

      await stream.writeSSE({
        data: JSON.stringify({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            kind: 'artifact-update',
            taskId,
            contextId,
            artifact: {
              artifactId: `art-${randomUUID()}`,
              name: 'ShelfLife Thermal Forensics Report',
              parts: [{ kind: 'text', text: reportMarkdown }],
            },
            append: false,
            lastChunk: true,
          },
        }),
      });

      await stream.writeSSE({
        data: JSON.stringify({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            kind: 'status-update',
            taskId,
            contextId,
            status: {
              state: 'completed',
              message: {
                kind: 'message',
                role: 'agent',
                messageId: randomUUID(),
                parts: [{ kind: 'text', text: reportMarkdown }],
              },
              timestamp: new Date().toISOString(),
            },
            final: true,
          },
        }),
      });
    });
  }

  let forensics: BridgeResponse | null = null;
  try {
    forensics = await fetchDeterministicForensics(messageText, tenantBridgeUrl);
  } catch (err: unknown) {
    console.warn('Forge bridge fetch failed:', err);
  }
  const reportMarkdown = formatForensicsMarkdown(messageText, forensics);

  return c.json({
    jsonrpc: '2.0',
    id: rpcId,
    result: {
      kind: 'task',
      id: taskId,
      contextId,
      status: {
        state: 'completed',
        message: {
          kind: 'message',
          role: 'agent',
          messageId: randomUUID(),
          parts: [{ kind: 'text', text: reportMarkdown }],
        },
        timestamp: new Date().toISOString(),
      },
      artifacts: [
        {
          artifactId: `art-${randomUUID()}`,
          name: 'ShelfLife Thermal Forensics Report',
          parts: [{ kind: 'text', text: reportMarkdown }],
        },
      ],
    },
  });
});

serve({ fetch: app.fetch, port: PORT, hostname: '0.0.0.0' }, () => {
  console.log(`ShelfLife A2A 1.0 server listening on :${PORT}`);
});
