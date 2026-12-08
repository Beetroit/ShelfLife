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
  MathProofDrawer,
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
  const [qpGroupInput, setQpGroupInput] = useState<string>('shelflife-qp');
  const [qpAccountsInput, setQpAccountsInput] = useState<string>('');

  const loadDashboard = useCallback(async () => {
    try {
      const res = await invokeBridge<DashboardPayload>('getDashboardState');
      setData(res);
      setQpGroupInput(res.qpGroupName ?? 'shelflife-qp');
      setQpAccountsInput(res.qpAccountIds ?? '');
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
      setQpGroupInput(res.qpGroupName ?? 'shelflife-qp');
      setQpAccountsInput(res.qpAccountIds ?? '');
      setSelectedCode('VX-904');
      const sopLabel =
        res.seedResult?.sopPageId && !res.seedResult.sopPageId.startsWith('sop-local-')
          ? `Confluence SOP ${res.seedResult.sopPageId}`
          : 'Local SOP fallback (Confluence not linked yet)';
      const twgLabel =
        (res.seedResult?.twgSyncedCount ?? 0) > 0
          ? `TWG synced ${res.seedResult?.twgSyncedCount} objects`
          : 'TWG Connector awaiting Atlassian Admin Connect';
      setStatusNote(
        `Demo Crisis World provisioned (${res.batches.length} batches, ${res.depots.length} depots · ${sopLabel} · ${twgLabel}).`,
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Demo seeding failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInjectSpike = async (tempC = 11.4) => {
    const targetCode = selectedCode || 'VX-904';
    setBusyAction(tempC < 0 ? 'freeze' : 'spike');
    setErrorMsg(null);
    try {
      const res = await invokeBridge<DashboardPayload>('injectCrisisSpike', {
        batchCode: targetCode,
        tempC,
        durationMins: tempC < 0 ? 15 : 35,
        location:
          tempC < 0
            ? 'Cold Vault Thermostat Fault (Sub-Zero Freeze)'
            : 'Lagos Airport Tarmac (Compressor Fault)',
      });
      setData(res);
      setSelectedCode(targetCode);
      setStatusNote(
        `Injected ${tempC >= 0 ? '+' : ''}${tempC}°C excursion on ${targetCode} & updated Jira / TWG.`,
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Excursion injection failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveQpConfig = async () => {
    setBusyAction('qp');
    setErrorMsg(null);
    try {
      await invokeBridge('updateQpConfig', {
        qpGroupName: qpGroupInput,
        qpAccountIds: qpAccountsInput,
      });
      setStatusNote('Updated Qualified Person (QP) authorization roster.');
      await loadDashboard();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed updating QP roster.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotateSecret = async () => {
    setBusyAction('rotate');
    setErrorMsg(null);
    try {
      const res = await invokeBridge<{ ok: boolean; telemetrySecret: string }>('rotateTelemetrySecret');
      setData((prev) => (prev ? { ...prev, telemetrySecret: res.telemetrySecret } : prev));
      setStatusNote('Rotated installation telemetry ingest secret.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed rotating telemetry secret.');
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

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setStatusNote(`${label} copied to clipboard.`);
    } catch {
      setStatusNote(`Copy ${label} manually from the box below.`);
    }
  };

  const selectedItem =
    data?.batches.find((b) => b.batch.batchCode === selectedCode) ?? data?.batches[0] ?? null;

  const simulatorUrl = data?.webtriggerUrl
    ? `https://shelflife.ckellz.dev/?webhook=${encodeURIComponent(data.webtriggerUrl)}&batch=${encodeURIComponent(selectedItem?.batch.batchCode ?? 'VX-904')}`
    : 'https://shelflife.ckellz.dev';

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
            onClick={() => void handleInjectSpike(11.4)}
          >
            {busyAction === 'spike' ? 'Injecting...' : `Inject +11.4°C Spike (${selectedItem?.batch.batchCode ?? 'VX-904'})`}
          </button>
          <button
            type="button"
            className="sl-btn"
            disabled={busyAction !== null || !data?.batches.length}
            onClick={() => void handleInjectSpike(-1.5)}
          >
            {busyAction === 'freeze' ? 'Freezing...' : `Test -1.5°C Freeze`}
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
                  <MathProofDrawer state={selectedItem.thermalState} />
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

          <section className="sl-card sl-row" style={{ justifyContent: 'space-between' }}>
            <div className="sl-row">
              <span
                className={`sl-pill ${
                  data.sopPageId && !data.sopPageId.startsWith('sop-local-')
                    ? 'sl-pill-healthy'
                    : 'sl-pill-warning'
                }`}
              >
                {data.sopPageId && !data.sopPageId.startsWith('sop-local-')
                  ? `CONFLUENCE SOP LINKED (${data.sopPageId})`
                  : 'CONFLUENCE SOP: LOCAL FALLBACK'}
              </span>
              <span className={`sl-pill ${data.twgConnected ? 'sl-pill-healthy' : 'sl-pill-warning'}`}>
                {data.twgConnected
                  ? 'TWG CONNECTOR: CONNECTED'
                  : 'TWG CONNECTOR: AWAITING ADMIN CONNECT'}
              </span>
            </div>
            {data.siteBaseUrl && data.sopPageId && !data.sopPageId.startsWith('sop-local-') && (
              <button
                type="button"
                className="sl-btn"
                onClick={() =>
                  void openExternalUrl(
                    `${data.siteBaseUrl!.replace(/\/$/, '')}/wiki/pages/viewpage.action?pageId=${data.sopPageId}`,
                  )
                }
              >
                Open Confluence SOP ↗
              </button>
            )}
          </section>

          {data.depots.length > 0 && (
            <section className="sl-card sl-stack">
              <strong>Qualified Backup Cold Depots ({data.depots.length})</strong>
              <div className="sl-table-wrap">
                <table className="sl-table">
                  <thead>
                    <tr>
                      <th>Depot</th>
                      <th>Region</th>
                      <th>Band</th>
                      <th>Free Pallets</th>
                      <th>ETA</th>
                      <th>Reroute Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.depots.map((d) => (
                      <tr key={d.id}>
                        <td><strong>{d.name}</strong></td>
                        <td>{d.region}</td>
                        <td className="sl-mono">{d.tempBand}</td>
                        <td className="sl-mono">{d.freePallets}/{d.capacityPallets}</td>
                        <td className="sl-mono">{d.etaMins}m</td>
                        <td className="sl-mono">${d.rerouteCostUsd.toLocaleString('en-US')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {data.isAdmin && (
            <section className="sl-card sl-stack">
              <strong>Qualified Person (QP) Sign-Off Roster</strong>
              <div className="sl-row">
                <input
                  type="text"
                  aria-label="QP Jira Group Name"
                  value={qpGroupInput}
                  onChange={(e) => setQpGroupInput(e.target.value)}
                  placeholder="Jira group (default: shelflife-qp)"
                  style={{ flex: '1 1 180px', padding: '6px 8px' }}
                />
                <input
                  type="text"
                  aria-label="QP Account IDs"
                  value={qpAccountsInput}
                  onChange={(e) => setQpAccountsInput(e.target.value)}
                  placeholder="Comma-separated Atlassian accountIds"
                  style={{ flex: '2 1 260px', padding: '6px 8px' }}
                />
                <button
                  type="button"
                  className="sl-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleSaveQpConfig()}
                >
                  {busyAction === 'qp' ? 'Saving...' : 'Save QP Roster'}
                </button>
              </div>
            </section>
          )}

          <footer className="sl-card sl-stack">
            <div className="sl-row" style={{ justifyContent: 'space-between' }}>
              <div className="sl-stack" style={{ gap: 4, flex: '1 1 320px', minInlineSize: 0 }}>
                <strong>External IoT Reefer Simulator &amp; Webhook</strong>
                <span className="sl-mono" style={{ overflowWrap: 'anywhere', color: 'var(--sl-text-subtle)' }}>
                  {data.webtriggerUrl ??
                    (data.isAdmin
                      ? 'Run forge install & reload to display live webtrigger URL'
                      : 'Admin-only: live webtrigger URL & secret hidden for non-admin users')}
                </span>
                {data.isAdmin && data.telemetrySecret && (
                  <span className="sl-mono" style={{ overflowWrap: 'anywhere', color: 'var(--sl-text-subtle)' }}>
                    Installation Telemetry Secret (X-Shelflife-Secret): {data.telemetrySecret}
                  </span>
                )}
              </div>
              <div className="sl-row">
                {data.webtriggerUrl && (
                  <button
                    type="button"
                    className="sl-btn"
                    onClick={() => void copyText(data.webtriggerUrl!, 'Webtrigger URL')}
                  >
                    Copy Webhook URL
                  </button>
                )}
                {data.isAdmin && data.telemetrySecret && (
                  <>
                    <button
                      type="button"
                      className="sl-btn"
                      onClick={() => void copyText(data.telemetrySecret!, 'Telemetry Secret')}
                    >
                      Copy Secret
                    </button>
                    <button
                      type="button"
                      className="sl-btn"
                      disabled={busyAction !== null}
                      onClick={() => void handleRotateSecret()}
                    >
                      Rotate Secret
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="sl-btn sl-btn-primary"
                  onClick={() => void openExternalUrl(simulatorUrl)}
                >
                  Open shelflife.ckellz.dev Simulator ↗
                </button>
              </div>
            </div>
          </footer>
        </>
      )}
    </main>
  );
}
