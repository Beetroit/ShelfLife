# ShelfLife — Codegeist 2026 Execution Roadmap

> **Hackathon:** Codegeist 2026 (*"Build with context. Ship with confidence."*)  
> **Category:** Apps for Specialized Industries ($15,000 1st Place)  
> **Target Bonus Prizes:** Best Teamwork Graph Integration · Best Agents (Rovo / Assignable Agents) · Best App with Atlassian MCP  
> **Deadlines:** Submission **Dec 22, 2026 @ 9:00 PM GMT+1 (12:00 PM PST)** *(target submit Dec 21)* · Judging **Jan 5 – Feb 3, 2027**  
> **One-Line Pitch:** Turn Atlassian into the real-time thermodynamic nervous system of the pharmaceutical & humanitarian cold chain—so teams never destroy safe medicine or ship spoiled doses.

---

## 1. Strategic & Engineering Guardrails

1. **Zero Forge LLM Billing:** Put all quantitative intelligence in a pure deterministic TypeScript engine (`src/core/`). Let native Rovo (`rovo:agent`, `rovo:skill`, `action`) handle conversational synthesis and orchestration at $0 LLM cost.
2. **Zero PHI / Health Data (ToS Compliant):** Strictly store and ingest industrial logistics, reefer container telemetry, cold-depot capacity, and drug-lot stability specs. Zero patient health records—100% compliant with `graph:connector` terms.
3. **Zero-Egress Pure-Forge Core (Phases 0–6):** Keep the entire core app ("Runs on Atlassian") inside Forge. Host `https://shelflife.ckellz.dev` as a free, static Cloudflare Pages microsite that only sends *inbound* HTTP POSTs into Forge's `webtrigger` (no Forge egress, zero uptime risk during judging).
4. **Strict Typing & Permission Safety:**
   - Zero `any` across TypeScript (backend, core engine, and Custom UI).
   - Enforce `api.asUser()` for Jira/Confluence reads in Rovo actions so permissions are never bypassed.
   - Use idempotent Forge SQL (`engine: mysql`, ANSI/TiDB-safe) migrations guarded by KVS + cold-start lock.
5. **DRY Custom UI Architecture:** Maintain a **single shared React + Vite + `@atlaskit/tokens` UI workspace (`ui/`)** with shared components, types, and Forge bridge helpers, compiling multi-target bundles into `static/command-tower/`, `static/issue-panel/`, and `static/confluence-byline/`.
6. **Execution Priority Tiers:**
   - **Tier 1 (Phases 0–5):** Core Winning MVP — ship and verify completely first.
   - **Tier 2 (Phase 6):** External Microsite (`shelflife.ckellz.dev`) & TWG Connector Docs.
   - **Tier 3 (Phase 7 — Optional Stretch):** Assignable A2A Remote Agent (`agent.ckellz.dev`). Only attempt if Tiers 1–2 are 100% green; abort immediately if gated or flaky.
   - **Tier 4 (Phase 8):** Production release, clean-site torture test, 4:15 demo video, and early Devpost submission.

---

## 2. Target Repository Layout

```text
ShelfLife/
├── ROADMAP.md
├── manifest.yml                          # Forge modules, app.rovo metadata, sql, scopes
├── package.json                          # Backend + tooling deps (@forge/api, @forge/sql, @forge/teamwork-graph, @forge/resolver)
├── tsconfig.json
├── src/
│   ├── index.ts                          # Forge entrypoints (resolvers, actions, triggers, validator, webtrigger, connector)
│   ├── core/                             # 100% pure TypeScript (zero Forge imports — fast unit tests)
│   │   ├── thermodynamics.ts             # USP <1079> Arrhenius MKT + Cumulative Thermal Budget + Spoilage ETA
│   │   ├── rescue-optimizer.ts           # Deterministic ranking (Reroute / Dry-Ice / Quarantine / Destroy) by doses & $ ROI
│   │   ├── ledger.ts                     # SHA-256 hash-chain generator & tamper verifier (21 CFR Part 11 / EU GDP style)
│   │   └── types.ts
│   ├── db/
│   │   ├── schema.ts                     # Forge SQL DDL (batches, transit_legs, telemetry_events, cold_depots, dispositions)
│   │   ├── migrations.ts                 # Idempotent migrationRunner + cold-start bootstrap guard
│   │   └── repository.ts                 # Typed ANSI/MySQL-safe SQL queries
│   ├── services/
│   │   ├── demo-seeder.ts                # 1-Click Demo Crisis World (4 batches, 3 depots, Confluence SOP, Jira issues, TWG sync)
│   │   ├── teamwork-graph.ts             # Bidirectional: graph:connector WRITE + Curated Queries READ + REST fallback
│   │   ├── jira-confluence.ts            # Jira issue creation/updates/rollback, Confluence SOP reader + citation extractor
│   │   └── release-gate.ts               # Shared deterministic gate used by workflowValidator, trigger, Rovo, & MCP
│   ├── handlers/
│   │   ├── resolvers.ts                  # Custom UI bridge resolvers
│   │   ├── rovo-actions.ts               # 6 actions backing rovo:agent, rovo:skill, and rovo:mcp
│   │   ├── webtrigger.ts                 # Deduplicated live IoT telemetry ingestion
│   │   ├── workflow-validator.ts         # Hard release gate (jira:workflowValidator) + team-managed rollback trigger
│   │   └── connector.ts                  # graph:connector ingestion + health/sync handlers
│   └── __tests__/                        # 50+ unit tests (thermodynamics, ROI optimizer, release gate, hash chain)
├── ui/                                   # Single DRY React + Vite + @atlaskit/tokens workspace
│   ├── shared/                           # Shared types, bridge client, SVG Thermal Curve, Corridor Map, Fuel Bar
│   └── entrypoints/
│       ├── command-tower/                # -> builds to static/command-tower/
│       ├── issue-panel/                  # -> builds to static/issue-panel/
│       └── confluence-byline/            # -> builds to static/confluence-byline/
├── static/                               # Compiled Custom UI assets referenced by manifest.yml
├── skills/
│   └── cold-chain-analyst/               # Folder name MUST match SKILL.md frontmatter `name` (<= 55 chars)
│       ├── SKILL.md                      # Reusable Rovo Skill playbook (<= 500 lines)
│       └── references/
│           └── usp-1079-profiles.md      # Stability tables (Insulin, mRNA, Biologics, Pediatric Vaccines)
├── prompts/
│   └── dispatcher-agent.md               # External prompt for rovo:agent ("ShelfLife Dispatcher")
├── site/                                 # Cloudflare Pages microsite -> https://shelflife.ckellz.dev
│   ├── index.html                        # Live External IoT Reefer Simulator + TWG Connector Docs + Privacy/Architecture
│   ├── icon-light.svg                    # Required by graph:connector
│   └── icon-dark.svg                     # Required by graph:connector
├── mcp-client-skill/
│   └── SKILL.md                          # Open-source SKILL.md for Claude Desktop / Cursor via rovo:mcp
└── remote-agent/                         # OPTIONAL Phase 7 only -> https://agent.ckellz.dev
    └── server.ts                         # Minimal Hono A2A 1.0 JSON-RPC streaming server
```

---

## 3. Critical 2026 Forge Technical Gotchas

- **`app.rovo` Manifest Requirement (Enforced Jan 5, 2027):** Any Forge app using `rovo:skill` or `rovo:mcp` must define `app.rovo` (`tag` ≤ 8 chars e.g. `shlf`, `description` ≤ 100 chars, `keywords`) and keep skill names ≤ 55 chars matching the folder name.
- **`graph:connector` Requirements:** Must declare `icons.light` & `icons.dark` HTTPS URLs and the `capabilities` block (`replicatesPermissions`, `syncFidelity`, `supportsIncrementalSync`) to avoid Admin UI warnings.
- **Teamwork Graph API Quirks:**
  - Raw `cypherQuery` is disabled for new apps—use Curated Queries (`requestTeamworkGraph` / GraphQL `[company]_[operation]`).
  - Add 2x backoff retries for 2–6 minute post-deploy TWG warm-up errors.
  - Wrap `confluencePageOwners` and TWG queries in defensive null-checks with automatic fallback to Jira/Confluence REST APIs.
  - Apps with TWG modules must be installed on Jira (Confluence-only installs fail).
- **Dual-Layer Release Gate (`jira:workflowValidator` + Trigger):**
  - `jira:workflowValidator` enforces pre-transition blocking on **company-managed** Jira projects.
  - Fresh dev/demo sites default to **team-managed** projects where workflow validators may not run. The `avi:jira:updated:issue` trigger fires *post-transition*: if an unapproved transition to Done/Released occurs on a breached/unsigned batch, the trigger must **attempt an automatic status rollback via Jira REST API**, add the `shelflife-release-blocked` label, and post a compliance-breach comment—paired with the live Issue Panel Release Gate UI.

---

## 4. Phased Execution Plan

### Tier 1 — Core Winning MVP

#### Phase 0: Environment, Cloudflare Icons & Skeleton Deploy (~25 min)
**Goal:** Lock a valid 2026 `manifest.yml` and deploy an empty skeleton to Atlassian Cloud before building features.
- [ ] Clean up initial Python placeholder (`rm pyproject.toml` if not yet removed) and initialize Node/TypeScript Forge project (`package.json`, `tsconfig.json`).
- [ ] Install/update `@forge/cli@latest` (verify Node 22/24), run `forge login`, and provision/verify an Atlassian Cloud Developer site with Jira + Confluence + Rovo enabled.
- [ ] Install core deps (`@forge/api`, `@forge/resolver`, `@forge/sql`, `@forge/teamwork-graph`) and test/build tooling (`typescript`, `vitest` or `jest`, `tsx`, `vite`, `@atlaskit/tokens`).
- [ ] Create `site/icon-light.svg`, `site/icon-dark.svg`, and placeholder `site/index.html`; deploy to Cloudflare Pages mapped to `https://shelflife.ckellz.dev`.
- [ ] Author `manifest.yml` v1 (`nodejs24.x`, `arm64`, `app.rovo`, `sql` MySQL, `jira:globalPage`, `jira:issuePanel`, `jira:workflowValidator`, `confluence:contentBylineItem`, `trigger`, `webtrigger` v2 dynamic, `graph:connector`, `rovo:agent`, `rovo:skill`, `action` x6, `rovo:mcp`, and exact scopes).
- [ ] **Checkpoint:** `forge lint` passes with 0 errors → `forge deploy` succeeds → `forge install` succeeds on both Jira and Confluence on the dev site.

#### Phase 1: Deterministic Physics Engine & SHA-256 Audit Ledger (~45 min)
**Goal:** Build the zero-hallucination core in `src/core/` with 100% deterministic math and full unit test coverage.
- [ ] Implement `src/core/thermodynamics.ts`:
  - Authentic USP `<1079>` Arrhenius MKT ($\Delta H = 83.14472\text{ kJ/mol}$, $R = 8.314472 \times 10^{-3}\text{ kJ/(mol}\cdot\text{K)}$, $\Delta H / R = 10000\text{ K}$).
  - Drug-class stability profiles (`insulin_2_8c`, `mrna_ultra_cold`, `mab_biologic_2_8c`, `pediatric_vaccine_2_8c`).
  - `calculateBatchThermalState(profile, legs, events)`: per-leg burn %, remaining cumulative thermal budget %, spoilage countdown (mins), and explicit `singleExcursionLooksSafe` vs `cumulativeBreached` flags.
- [ ] Implement `src/core/rescue-optimizer.ts`: ranks 3 deterministic dispositions (*Emergency Dry-Ice Transfer / Reroute*, *Quarantine & Lab Retest*, *Controlled Destruction & Replacement*) with ETA vs spoilage margin, doses saved, and net `$` ROI.
- [ ] Implement `src/core/ledger.ts`: SHA-256 hash chaining over disposition records + `verifyLedgerChain(records)` tamper detector.
- [ ] Write 50+ unit tests in `src/__tests__/` covering MKT math, multi-leg cumulative failure, zero-budget boundary, ROI ranking, and hash tampering.
- [ ] **Checkpoint:** Test suite runs in `<2s` with 50+ green tests and strict `tsc --noEmit` passing.

#### Phase 2: Forge SQL Persistence & 1-Click Demo Crisis Seeder (~45 min)
**Goal:** Relational cold-chain ledger in Forge SQL + instant demo provisioning on any blank Atlassian site.
- [ ] Implement `src/db/schema.ts` (ANSI/MySQL-safe tables: `batches`, `transit_legs`, `telemetry_events`, `cold_depots`, `dispositions`) and `src/db/migrations.ts` (idempotent `migrationRunner` guarded by KVS + cold-start lock).
- [ ] Implement `src/db/repository.ts` with strictly typed queries.
- [ ] Implement `src/services/demo-seeder.ts` (idempotent + auto-detects Jira project key & Confluence space with graceful fallback):
  - Creates Confluence SOP page: `SOP-COLD-104: Insulin Glargine 2–8°C Stability & Excursion Release Protocol` (Sections 4.1–4.3).
  - Seeds 4 shipments: `VX-904` (Hero Crisis: 40,000 doses / $1.84M, Leg 1 burned 74%), `MR-208` (Borderline Quarantine: 12,000 doses / $3.2M, 31% left), `VC-511` (Already Breached: 8,500 doses / $420K, 0% left, MKT 10.6°C), `BL-772` (Healthy Control: 25,000 doses / $2.1M, 94% left).
  - Seeds 3 backup depots (`Lagos PharmaVault B` 45m, `Ikeja CryoHub` 80m, `Tema Port ColdStore` 140m).
  - Creates linked Jira issues for `VX-904` and `VC-511` and pushes all 4 batches + 3 depots into Teamwork Graph.
- [ ] **Checkpoint:** Clicking seed/reset idempotently populates Forge SQL, Jira issues, Confluence SOP, and TWG records without errors.

#### Phase 3: Bidirectional Teamwork Graph + Live Webhook + Dual-Layer Release Gate (~60 min)
**Goal:** Deepest TWG integration + real-time telemetry ingestion + enforceable Jira release gating.
- [ ] Implement `src/handlers/connector.ts` & `src/services/teamwork-graph.ts`:
  - **WRITE (`graph:connector`):** Upsert batch dossiers (`shelflife-batch-VX-904`) and depots (`shelflife-depot-lagos-b`) as `atlassian:document` objects (`ATLASSIAN_WORKSPACE` permissions, zero PHI) on seed, telemetry update, and disposition.
  - **READ (TWG API + REST fallback):** Curated queries (`shelflife_getPageOwners`, `shelflife_getUserTeams`, `shelflife_getLinkedWorkItems`) with 2x retry + defensive null-checks + Jira/Confluence REST fallback.
- [ ] Implement `src/handlers/webtrigger.ts`: accepts `{ batchCode, sensorId, tempC, ambientC, durationMins, location }`, deduplicates repeat pings, persists telemetry, recalculates MKT/budget, re-upserts TWG object, and posts structured Thermal Alert comments to Jira.
- [ ] Implement `src/services/release-gate.ts` & `src/handlers/workflow-validator.ts`:
  - `jira:workflowValidator`: blocks transition to Done/Released when `remainingBudgetPct <= 0 || mktC > sopMaxMktC || !hasSignedQpDisposition`.
  - `avi:jira:updated:issue` trigger: on team-managed projects where a blocked batch transitions to Done/Released, attempts status rollback via Jira REST API, adds `shelflife-release-blocked` label, and posts crimson breach comment.
- [ ] **Checkpoint:** Firing `+11.4°C` webhook updates Forge SQL, Jira issue, and TWG; attempting to release `VC-511` is deterministically blocked/rolled back.

#### Phase 4: Rovo Agent, Reusable Skill (`rovo:skill`) & Atlassian MCP (`rovo:mcp`) (~50 min)
**Goal:** Qualify for Best Agents + Best Atlassian MCP backed by the exact same deterministic engine.
- [ ] Implement 6 `action` tools in `src/handlers/rovo-actions.ts` (using `api.asUser()`):
  1. `get-batch-thermal-state`
  2. `simulate-delay-impact`
  3. `get-sop-and-stakeholders`
  4. `rank-rescue-options`
  5. `check-release-gate`
  6. `record-qp-disposition` (CREATE action prompting human confirmation)
- [ ] Author `skills/cold-chain-analyst/SKILL.md` (≤ 500 lines, name `cold-chain-analyst`) + `references/usp-1079-profiles.md`, wired with all 6 action tools.
- [ ] Author `prompts/dispatcher-agent.md` and wire `rovo:agent` (`ShelfLife Dispatcher`) with conversation starters.
- [ ] Wire `rovo:mcp` exposing all 6 tools + write `mcp-client-skill/SKILL.md` for Claude Desktop / Cursor.
- [ ] **Checkpoint:** Rovo Chat on `VX-904` issue invokes skill + actions accurately; external MCP client connects via `https://mcp.atlassian.com/forge/<appId>` and executes tools live.

#### Phase 5: Shared-Build Custom UI (`ui/` → `static/`) (~90 min)
**Goal:** Atlassian-native light/dark Custom UI (`@atlaskit/tokens`) with crisp hand-crafted SVGs and zero duplicated UI code.
- [ ] Configure `ui/` Vite multi-entrypoint build outputting `static/command-tower/`, `static/issue-panel/`, and `static/confluence-byline/`.
- [ ] **Jira Issue Panel (*"Thermal Heartbeat"*):**
  - Live spoilage countdown + risk pill + doses/`$` at risk.
  - Interactive SVG Thermal Curve (2°C–8°C safe band, SOP Max MKT dashed line, multi-leg hover details).
  - Segmented Cumulative Thermal Fuel Bar highlighting the *"Isolated AI Trap"* (Leg 1 + Leg 2 + Leg 3).
  - TWG + Confluence Connected Context Card (verbatim SOP citation, SOP owner, QP, matched depot).
  - Action Bar: *Test Release Gate*, *Authorize Dry-Ice Reroute*, *Quarantine*, *Verify SHA-256 Audit Chain*.
- [ ] **Jira Global Page (*"ShelfLife Command Tower"*):**
  - KPI strip (Active Batches, Doses Protected, `$` Protected, Active Excursions, Audit Integrity `VERIFIED`).
  - Interactive Cold-Chain Corridor SVG schematic map with clickable pulsing beacons.
  - Judge Control Panel: *Launch / Reset Demo Crisis World*, *Inject Tarmac Heat Spike (+11.4°C on VX-904)*, copyable `webtrigger` URL.
- [ ] **Confluence Content Byline (*"Living Stability Protocol"*):**
  - Badge showing active shipments & total `$` governed by the SOP page; popover warns QA authors before editing thresholds while cargo is in transit.
- [ ] **Checkpoint:** All 3 bundles compile cleanly (`pnpm run build:ui`), render in both light/dark Atlassian themes with zero console errors, and deploy cleanly.

---

### Tier 2 — External Microsite & Docs

#### Phase 6: Deploy `https://shelflife.ckellz.dev` (~30 min)
**Goal:** Enterprise-grade external telemetry simulator + mandatory TWG Connector documentation with zero Forge egress.
- [ ] Build responsive `site/index.html`:
  - **Tab 1 — Live Reefer IoT Sensor Portal:** Interactive thermometer for Reefer `R-42` (`VX-904`); paste Forge `webtrigger` URL, click *Simulate Compressor Failure (+11.4°C)*, fire real CORS-friendly HTTP POST, display live JSON response.
  - **Tab 2 — Teamwork Graph Connector Docs:** Data Scope (`atlassian:document`, zero PHI), Permissions (`ATLASSIAN_WORKSPACE`), Sync Behavior (event-driven + incremental), Deletion policy.
  - **Tab 3 — Architecture & Privacy:** Zero-egress Runs-on-Atlassian overview, USP `<1079>` math summary, MCP client setup.
- [ ] Deploy `site/` to Cloudflare Pages at `https://shelflife.ckellz.dev`.
- [ ] **Checkpoint:** Triggering `+11.4°C` from `https://shelflife.ckellz.dev` updates the Jira issue & Issue Panel in real time.

---

### Tier 3 — Optional Stretch (Hard Kill-Switch)

#### Phase 7: Assignable A2A Agent on `https://agent.ckellz.dev` (~45–60 min)
**Prerequisite:** Only start after Phases 0–6 are 100% deployed and verified.
- [ ] **2-Minute Gate Check:** Test minimal `rovo:agentConnector` manifest block via `forge lint` + `forge deploy`. **Kill-switch:** if EAP-gated or blocked, abort Phase 7 immediately (`rovo:agent` + `rovo:skill` already qualify for Best Agents).
- [ ] Deploy containerized Node/Hono A2A 1.0 JSON-RPC streaming server (`remote-agent/server.ts`) on VPS behind Cloudflare (`https://agent.ckellz.dev/a2a/json-rpc`), verifying Atlassian JWT and querying the shared-secret Forge `webtrigger` for deterministic forensics.
- [ ] Configure health monitoring so `agent.ckellz.dev` remains continuously online through Feb 15, 2027.

---

### Tier 4 — Production Release & Submission

#### Phase 8: Clean-Site Torture Test & Demo Polish (~60 min)
**Goal:** Guarantee zero judge failures on a blank Atlassian Cloud site and ship a crisp `<4:30` demo video.
- [ ] Run `forge deploy -e production` and enable public **Sharing** in Atlassian Developer Console → Distribution.
- [ ] **Clean-Site Torture Test** on a brand-new blank Atlassian Cloud site via the exact Production Sharing Link:
  1. Click *Launch Demo Crisis World* → Jira issues, Confluence SOP, and TWG objects populate.
  2. Fire live `+11.4°C` excursion from `https://shelflife.ckellz.dev` → Issue Panel curve spikes & countdown updates.
  3. Attempt unsafe release on `VC-511` → Hard Release Gate blocks/rolls back transition.
  4. Query Rovo `@ShelfLife Dispatcher` on `VX-904` → Skill + actions return ranked rescue plan.
  5. Authorize Reroute → SHA-256 Audit Chain updates & passes verification.
  6. Query via Claude Desktop / Cursor over `rovo:mcp` → live deterministic response.
- [ ] Record & edit **4:15 YouTube Demo Video** (strictly `<5:00`, 1080p, crisp audio, zoomed UI).
- [ ] Submit on Devpost (**Dec 21** — 24h early) under *Apps for Specialized Industries* + Bonus Prizes.
