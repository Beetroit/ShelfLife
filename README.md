# ShelfLife — Pharmaceutical Cold-Chain Thermal Ledger & Release Gate

**ShelfLife** turns Atlassian Jira, Confluence, Rovo, and Teamwork Graph into a deterministic, zero-PHI thermodynamic command center for temperature-sensitive biologics and vaccines.

Built on **USP `<1079>` Arrhenius Mean Kinetic Temperature (MKT)** physics ($\Delta H = 83.14472\text{ kJ/mol}$, $R = 8.314472 \times 10^{-3}\text{ kJ/(mol}\cdot\text{K)}$), ShelfLife detects cumulative multi-leg stability depletion (*the Isolated AI Trap*), blocks unsafe Jira shipment releases across both Company-Managed and Team-Managed workflows, ranks ROI-optimal cold-depot rescues, and seals Qualified Person (QP) dispositions in a SHA-256 hash-chained audit ledger.

---

## Architecture

- **Deterministic Core (`src/core/`):** Pure TypeScript USP `<1079>` Arrhenius MKT (`thermodynamics.ts`), ROI rescue optimizer (`rescue-optimizer.ts`), and SHA-256 hash-chained ledger with canonical chain reconstruction (`ledger.ts`). Zero LLM math.
- **Forge SQL Persistence (`src/db/`):** 6 ANSI/TiDB-safe tables (`batches`, `transit_legs`, `telemetry_events`, `cold_depots`, `dispositions`, `app_settings`) with 12 idempotent schema migrations (`chain_seq` + `prev_hash` unique constraints) and bounded paginated queries.
- **Dual-Layer Jira Release Gate (`src/handlers/workflow-validator.ts`, `src/services/release-gate.ts`):**
  - **Company-Managed:** `jira:workflowValidator` blocks transitions to Done/Released pre-transition.
  - **Team-Managed & Universal:** `avi:jira:updated:issue` trigger detects `Done`-category transitions, rolls back status via Jira REST API, adds `shelflife-release-blocked`, and posts an audit comment citing MKT, remaining budget, SOP section, and SHA-256 ledger status.
- **Confluence Living SOP & Sealed Certificates (`src/services/jira-confluence.ts`, `src/services/sop-sync.ts`):**
  - Cross-product Confluence page property sync (`shelflife-governed-summary`) bridges Forge SQL isolation between Jira and Confluence.
  - Parses live MKT ceilings from `SOP-COLD-104` and powers an interactive blast-radius simulator inside the **Living Stability Protocol** content byline.
  - 1-click **21 CFR Part 11 / EU GDP Batch Release Certificate** publisher creates/updates an official Confluence page and links it to the Jira incident.
- **Teamwork Graph, Rovo & MCP (`src/services/teamwork-graph.ts`, `src/handlers/connector.ts`, `src/handlers/rovo-actions.ts`):**
  - `graph:connector` (`shelflife-connector`) upserts zero-PHI `atlassian:document` batch dossiers and cold-depot capacity records.
  - 6 deterministic `action` modules power `rovo:skill` (`cold-chain-analyst`), `rovo:agent` (`ShelfLife Dispatcher`), and `rovo:mcp` (`https://mcp.atlassian.com/forge/ca60d385-64f2-4265-98cd-c742e2fa0d7c`).
- **Assignable A2A Remote Agent (`remote-agent/` & `src/handlers/a2a-bridge.ts`):**
  - Optional `rovo:agentConnector` (`ShelfLife Commander`) streaming A2A 1.0 JSON-RPC over `https://agent.ckellz.dev/a2a/json-rpc`, verifying Atlassian Forge Invocation Tokens (RS256 JWKS) and using FIT-authenticated `/a2a/register-bridge` for multi-tenant isolation.
- **External Telemetry Console (`site/`):** Cloudflare Pages microsite at `https://shelflife.ckellz.dev` sending authenticated inbound `POST` pings (`X-Shelflife-Secret` / HMAC-SHA256) to each installation's `shelflife-telemetry-webtrigger`.

> **Security & Egress Note:** All core thermodynamic calculations, Forge SQL records, and SHA-256 QP audit ledgers execute and persist inside Atlassian Forge with zero patient PHI. Because ShelfLife includes dynamic response `webtrigger`s (for live Telemetry Wire Inspector responses) and an optional `remotes` A2A endpoint (`agent.ckellz.dev`), the manifest is not eligible for the Marketplace *"Runs on Atlassian"* badge.

---

## Clean-Site Setup (Jira + Confluence)

1. Install the app onto **both Jira and Confluence** on the target Atlassian Cloud site.
2. Open **Apps → ShelfLife Command Tower** in Jira and click **Launch / Reset Demo Crisis World**.
   - Provisions 4 shipments (`VX-904`, `MR-208`, `VC-511`, `BL-772`), 3 backup cold depots, Confluence `SOP-COLD-104`, linked Jira incidents, and a unique per-installation telemetry ingest secret.
3. **Simulate Live Telemetry:** Click **Open `shelflife.ckellz.dev` Simulator ↗** (which prefills `?webhook=...&batch=...`), copy your installation's **Telemetry Secret** from the Command Tower footer, and trigger a `+11.4°C` compressor fault.
4. **Test Release Gate:** Drag the breached `VC-511` Jira issue to **Done** — ShelfLife reverts the transition and logs the compliance breach.
5. **Sign & Seal Disposition:** Open `VX-904`'s **Thermal Heartbeat** panel, review the USP `<1079>` Math Proof drawer, authorize a dry-ice reroute (as a Jira Admin or member of `shelflife-qp` / configured QP roster), and click **Publish Confluence Audit Certificate**.
6. *(Optional)* Connect `ShelfLife` under **Atlassian Administration → Apps → Connected apps** to index batch & depot dossiers into Rovo Search.

---

## Development & Verification

```bash
pnpm install
pnpm test                    # Run Vitest unit test suite
pnpm run typecheck           # Type-check Forge backend & core engine
pnpm run typecheck:ui        # Type-check Custom UI bundles
pnpm run build:ui            # Build static/{command-tower,issue-panel,confluence-byline}
(cd remote-agent && pnpm run typecheck)
forge lint                   # Validate manifest.yml & Forge handlers
```

### Deployment

```bash
pnpm run build:ui
forge deploy -e production
wrangler pages deploy site --project-name shelflife
```
