import React, { useCallback, useEffect, useState } from 'react';
import { enableAtlassianTheme, invokeBridge, openExternalUrl } from '../../shared/bridge';
import {
  CumulativeFuelBar,
  MathProofDrawer,
  RiskPill,
  SpoilageCountdown,
  ThermalCurveSvg,
} from '../../shared/components/ThermalCharts';
import type {
  DispositionDecision,
  IssuePanelPayload,
  ReleaseGateEvaluation,
} from '../../shared/types';

export function IssuePanelApp() {
  const [data, setData] = useState<IssuePanelPayload | null>(null);
  const [gateFeedback, setGateFeedback] = useState<ReleaseGateEvaluation | null>(null);
  const [certResult, setCertResult] = useState<{ title: string; url: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadPanel = useCallback(async () => {
    try {
      const res = await invokeBridge<IssuePanelPayload>('getIssuePanelState');
      setData(res);
      setLoadError(null);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load Thermal Heartbeat.');
    }
  }, []);

  useEffect(() => {
    void enableAtlassianTheme();
    void loadPanel();
  }, [loadPanel]);

  const handleTestGate = async () => {
    setBusy('gate');
    setActionError(null);
    try {
      const res = await invokeBridge<{ evaluation: ReleaseGateEvaluation }>('testReleaseGate', {
        batchCode: data?.batch?.batchCode,
      });
      setGateFeedback(res.evaluation);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Release gate check failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSign = async (decision: DispositionDecision, rationale: string) => {
    if (!data?.batch) return;
    setBusy(decision);
    setActionError(null);
    try {
      const res = await invokeBridge<{ ok?: boolean; error?: string }>('signDisposition', {
        batchCode: data.batch.batchCode,
        decision,
        rationale,
      });
      if (res?.ok === false) {
        setActionError(res.error ?? 'Disposition sign-off failed.');
        return;
      }
      setStatusMsg(`Recorded SHA-256 signed ${decision} disposition for ${data.batch.batchCode}.`);
      setGateFeedback(null);
      await loadPanel();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Disposition sign-off failed.');
    } finally {
      setBusy(null);
    }
  };

  const handlePublishCertificate = async () => {
    if (!data?.batch) return;
    setBusy('cert');
    setActionError(null);
    try {
      const res = await invokeBridge<{
        ok: boolean;
        title?: string;
        url?: string | null;
        error?: string;
      }>('publishReleaseCertificate', {
        batchCode: data.batch.batchCode,
      });
      if (!res.ok) {
        setActionError(res.error ?? 'Could not publish Confluence certificate.');
        return;
      }
      setCertResult({ title: res.title ?? 'Confluence Audit Certificate', url: res.url ?? null });
      setStatusMsg(`Published sealed 21 CFR Part 11 / EU GDP certificate to Confluence.`);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Could not publish Confluence certificate.');
    } finally {
      setBusy(null);
    }
  };

  if (loadError) {
    return (
      <div className="sl-banner sl-banner-danger sl-row" style={{ justifyContent: 'space-between' }}>
        <span>{loadError}</span>
        <button type="button" className="sl-btn" onClick={() => void loadPanel()}>
          Retry
        </button>
      </div>
    );
  }

  if (!data) {
    return <div className="sl-card">Loading ShelfLife Thermal Heartbeat...</div>;
  }

  if (!data.linked || !data.batch || !data.thermalState) {
    return (
      <div className="sl-card sl-banner sl-banner-warn">
        {data.message ?? 'No cold-chain batch linked to this issue.'}
      </div>
    );
  }

  const { batch, thermalState, rescueOptions = [], stakeholders, dispositions = [], ledgerVerification } = data;
  const topReroute = rescueOptions.find((o) => o.decision === 'REROUTE' && o.feasible);

  return (
    <main className="sl-stack">
      <header className="sl-card sl-row" style={{ justifyContent: 'space-between' }}>
        <div className="sl-row">
          <strong style={{ fontSize: 15 }}>
            {batch.batchCode} — {batch.productName}
          </strong>
          <RiskPill risk={thermalState.riskLevel} />
          <SpoilageCountdown initialMins={thermalState.spoilageCountdownMins} />
        </div>
        <div className="sl-mono">
          {batch.doses.toLocaleString('en-US')} doses · ${batch.valueUsd.toLocaleString('en-US')}
        </div>
      </header>

      {statusMsg && <div className="sl-banner sl-banner-ok">{statusMsg}</div>}
      {actionError && (
        <div className="sl-banner sl-banner-danger sl-row" style={{ justifyContent: 'space-between' }}>
          <span>{actionError}</span>
          <button type="button" className="sl-btn" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {certResult && (
        <div className="sl-banner sl-banner-ok sl-row" style={{ justifyContent: 'space-between' }}>
          <span>Sealed Confluence Certificate: <strong>{certResult.title}</strong></span>
          {certResult.url && (
            <button
              type="button"
              className="sl-btn"
              onClick={() => void openExternalUrl(certResult.url!)}
            >
              Open Certificate ↗
            </button>
          )}
        </div>
      )}

      {gateFeedback && (
        <div className={`sl-banner ${gateFeedback.allowed ? 'sl-banner-ok' : 'sl-banner-danger'}`}>
          <strong>{gateFeedback.allowed ? 'RELEASE GATE PASSED' : 'RELEASE BLOCKED BY SHELFLIFE'}</strong>
          <div>{gateFeedback.reason}</div>
        </div>
      )}

      <section className="sl-card sl-stack">
        <ThermalCurveSvg state={thermalState} />
        <CumulativeFuelBar state={thermalState} />
        <MathProofDrawer state={thermalState} />
      </section>

      {stakeholders && (
        <section className="sl-card sl-stack" style={{ gap: 6 }}>
          <div className="sl-row" style={{ justifyContent: 'space-between' }}>
            <strong>Connected Context ({stakeholders.twgSource})</strong>
            <span className="sl-mono">
              {stakeholders.sopTitle} (v{stakeholders.sopVersion})
            </span>
          </div>
          <div className="sl-banner">{stakeholders.sopRuleText}</div>
          <div className="sl-row" style={{ fontSize: 12, color: 'var(--sl-text-subtle)' }}>
            <span>SOP Owner: <strong>{stakeholders.sopOwnerName}</strong></span>
            <span>· Qualified Persons: <strong>{stakeholders.qualifiedPersons.join(', ')}</strong></span>
            <span>· Teams: <strong>{stakeholders.depotTeams.join(', ')}</strong></span>
          </div>
        </section>
      )}

      <section className="sl-card sl-stack">
        <strong>Action &amp; Release Gate Controls</strong>
        <div className="sl-row">
          <button
            type="button"
            className="sl-btn"
            disabled={busy !== null}
            onClick={() => void handleTestGate()}
          >
            Test Release Gate
          </button>
          {topReroute && (
            <button
              type="button"
              className="sl-btn sl-btn-primary"
              disabled={busy !== null}
              onClick={() => void handleSign('REROUTE', topReroute.rationale)}
            >
              Authorize {topReroute.depotName} (Saves {topReroute.dosesSaved.toLocaleString('en-US')} Doses)
            </button>
          )}
          <button
            type="button"
            className="sl-btn"
            disabled={busy !== null}
            onClick={() =>
              void handleSign(
                'QUARANTINE',
                `Quarantined ${batch.batchCode} for QA potency assay under ${stakeholders?.sopSection ?? 'SOP'}.`,
              )
            }
          >
            Sign QP Quarantine
          </button>
          <button
            type="button"
            className="sl-btn sl-btn-danger"
            disabled={busy !== null}
            onClick={() =>
              void handleSign(
                'DESTROY',
                `Controlled destruction authorized for ${batch.batchCode} due to stability breach.`,
              )
            }
          >
            Authorize Destruction
          </button>
          {dispositions.length > 0 && (
            <button
              type="button"
              className="sl-btn"
              disabled={busy !== null}
              onClick={() => void handlePublishCertificate()}
            >
              {busy === 'cert' ? 'Publishing...' : 'Publish Confluence Audit Certificate'}
            </button>
          )}
        </div>
        {dispositions.length > 0 && (
          <div className="sl-mono" style={{ color: 'var(--sl-text-subtle)' }}>
            Latest Signed Disposition: {dispositions[dispositions.length - 1].decision} by{' '}
            {dispositions[dispositions.length - 1].qpDisplayName} · Hash{' '}
            {dispositions[dispositions.length - 1].recordHash.slice(0, 16)}... · Chain:{' '}
            {ledgerVerification?.valid ? 'VERIFIED ✓' : 'INVALID'}
          </div>
        )}
      </section>
    </main>
  );
}
