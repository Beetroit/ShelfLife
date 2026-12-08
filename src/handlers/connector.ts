import type { types } from '@forge/teamwork-graph';
import { calculateBatchThermalState, getDrugProfile } from '../core/thermodynamics';
import {
  getSetting,
  listAllBatchBundles,
  listColdDepots,
  setSetting,
} from '../db/repository';
import { syncBatchesAndDepotsToTwg } from '../services/teamwork-graph';

interface ConnectorEventPayload {
  connectionId?: string;
  action?: string;
  eventType?: string;
  configProperties?: Record<string, unknown>;
  formValues?: Record<string, unknown>;
}

export async function handleConnectorValidateConnection(
  payload: ConnectorEventPayload,
): Promise<types.ValidateConnectionResponse> {
  const props = payload.configProperties ?? payload.formValues ?? {};
  const corridorLabel = typeof props.corridorLabel === 'string' ? props.corridorLabel.trim() : '';
  if (corridorLabel.length > 128) {
    return {
      success: false,
      reasonCode: 'INVALID_CONFIGURATION',
      message: 'Primary Cold-Chain Corridor label must be 128 characters or fewer.',
    };
  }
  return {
    success: true,
    message: 'ShelfLife Teamwork Graph connector validated.',
  };
}

export async function handleConnectorOnConnectionChange(
  payload: ConnectorEventPayload,
): Promise<void> {
  const connectionId = payload.connectionId?.trim();
  const action = (payload.action ?? payload.eventType ?? '').trim().toUpperCase();

  if (!connectionId) {
    return;
  }

  if (action === 'DELETED' || action === 'DISCONNECTED' || action === 'UNINSTALLED') {
    await setSetting('twg_connection_id', '');
    return;
  }

  await setSetting('twg_connection_id', connectionId);
  const props = payload.configProperties ?? payload.formValues;
  if (props && typeof props.corridorLabel === 'string' && props.corridorLabel.trim()) {
    await setSetting('twg_corridor_label', props.corridorLabel.trim().slice(0, 128));
  }

  const [bundles, depots, siteBaseUrl] = await Promise.all([
    listAllBatchBundles(),
    listColdDepots(),
    getSetting('site_base_url'),
  ]);

  if (bundles.length === 0) {
    return;
  }

  await syncBatchesAndDepotsToTwg(
    bundles.map(({ batch, legs, events }) => {
      const profile = getDrugProfile(batch.drugClass);
      const state = calculateBatchThermalState(batch.batchCode, profile, legs, events);
      return {
        batch,
        riskLabel: state.riskLevel,
        summaryText: `Batch ${batch.batchCode} (${batch.productName}) ${batch.originHub}->${batch.destHub} | MKT ${state.cumulativeMktC}°C / max ${state.sopMaxMktC}°C | Budget left ${state.remainingBudgetPct}% | Status ${batch.status}`,
      };
    }),
    depots,
    siteBaseUrl,
  );
}
