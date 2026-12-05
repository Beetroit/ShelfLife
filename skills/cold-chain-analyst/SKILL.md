---
name: cold-chain-analyst
description: Deterministic USP <1079> Arrhenius MKT forensics, cumulative multi-leg cold-chain thermal budget analysis, Confluence SOP verification, and ROI-ranked excursion rescue planning.
---

# Cold-Chain Thermal Stability Analyst

## When to Use
Use this skill whenever evaluating a temperature excursion, shipment release readiness, customs delay impact, or rescue disposition for pharmaceutical/biologic cold-chain batches.

## Mandatory Protocol
1. **Run Cumulative Thermal Forensics (`get-batch-thermal-state`):**
   - Never judge safety from a single leg or latest sensor spike alone.
   - Check `singleExcursionLooksSafe` vs `cumulativeBreached`, current Arrhenius MKT (°C), remaining cumulative thermal budget (%), and spoilage countdown (minutes).
2. **Verify SOP & Stakeholders (`get-sop-and-stakeholders`):**
   - Retrieve verbatim Confluence Stability SOP rules and section numbers.
   - Identify the SOP owner, active Qualified Persons (QPs), and regional depot team.
3. **Evaluate Release Eligibility (`check-release-gate`):**
   - Confirm whether the batch passes all hard release criteria (budget > 0%, MKT within SOP ceiling, cryptographic QP sign-off present).
4. **Rank Rescue Options (`rank-rescue-options` / `simulate-delay-impact`):**
   - Compare backup cold depots by ETA vs spoilage countdown, doses saved, and net dollar ROI.
5. **Log Disposition (`record-qp-disposition`):**
   - Only record a `REROUTE`, `QUARANTINE`, or `DESTROY` disposition after explicit human/QP confirmation.
