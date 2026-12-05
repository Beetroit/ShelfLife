---
name: shelflife-mcp-cold-chain
description: Connect Claude Desktop, Cursor, or Rovo Studio to ShelfLife over Atlassian MCP for deterministic USP <1079> MKT forensics, customs delay stress-testing, and release gate checks.
---

# ShelfLife External MCP Playbook

## Endpoint
Connect your MCP client (OAuth 2.1) to your deployed Atlassian Forge MCP URL:
`https://mcp.atlassian.com/forge/ca60d385-64f2-4265-98cd-c742e2fa0d7c`

## Available Deterministic Tools
1. `get-batch-thermal-state` — Inspect cumulative USP <1079> MKT, per-leg thermal burn, spoilage countdown, and `singleExcursionLooksSafe` trap status for any batch (`VX-904`, `MR-208`, `VC-511`, `BL-772`).
2. `simulate-delay-impact` — Pass `batchCode: "ALL"` and `delayHours: 4` to rank which corridor shipments breach stability first under customs/port holds.
3. `get-sop-and-stakeholders` — Fetch verbatim Confluence Stability SOP citations and Teamwork Graph stakeholders (SOP owner, Qualified Persons, depot teams).
4. `rank-rescue-options` — Compute ROI-ranked dry-ice transfer depots, quarantine, or replacement options.
5. `check-release-gate` — Run the exact release gate check enforced inside Jira workflows.
6. `record-qp-disposition` — Log a SHA-256 hash-chained `REROUTE`, `QUARANTINE`, or `DESTROY` sign-off (only after explicit user confirmation).
