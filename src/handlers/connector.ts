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
  eventType?: string;
  formValues?: Record<string, unknown>;
}

export async function handleConnectorValidateConnection(
  payload: ConnectorEventPayload,
): Promise<{ success: boolean; errorMessage?: string }> {
  void payload;
  return { success: true };
}

export async function handleConnectorOnConnectionChange(
  payload: ConnectorEventPayload,
): Promise<void> {
  const connectionId = payload.connectionId;
  const eventType = (payload.eventType ?? '').toUpperCase();

  if (!connectionId) {
    return;
  }

  if (eventType === 'DELETED' || eventType === 'DISCONNECTED') {
    await setSetting('twg_connection_id', '');
    return;
  }

  await setSetting('twg_connection_id', connectionId);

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
