import React, { useEffect, useState } from 'react';
import type {
  BatchThermalState,
  DashboardBatchItem,
  LegThermalBreakdown,
  RiskLevel,
} from '../types';

export function RiskPill({ risk }: { risk: RiskLevel }) {
  const cls =
    risk === 'HEALTHY'
      ? 'sl-pill sl-pill-healthy'
      : risk === 'WARNING'
        ? 'sl-pill sl-pill-warning'
        : 'sl-pill sl-pill-critical';
  return <span className={cls}>{risk}</span>;
}

export function SpoilageCountdown({
  initialMins,
}: {
  initialMins: number | null;
}) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(
    initialMins === null ? null : initialMins * 60,
  );

  useEffect(() => {
    setSecondsLeft(initialMins === null ? null : initialMins * 60);
  }, [initialMins]);

  useEffect(() => {
    if (secondsLeft === null || secondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => (prev !== null && prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [secondsLeft !== null && secondsLeft > 0]);

  if (secondsLeft === null) {
    return <span className="sl-pill sl-pill-healthy">STABLE BAND</span>;
  }
  if (secondsLeft <= 0) {
    return <span className="sl-pill sl-pill-breached">00h 00m 00s — EXHAUSTED</span>;
  }
  const hrs = Math.floor(secondsLeft / 3600);
  const mins = Math.floor((secondsLeft % 3600) / 60);
  const secs = secondsLeft % 60;
  const pad = (n: number) => String(n).padStart(2, '0');

  return (
    <span className="sl-pill sl-pill-critical sl-mono">
      ⏳ {pad(hrs)}h {pad(mins)}m {pad(secs)}s LEFT
    </span>
  );
}

const LEG_COLORS = ['#c9372c', '#e56910', '#0c66e4', '#8270db'];

export function CumulativeFuelBar({ state }: { state: BatchThermalState }) {
  return (
    <div className="sl-stack" style={{ gap: 6 }}>
      <div className="sl-row" style={{ justifyContent: 'space-between' }}>
        <strong>Cumulative Thermal Stability Budget</strong>
        <span className="sl-mono">
          {state.remainingBudgetPct.toFixed(1)}% remaining ({state.budgetBurnedPct.toFixed(1)}% burned)
        </span>
      </div>
      <div
        style={{
          display: 'flex',
          height: 16,
          borderRadius: 999,
          overflow: 'hidden',
          background: 'var(--sl-bg-sunken)',
          border: '1px solid var(--sl-border)',
        }}
      >
        {state.legBreakdowns.map((leg, idx) =>
          leg.budgetBurnedPct > 0 ? (
            <div
              key={leg.legNumber}
              title={`Leg ${leg.legNumber} (${leg.hubName}): -${leg.budgetBurnedPct.toFixed(1)}%`}
              style={{
                width: `${Math.min(100, leg.budgetBurnedPct)}%`,
                background: LEG_COLORS[idx % LEG_COLORS.length],
              }}
            />
          ) : null,
        )}
        {state.remainingBudgetPct > 0 && (
          <div
            title={`Remaining Stability Margin: ${state.remainingBudgetPct.toFixed(1)}%`}
            style={{
              width: `${state.remainingBudgetPct}%`,
              background: '#1f845a',
            }}
          />
        )}
      </div>
      <div className="sl-row" style={{ fontSize: 11, color: 'var(--sl-text-subtle)' }}>
        {state.legBreakdowns.map((leg, idx) => (
          <span key={leg.legNumber} className="sl-row" style={{ gap: 4 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background:
                  leg.budgetBurnedPct > 0 ? LEG_COLORS[idx % LEG_COLORS.length] : '#1f845a',
              }}
            />
            Leg {leg.legNumber} {leg.hubName} (-{leg.budgetBurnedPct.toFixed(1)}%)
          </span>
        ))}
      </div>
      {state.singleExcursionLooksSafe && (
        <div className="sl-banner sl-banner-warn">
          <strong>⚠️ Isolated AI Trap Detected:</strong> The latest leg/spike alone burned under 50% of
          total allowance, so isolated sensor AI flags it safe — connected multi-leg history proves
          cumulative thermal budget is critically depleted!
        </div>
      )}
    </div>
  );
}

export function ThermalCurveSvg({ state }: { state: BatchThermalState }) {
  const [hoveredLeg, setHoveredLeg] = useState<LegThermalBreakdown | null>(null);
  const legs = state.legBreakdowns;

  const width = 560;
  const height = 190;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allTemps = [
    state.safeMinC - 2,
    state.safeMaxC + 4,
    state.sopMaxMktC,
    ...legs.map((l) => l.peakTempC),
    ...legs.map((l) => l.avgTempC),
  ];
  const minT = Math.min(...allTemps);
  const maxT = Math.max(...allTemps);
  const spanT = Math.max(1, maxT - minT);

  const yFor = (t: number) => padT + ((maxT - t) / spanT) * plotH;
  const xFor = (idx: number) =>
    legs.length <= 1 ? padL + plotW / 2 : padL + (idx / (legs.length - 1)) * plotW;

  const safeTop = yFor(state.safeMaxC);
  const safeBottom = yFor(state.safeMinC);
  const mktY = yFor(state.sopMaxMktC);

  const pathPoints = legs.map((l, i) => `${xFor(i)},${yFor(l.peakTempC)}`).join(' ');

  return (
    <div className="sl-stack" style={{ gap: 6 }}>
      <div className="sl-row" style={{ justifyContent: 'space-between' }}>
        <strong>Thermal Heartbeat Curve (Peak &amp; Safe Band)</strong>
        <span className="sl-mono">
          Cumulative MKT: {state.cumulativeMktC}°C (Max {state.sopMaxMktC}°C)
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', background: 'var(--sl-bg-sunken)', borderRadius: 6 }}
      >
        <rect
          x={padL}
          y={Math.min(safeTop, safeBottom)}
          width={plotW}
          height={Math.abs(safeBottom - safeTop)}
          fill="rgba(31, 132, 90, 0.16)"
        />
        <line
          x1={padL}
          x2={width - padR}
          y1={mktY}
          y2={mktY}
          stroke="#e56910"
          strokeDasharray="5 4"
          strokeWidth={1.5}
        />
        <text x={6} y={mktY + 4} fill="var(--sl-text-subtle)" fontSize="10">
          {state.sopMaxMktC}°C
        </text>
        <text x={6} y={safeBottom + 4} fill="var(--sl-text-subtle)" fontSize="10">
          {state.safeMinC}°C
        </text>
        {legs.length > 1 && (
          <polyline
            fill="none"
            stroke="#0c66e4"
            strokeWidth={2.5}
            points={pathPoints}
          />
        )}
        {legs.map((leg, i) => {
          const cx = xFor(i);
          const cy = yFor(leg.peakTempC);
          const hot = leg.peakTempC > state.safeMaxC || leg.avgTempC < state.safeMinC;
          return (
            <g
              key={leg.legNumber}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHoveredLeg(leg)}
              onMouseLeave={() => setHoveredLeg(null)}
            >
              <circle
                cx={cx}
                cy={cy}
                r={hot ? 7 : 5}
                fill={hot ? '#c9372c' : '#1f845a'}
                stroke="#ffffff"
                strokeWidth={2}
              />
              <text
                x={cx}
                y={height - 10}
                textAnchor="middle"
                fill="var(--sl-text-subtle)"
                fontSize="10"
              >
                Leg {leg.legNumber}
              </text>
              <text
                x={cx}
                y={cy - 10}
                textAnchor="middle"
                fill={hot ? '#fd9891' : 'var(--sl-text)'}
                fontSize="10"
                fontWeight="700"
              >
                {leg.peakTempC}°C
              </text>
            </g>
          );
        })}
      </svg>
      {hoveredLeg && (
        <div className="sl-mono" style={{ color: 'var(--sl-text-subtle)' }}>
          Leg {hoveredLeg.legNumber} ({hoveredLeg.hubName}): avg {hoveredLeg.avgTempC}°C, peak{' '}
          {hoveredLeg.peakTempC}°C, {hoveredLeg.durationMins}m, leg MKT {hoveredLeg.legMktC}°C, burned{' '}
          {hoveredLeg.budgetBurnedPct}%
        </div>
      )}
    </div>
  );
}

const CORRIDOR_COORDS: Record<string, { x1: number; y1: number; x2: number; y2: number }> = {
  'VX-904': { x1: 270, y1: 42, x2: 265, y2: 122 }, // FRA -> LOS
  'MR-208': { x1: 292, y1: 50, x2: 350, y2: 136 }, // ZRH -> NBO
  'VC-511': { x1: 430, y1: 86, x2: 252, y2: 124 }, // BOM -> ACC
  'BL-772': { x1: 256, y1: 38, x2: 318, y2: 184 }, // BRU -> JNB
};

export function CorridorMapSvg({
  batches,
  selectedCode,
  onSelect,
}: {
  batches: DashboardBatchItem[];
  selectedCode: string | null;
  onSelect: (batchCode: string) => void;
}) {
  return (
    <svg
      viewBox="0 0 560 210"
      style={{
        width: '100%',
        height: 'auto',
        background: 'linear-gradient(135deg, #0b1628 0%, #132542 100%)',
        borderRadius: 8,
        border: '1px solid var(--sl-border)',
      }}
    >
      <text x={14} y={20} fill="#9cc3ff" fontSize="11" fontWeight="700">
        GLOBAL COLD-CHAIN TELEMETRY CORRIDORS
      </text>
      {batches.map((item, idx) => {
        const coords = CORRIDOR_COORDS[item.batch.batchCode] ?? {
          x1: 120 + idx * 40,
          y1: 50,
          x2: 280 + idx * 35,
          y2: 150,
        };
        const risk = item.thermalState.riskLevel;
        const color =
          risk === 'HEALTHY'
            ? '#4bce97'
            : risk === 'WARNING'
              ? '#f5cd47'
              : '#f87168';
        const selected = selectedCode === item.batch.batchCode;
        const midX = (coords.x1 + coords.x2) / 2;
        const midY = (coords.y1 + coords.y2) / 2 - 12;

        return (
          <g
            key={item.batch.batchCode}
            style={{ cursor: 'pointer' }}
            onClick={() => onSelect(item.batch.batchCode)}
          >
            <path
              d={`M ${coords.x1} ${coords.y1} Q ${midX} ${midY} ${coords.x2} ${coords.y2}`}
              fill="none"
              stroke={color}
              strokeWidth={selected ? 3 : 1.75}
              strokeDasharray={risk === 'BREACHED' ? '4 3' : undefined}
              opacity={selected ? 1 : 0.78}
            />
            <circle cx={coords.x1} cy={coords.y1} r={3.5} fill="#9cc3ff" />
            <circle
              cx={coords.x2}
              cy={coords.y2}
              r={selected ? 7 : 5}
              fill={color}
              stroke="#ffffff"
              strokeWidth={1.5}
            />
            <text
              x={coords.x2 + 9}
              y={coords.y2 + 3}
              fill="#e2e8f0"
              fontSize="10"
              fontWeight="700"
            >
              {item.batch.batchCode} ({item.thermalState.remainingBudgetPct.toFixed(0)}%)
            </text>
          </g>
        );
      })}
    </svg>
  );
}


export function MathProofDrawer({ state }: { state: BatchThermalState }) {
  return (
    <details className="sl-banner" style={{ cursor: 'pointer' }}>
      <summary style={{ fontWeight: 600 }}>
        Show USP &lt;1079&gt; Arrhenius Math Proof (Zero-LLM Deterministic)
      </summary>
      <div className="sl-stack" style={{ gap: 8, marginTop: 8, cursor: 'default' }}>
        <div className="sl-mono" style={{ color: 'var(--sl-text-subtle)' }}>
          MKT = (ΔH / R) / -ln( Σ(t_i · exp(-ΔH / (R · T_i))) / Σt_i ) - 273.15 · ΔH = 83.14472 kJ/mol · R = 8.314472×10⁻³ kJ/(mol·K) · ΔH/R = 10,000 K
        </div>
        {state.legBreakdowns.length > 0 && (
          <div className="sl-table-wrap">
            <table className="sl-table">
              <thead>
                <tr>
                  <th>Segment</th>
                  <th>Location</th>
                  <th>Duration</th>
                  <th>Avg / Peak</th>
                  <th>Kelvin</th>
                  <th>Seg MKT</th>
                  <th>Burn</th>
                </tr>
              </thead>
              <tbody>
                {state.legBreakdowns.map((leg) => (
                  <tr key={leg.legNumber}>
                    <td className="sl-mono">Leg {leg.legNumber}</td>
                    <td>{leg.hubName}</td>
                    <td className="sl-mono">{leg.durationMins}m</td>
                    <td className="sl-mono">
                      {leg.avgTempC}°C / {leg.peakTempC}°C
                    </td>
                    <td className="sl-mono">{(leg.legMktC + 273.15).toFixed(2)} K</td>
                    <td className="sl-mono">{leg.legMktC.toFixed(2)}°C</td>
                    <td className="sl-mono">-{leg.budgetBurnedPct.toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="sl-mono">
          Result: Cumulative MKT = <strong>{state.cumulativeMktC}°C</strong> (SOP limit{' '}
          {state.sopMaxMktC}°C) · Burned = <strong>{state.budgetBurnedPct}%</strong> · Remaining ={' '}
          <strong>{state.remainingBudgetPct}%</strong>
        </div>
      </div>
    </details>
  );
}
