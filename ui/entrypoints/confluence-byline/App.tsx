import React, { useEffect, useState } from 'react';
import { enableAtlassianTheme, invokeBridge } from '../../shared/bridge';
import { RiskPill } from '../../shared/components/ThermalCharts';
import type { ConfluenceBylinePayload } from '../../shared/types';

export function ConfluenceBylineApp() {
  const [data, setData] = useState<ConfluenceBylinePayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    void enableAtlassianTheme();
    invokeBridge<ConfluenceBylinePayload>('getConfluenceBylineState')
      .then(setData)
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

  return (
    <main className="sl-stack">
      <header className="sl-card sl-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <strong>🧬 Living Stability Protocol</strong>
          <div style={{ fontSize: 12, color: 'var(--sl-text-subtle)' }}>
            {data.totalBatches} Active Shipments Governed ·{' '}
            {data.totalDoses.toLocaleString('en-US')} doses ($
            {(data.totalValueUsd / 1_000_000).toFixed(2)}M)
          </div>
        </div>
        <span className="sl-pill sl-pill-warning">LIVE CARGO DEPENDENCY</span>
      </header>

      {data.totalBatches > 0 && (
        <div className="sl-banner sl-banner-warn">
          <strong>QA Edit Advisory:</strong> Modifying MKT ceilings or excursion tolerances on this
          SOP page directly governs release gates for {data.totalBatches} in-transit cold-chain
          shipments.
        </div>
      )}

      <section className="sl-stack" style={{ gap: 8 }}>
        {data.batches.map(({ batch, thermalState }) => (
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
                {thermalState.sopMaxMktC}°C)
              </div>
            </div>
            <div className="sl-row">
              <span className="sl-mono">{thermalState.remainingBudgetPct.toFixed(1)}% left</span>
              <RiskPill risk={thermalState.riskLevel} />
            </div>
          </article>
        ))}
      </section>
    </main>
  );
}
