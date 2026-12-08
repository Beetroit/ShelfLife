import React, { useEffect, useState } from 'react';
import { enableAtlassianTheme, invokeBridge } from '../../shared/bridge';
import { RiskPill } from '../../shared/components/ThermalCharts';
import type { ConfluenceBylinePayload } from '../../shared/types';

export function ConfluenceBylineApp() {
  const [data, setData] = useState<ConfluenceBylinePayload | null>(null);
  const [simCeilingC, setSimCeilingC] = useState<number>(8.0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    void enableAtlassianTheme();
    invokeBridge<ConfluenceBylinePayload>('getConfluenceBylineState')
      .then((res) => {
        setData(res);
        setSimCeilingC(res.sopMaxMktCeilingC ?? 8.0);
      })
      .catch((err: unknown) => {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load governed batches.');
      });
  }, []);

  if (errorMsg) {
    return <div className="sl-banner sl-banner-danger">{errorMsg}</div>;
  }

  if (!data) {
    return <div className="sl-card">Checking live cold-chain cargo governed by this SOP...</div>;
  }

  if (data.totalBatches === 0) {
    return (
      <main className="sl-stack">
        <header className="sl-card sl-row" style={{ justifyContent: 'space-between' }}>
          <div>
            <strong>🧬 Living Stability Protocol</strong>
            <div style={{ fontSize: 12, color: 'var(--sl-text-subtle)' }}>
              No cold-chain shipments are linked to this Confluence page yet.
            </div>
          </div>
          <span className="sl-pill sl-pill-healthy">UNLINKED PAGE</span>
        </header>
        <div className="sl-banner">
          Run <strong>Launch / Reset Demo Crisis World</strong> inside Jira ShelfLife Command Tower
          and open <strong>SOP-COLD-104</strong> to inspect live governed cargo &amp; threshold blast
          radius.
        </div>
      </main>
    );
  }

  const newlyBreachedBatches = data.batches.filter(({ thermalState }) => {
    if (thermalState.safeMaxC <= 0) return false;
    return !thermalState.cumulativeBreached && thermalState.cumulativeMktC > simCeilingC;
  });

  return (
    <main className="sl-stack">
      <header className="sl-card sl-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <strong>🧬 Living Stability Protocol</strong>
          <div style={{ fontSize: 12, color: 'var(--sl-text-subtle)' }}>
            {data.totalBatches} Active Shipments Governed ·{' '}
            {data.totalDoses.toLocaleString('en-US')} doses ($
            {(data.totalValueUsd / 1_000_000).toFixed(2)}M)
            {data.liveSopVersion ? ` · SOP v${data.liveSopVersion}` : ''}
          </div>
        </div>
        <span className="sl-pill sl-pill-warning">LIVE CARGO DEPENDENCY</span>
      </header>

      <section className="sl-card sl-stack" style={{ gap: 6 }}>
        <div className="sl-row" style={{ justifyContent: 'space-between' }}>
          <label htmlFor="sopCeilingSim">
            <strong>SOP Edit Blast-Radius Simulator (2–8°C Max MKT):</strong>
          </label>
          <span className="sl-mono">
            Live SOP: {(data.sopMaxMktCeilingC ?? 8.0).toFixed(1)}°C · What-if:{' '}
            <strong>{simCeilingC.toFixed(1)}°C</strong>
          </span>
        </div>
        <input
          id="sopCeilingSim"
          type="range"
          min={4.0}
          max={10.0}
          step={0.5}
          value={simCeilingC}
          onChange={(e) => setSimCeilingC(Number(e.target.value))}
        />
        {newlyBreachedBatches.length > 0 ? (
          <div className="sl-banner sl-banner-danger">
            <strong>⚠️ Threshold Blast Radius Alert:</strong> Tightening SOP ceiling to{' '}
            {simCeilingC.toFixed(1)}°C immediately flips{' '}
            <strong>{newlyBreachedBatches.map((b) => b.batch.batchCode).join(', ')}</strong> into
            release-blocked <code>BREACHED</code> state!
          </div>
        ) : (
          <div className="sl-banner sl-banner-warn">
            <strong>QA Edit Advisory:</strong> Modifying MKT ceilings on this SOP page directly
            governs release gates for {data.totalBatches} in-transit cold-chain shipments.
          </div>
        )}
      </section>

      <section className="sl-stack" style={{ gap: 8 }}>
        {data.batches.map(({ batch, thermalState }) => {
          const is2to8 = thermalState.safeMaxC > 0;
          const effectiveLimit = is2to8 ? simCeilingC : thermalState.sopMaxMktC;
          const effectiveBreached =
            thermalState.freezeDamaged ||
            thermalState.remainingBudgetPct <= 0 ||
            thermalState.cumulativeMktC > effectiveLimit;
          const effectiveRisk = effectiveBreached ? 'BREACHED' : thermalState.riskLevel;

          return (
            <article
              key={batch.batchCode}
              className="sl-card sl-row"
              style={{ justifyContent: 'space-between' }}
            >
              <div>
                <strong>
                  {batch.batchCode} — {batch.productName}
                </strong>
                <div style={{ fontSize: 11, color: 'var(--sl-text-subtle)' }}>
                  {batch.originHub} → {batch.destHub} · MKT {thermalState.cumulativeMktC}°C (limit{' '}
                  {effectiveLimit.toFixed(1)}°C)
                </div>
              </div>
              <div className="sl-row">
                <span className="sl-mono">{thermalState.remainingBudgetPct.toFixed(1)}% left</span>
                <RiskPill risk={effectiveRisk} />
              </div>
            </article>
          );
        })}
      </section>
    </main>
  );
}
