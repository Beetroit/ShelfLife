import React, { useCallback, useEffect, useState } from 'react';
import {
  enableAtlassianTheme,
  invokeBridge,
  openExternalUrl,
  openJiraIssue,
} from '../../shared/bridge';
import {
  CorridorMapSvg,
  CumulativeFuelBar,
  RiskPill,
  SpoilageCountdown,
  ThermalCurveSvg,
} from '../../shared/components/ThermalCharts';
import type { DashboardPayload } from '../../shared/types';

export function CommandTowerApp() {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [selectedCode, setSelectedCode] = useState<string>('VX-904');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await invokeBridge<DashboardPayload>('getDashboardState');
      setData(res);
      setErrorMsg(null);
      if (res.batches.length > 0) {
        setSelectedCode((prev) =>
          res.batches.some((b) => b.batch.batchCode === prev)
            ? prev
            : res.batches[0].batch.batchCode,
        );
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Command Tower.');
    }
  }, []);

  useEffect(() => {
    void enableAtlassianTheme();
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const handleLaunchDemo = async () => {
    setBusyAction('seed');
    setErrorMsg(null);
    try {
      const res = await invokeBridge<DashboardPayload>('launchDemoCrisisWorld');
      setData(res);
      setSelectedCode('VX-904');
      setStatusNote('Demo Crisis World provisioned (4 batches, 3 cold depots, Confluence SOP & Jira incidents).');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Demo seeding failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInjectSpike = async () => {
    setBusyAction('spike');
    setErrorMsg(null);
    try {
      const res = await invokeBridge<DashboardPayload>('injectCrisisSpike', {
        batchCode: 'VX-904',
        tempC: 11.4,
        durationMins: 35,
        location: 'Lagos Airport Tarmac (Compressor Fault)',
      });
      setData(res);
      setSelectedCode('VX-904');
      setStatusNote('Injected +11.4°C tarmac compressor excursion on VX-904 & updated Jira / TWG.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Excursion injection failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyChain = async () => {
    setBusyAction('verify');
    try {
      const res = await invokeBridge<{
        verification: DashboardPayload['ledgerVerification'];
        dispositions?: DashboardPayload['dispositions'];
      }>('verifyAuditChain');
      setStatusNote(
        res.verification.valid
          ? `SHA-256 Audit Ledger VERIFIED (${res.verification.checkedCount} disposition records intact).`
          : `Audit Chain Broken: ${res.verification.reason ?? 'Hash mismatch'}`,
      );
      setData((prev) =>
        prev
          ? {
              ...prev,
              ledgerVerification: res.verification,
              dispositions: res.dispositions ?? prev.dispositions,
              kpis: {
                ...prev.kpis,
                ledgerValid: res.verification.valid,
                ledgerCount: res.verification.checkedCount,
              },
            }
          : prev,
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Audit verification failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyWebhook = async () => {
    if (!data?.webtriggerUrl) return;
    try {
      await navigator.clipboard.writeText(data.webtriggerUrl);
      setStatusNote('Live Telemetry Webtrigger URL copied to clipboard.');
    } catch {
      setStatusNote('Copy manually from the webhook input box below.');
    }
  };

  const selectedItem =
    data?.batches.find((b) => b.batch.batchCode === selectedCode) ?? data?.batches[0] ?? null;

  const simulatorUrl = 'https://shelflife.ckellz.dev';

  return (
    <main className="sl-stack" style={{ maxWidth: 1120, margin: '0 auto' }}>
      <header className="sl-card sl-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 18 }}>ShelfLife Cold-Chain Command Tower</h1>
          <div style={{ color: 'var(--sl-text-subtle)', fontSize: 12 }}>
            USP &lt;1079&gt; Arrhenius MKT Forensics · Bidirectional Teamwork Graph · Zero-PHI Compliance
          </div>
        </div>
        <div className="sl-row">
          <button
            type="button"
            className="sl-btn sl-btn-primary"
            disabled={busyAction !== null}
            onClick={() => void handleLaunchDemo()}
          >
            {busyAction === 'seed' ? 'Provisioning...' : 'Launch / Reset Demo Crisis World'}
          </button>
          <button
            type="button"
            className="sl-btn sl-btn-danger"
            disabled={busyAction !== null || !data?.batches.length}
            onClick={() => void handleInjectSpike()}
          >
            {busyAction === 'spike' ? 'Injecting...' : 'Inject +11.4°C Spike (VX-904)'}
          </button>
          <button
            type="button"
            className="sl-btn"
            disabled={busyAction !== null}
            onClick={() => void handleVerifyChain()}
          >
            Verify Audit Chain
          </button>
        </div>
      </header>

      {statusNote && <div className="sl-banner sl-banner-ok">{statusNote}</div>}
      {errorMsg && <div className="sl-banner sl-banner-danger">{errorMsg}</div>}

      {data && (
        <>
          <section className="sl-grid-kpi">
            <article className="sl-card">
              <div className="sl-kpi-label">Active Batches</div>
              <div className="sl-kpi-value">{data.kpis.totalBatches}</div>
            </article>
            <article className="sl-card">
              <div className="sl-kpi-label">Doses Protected</div>
              <div className="sl-kpi-value">
                {data.kpis.totalDosesProtected.toLocaleString('en-US')}
              </div>
            </article>
            <article className="sl-card">
              <div className="sl-kpi-label">Value Protected</div>
              <div className="sl-kpi-value">
                ${(data.kpis.totalValueProtectedUsd / 1_000_000).toFixed(2)}M
              </div>
            </article>
            <article className="sl-card">
              <div className="sl-kpi-label">Critical / Breached</div>
              <div className="sl-kpi-value" style={{ color: 'var(--sl-danger-text)' }}>
                {data.kpis.activeExcursions}
              </div>
            </article>
            <article className="sl-card">
              <div className="sl-kpi-label">SHA-256 Ledger</div>
              <div className="sl-kpi-value" style={{ color: data.kpis.ledgerValid ? 'var(--sl-ok-text)' : 'var(--sl-danger-text)' }}>
                {data.kpis.ledgerValid ? `VERIFIED (${data.kpis.ledgerCount})` : 'TAMPERED'}
              </div>
            </article>
          </section>

          {data.batches.length === 0 ? (
            <section className="sl-card sl-banner sl-banner-warn">
              <strong>No shipments seeded yet.</strong> Click{' '}
              <em>Launch / Reset Demo Crisis World</em> above to provision 4 cold-chain shipments,
              3 backup depots, Confluence SOP-COLD-104, and linked Jira incidents in under 10 seconds.
            </section>
          ) : (
            <section className="sl-grid-two">
              <article className="sl-card sl-stack">
                <CorridorMapSvg
                  batches={data.batches}
                  selectedCode={selectedCode}
                  onSelect={(code) => setSelectedCode(code)}
                />
                <div className="sl-table-wrap">
                  <table className="sl-table">
                    <thead>
                      <tr>
                        <th>Batch</th>
                        <th>Route</th>
                        <th>MKT</th>
                        <th>Budget</th>
                        <th>Risk</th>
                        <th>Jira</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.batches.map((item) => (
                        <tr
                          key={item.batch.batchCode}
                          onClick={() => setSelectedCode(item.batch.batchCode)}
                          style={{
                            cursor: 'pointer',
                            background:
                              selectedCode === item.batch.batchCode
                                ? 'var(--sl-bg-sunken)'
                                : undefined,
                          }}
                        >
                          <td>
                            <strong>{item.batch.batchCode}</strong>
                            <div style={{ fontSize: 11, color: 'var(--sl-text-subtle)' }}>
                              {item.batch.doses.toLocaleString('en-US')} doses
                            </div>
                          </td>
                          <td>
                            {item.batch.originHub} → {item.batch.destHub}
                          </td>
                          <td className="sl-mono">{item.thermalState.cumulativeMktC}°C</td>
                          <td className="sl-mono">
                            {item.thermalState.remainingBudgetPct.toFixed(1)}%
                          </td>
                          <td>
                            <RiskPill risk={item.thermalState.riskLevel} />
                          </td>
                          <td>
                            {item.batch.jiraIssueKey ? (
                              <button
                                type="button"
                                className="sl-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openJiraIssue(item.batch.jiraIssueKey!);
                                }}
                              >
                                {item.batch.jiraIssueKey}
                              </button>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </article>

              {selectedItem && (
                <article className="sl-card sl-stack">
                  <div className="sl-row" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <h2 style={{ margin: 0, fontSize: 15 }}>
                        {selectedItem.batch.batchCode} — {selectedItem.batch.productName}
                      </h2>
                      <div style={{ color: 'var(--sl-text-subtle)', fontSize: 12 }}>
                        {selectedItem.batch.doses.toLocaleString('en-US')} doses · $
                        {selectedItem.batch.valueUsd.toLocaleString('en-US')} ·{' '}
                        {selectedItem.sopCitation}
                      </div>
                    </div>
                    <SpoilageCountdown
                      initialMins={selectedItem.thermalState.spoilageCountdownMins}
                    />
                  </div>
                  <ThermalCurveSvg state={selectedItem.thermalState} />
                  <CumulativeFuelBar state={selectedItem.thermalState} />
                  {selectedItem.rescueOptions[0] && (
                    <div className="sl-banner sl-banner-ok">
                      <strong>Top Recommended Action:</strong>{' '}
                      {selectedItem.rescueOptions[0].title} —{' '}
                      {selectedItem.rescueOptions[0].rationale}
                    </div>
                  )}
                </article>
              )}
            </section>
          )}

          <footer className="sl-card sl-row" style={{ justifyContent: 'space-between' }}>
            <div className="sl-stack" style={{ gap: 4, flex: '1 1 320px', minInlineSize: 0 }}>
              <strong>External IoT Reefer Simulator &amp; Webhook</strong>
              <span className="sl-mono" style={{ overflowWrap: 'anywhere', color: 'var(--sl-text-subtle)' }}>
                {data.webtriggerUrl ??
                  (data.isAdmin
                    ? 'Run forge install & reload to display live webtrigger URL'
                    : 'Admin-only: live webtrigger URL hidden for non-admin users')}
              </span>
            </div>
            <div className="sl-row">
              {data.webtriggerUrl && (
                <button type="button" className="sl-btn" onClick={() => void handleCopyWebhook()}>
                  Copy Webhook URL
                </button>
              )}
              <button
                type="button"
                className="sl-btn sl-btn-primary"
                onClick={() => void openExternalUrl(simulatorUrl)}
              >
                Open shelflife.ckellz.dev Simulator ↗
              </button>
            </div>
          </footer>
        </>
      )}
    </main>
  );
}
