# ShelfLife — Pharmaceutical Cold-Chain Thermal Ledger & Release Gate

**ShelfLife** turns Atlassian Jira, Confluence, Rovo, and Teamwork Graph into a deterministic, zero-PHI thermodynamic command center for temperature-sensitive biologics and vaccines.

Built on **USP `<1079>` Arrhenius Mean Kinetic Temperature (MKT)** physics ($\Delta H = 83.14472\text{ kJ/mol}$, $R = 8.314472 \times 10^{-3}\text{ kJ/(mol}\cdot\text{K)}$), ShelfLife catches cumulative multi-leg stability depletion (*the Isolated AI Trap*), blocks unsafe Jira releases across Company-Managed and Team-Managed workflows, ranks ROI-optimal cold-depot rescues, and seals Qualified Person (QP) dispositions in a SHA-256 hash-chained audit ledger.

---

## Architecture

- **Deterministic Core (`src/core/`):** Pure TypeScript USP `<1079>` Arrhenius MKT (`thermodynamics.ts`), ROI rescue optimizer (`rescue-optimizer.ts`), and SHA-256 hash-chained ledger (`ledger.ts`). Zero LLM math.
- **Forge SQL Persistence (`src/db/`):** 6 ANSI/TiDB-safe tables (`batches`, `transit_legs`, `telemetry_events`, `cold_depots`, `dispositions`, `app_settings`) with 12 idempotent migrations (`chain_seq` + `prev_hash` unique constraints) and bounded pagination.
- **Dual-Layer Release Gate (`src/handlers/workflow-validator.ts`, `src/services/release-gate.ts`):**
  - *Company-Managed:* `jira:workflowValidator` blocks Done/Released transitions pre-transition.
  - *Team-Managed & Universal:* `avi:jira:updated:issue` detects `Done`-category transitions, rolls back status via Jira REST API, adds `shelflife-release-blocked`, and posts an audit comment citing MKT, remaining budget, SOP section, and SHA-256 receipt.
- **Confluence Living SOP & Sealed Certificates (`src/services/jira-confluence.ts`, `src/services/sop-sync.ts`):**
  - Cross-product Confluence page property sync (`shelflife-governed-summary`) bridges Forge SQL isolation between Jira and Confluence.
  - Parses live MKT ceilings from `SOP-COLD-104` and powers an interactive threshold blast-radius simulator inside the **Living Stability Protocol** content byline.
  - 1-click **21 CFR Part 11 / EU GDP Batch Release Certificate** publisher creates/updates an official Confluence page and links it back to the Jira issue.
- **Teamwork Graph, Rovo & MCP (`src/services/teamwork-graph.ts`, `src/handlers/connector.ts`, `src/handlers/rovo-actions.ts`):**
  - `graph:connector` (`shelflife-connector`) upserts zero-PHI `atlassian:document` batch dossiers and cold-depot records.
  - 6 deterministic `action` modules power `rovo:skill` (`cold-chain-analyst`), `rovo:agent` (`ShelfLife Dispatcher`), and `rovo:mcp` (`https://mcp.atlassian.com/forge/ca60d385-64f2-4265-98cd-c742e2fa0d7c`).
- **Assignable A2A Remote Agent (`remote-agent/` & `src/handlers/a2a-bridge.ts`):**
  - `rovo:agentConnector` (`ShelfLife Commander`) streams A2A 1.0 JSON-RPC from `https://agent.ckellz.dev/a2a/json-rpc`, verifying Atlassian Forge Invocation Tokens (RS256 JWKS) and registering tenant bridges via FIT-authenticated `POST /a2a/register-bridge`.
- **External Telemetry Console (`site/`):** Cloudflare Pages portal at `https://shelflife.ckellz.dev` sending authenticated inbound `POST` pings (`X-Shelflife-Secret` / HMAC-SHA256) to each installation's `shelflife-telemetry-webtrigger`.

> **Security & Egress Note:** All USP `<1079>` math, Forge SQL storage, and SHA-256 QP ledgers execute and persist inside Atlassian Forge with zero patient PHI. Because ShelfLife uses dynamic response `webtrigger`s and an optional `remotes` A2A endpoint (`agent.ckellz.dev`), the manifest is not eligible for the Marketplace *"Runs on Atlassian"* badge.

---

## 1. Judge & Clean-Site Walkthrough

1. **Install on Both Products:** Install ShelfLife onto **both Jira and Confluence** on your Atlassian Cloud site.
2. **Seed Demo Crisis World:** Open **Apps → ShelfLife Command Tower** in Jira and click **Launch / Reset Demo Crisis World**.
   - Creates 4 shipments (`VX-904`, `MR-208`, `VC-511`, `BL-772`), 3 backup cold depots, Confluence `SOP-COLD-104`, linked Jira incidents, and a unique per-installation telemetry secret.
3. **Send Live External Telemetry:**
   - Copy the **Telemetry Secret** from the Command Tower footer and click **Open `shelflife.ckellz.dev` Simulator ↗** (prefills `?webhook=...&batch=...`).
   - Paste the secret and click **Simulate Compressor Failure (+11.4°C)** to see `VX-904` drop into `CRITICAL` and post a Jira alert.
4. **Verify Release Gate Blocking:** Drag breached `VC-511` to **Done** on the Jira board — ShelfLife reverts the transition, applies `shelflife-release-blocked`, and posts the compliance breach comment.
5. **Sign QP Disposition & Seal Certificate:**
   - Open `VX-904`'s **Thermal Heartbeat** panel, expand **Show USP `<1079>` Math Proof**, and click **Authorize Lagos PharmaVault B** (available to Jira Admins or users in `shelflife-qp` / Command Tower's QP roster).
   - Click **Publish Confluence Audit Certificate** to generate the linked 21 CFR Part 11 / EU GDP Confluence page.
6. **Test Confluence Live SOP Blast Radius:** Click **Open Confluence SOP ↗** in Command Tower (`SOP-COLD-104`), open the **Living Stability Protocol** byline, and slide the MKT threshold below `7.5°C` to see in-transit shipments flip to `BREACHED`.
7. **Test Rovo & MCP:** Mention `@ShelfLife Dispatcher` or `@ShelfLife Commander` on `VX-904`, or connect Claude Desktop / Cursor to `https://mcp.atlassian.com/forge/ca60d385-64f2-4265-98cd-c742e2fa0d7c` (see [mcp-client-skill/SKILL.md](mcp-client-skill/SKILL.md)).
8. *(Optional)* Connect **ShelfLife** under **Atlassian Administration → Apps → Connected apps** to index batch and depot dossiers into Rovo Search.

---

## 2. Self-Hosting & Deployment

**Prerequisites:** Node.js `22+`, `pnpm`, Docker Engine (with Compose plugin) on your VPS, Cloudflare `wrangler` (for `site/`), and `@forge/cli` (`forge login`).

### Step A — Verify & Build Locally

```bash
pnpm install
pnpm test                              # Vitest suite (core, DB, gate, Rovo actions)
pnpm run typecheck                     # Type-check Forge backend & core
pnpm run typecheck:ui                  # Type-check Custom UI bundles
pnpm run build:ui                      # Build static/{command-tower,issue-panel,confluence-byline}
(cd remote-agent && pnpm run typecheck)
forge lint                             # Validate manifest.yml & handlers
```

### Step B — Deploy Forge App (Jira + Confluence)

If cloning to your own Atlassian Developer Space, run `forge register` first to bind a new `app.id` in `manifest.yml` (and update `FORGE_APP_ID` in `remote-agent/docker-compose.yml`).

```bash
# Development deploy + upgrade site installs
forge deploy -e development --non-interactive
forge install --upgrade --confirm-scopes --non-interactive -e development -s <your-site>.atlassian.net -p jira
forge install --upgrade --confirm-scopes --non-interactive -e development -s <your-site>.atlassian.net -p confluence

# Production deploy (generate Sharing Link in Atlassian Developer Console → Distribution)
forge deploy -e production --non-interactive
```

*(Optional)* Per-installation telemetry and A2A bridge secrets are auto-generated in Forge SQL on install/seed; set `SHELFLIFE_TELEMETRY_SECRET` or `SHELFLIFE_A2A_SECRET` via `forge variables set --encrypt` only if you want a global fallback secret.

### Step C — Deploy External Telemetry Portal (`site/`)

```bash
wrangler pages deploy site --project-name shelflife
```

### Step D — Deploy A2A Remote Agent (`remote-agent/`) on VPS

1. Clone the repository on your VPS and enter `remote-agent/`:

   ```bash
   git clone https://github.com/Beetroit/ShelfLife.git && cd ShelfLife/remote-agent
   ```

2. Build and start the hardened container (`read_only` rootfs, `/data` persistent bridge volume on `127.0.0.1:8787`):

   ```bash
   docker compose up -d --build
   ```

3. *(First-time Nginx + TLS setup)* Copy `remote-agent/nginx/shelflife-agent.conf` to `/etc/nginx/sites-available/shelflife-agent.conf` (updating `server_name` to your domain), enable it, and issue TLS via Certbot:

   ```bash
   sudo ln -s /etc/nginx/sites-available/shelflife-agent.conf /etc/nginx/sites-enabled/shelflife-agent.conf
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d agent.ckellz.dev
   ```

4. Verify live health:

   ```bash
   curl -fsSL https://agent.ckellz.dev/health
   ```
