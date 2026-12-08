import { runDatabaseMigrations } from './db/migrations';
import { resolver as uiResolver } from './handlers/resolvers';
import {
  handleConnectorOnConnectionChange,
  handleConnectorValidateConnection,
} from './handlers/connector';
import {
  handleCheckReleaseGate,
  handleGetBatchThermalState,
  handleGetSopAndStakeholders,
  handleRankRescueOptions,
  handleRecordQpDisposition,
  handleSimulateDelayImpact,
} from './handlers/rovo-actions';
import { ensureTelemetryIngestSecret, handleTelemetryWebtrigger } from './handlers/webtrigger';
import {
  handleA2aBridgeWebtrigger,
  registerA2aBridgeWithRemote,
} from './handlers/a2a-bridge';
import {
  handleReleaseGuardTrigger,
  handleWorkflowValidator,
} from './handlers/workflow-validator';

export const resolver = uiResolver;
export const lifecycleTrigger = async (): Promise<void> => {
  await runDatabaseMigrations();
  await Promise.allSettled([
    ensureTelemetryIngestSecret(),
    registerA2aBridgeWithRemote(),
  ]);
};
export const workflowValidator = handleWorkflowValidator;
export const releaseGuardTrigger = handleReleaseGuardTrigger;
export const telemetryWebtrigger = handleTelemetryWebtrigger;
export const a2aBridgeWebtrigger = handleA2aBridgeWebtrigger;
export const connectorOnConnectionChange = handleConnectorOnConnectionChange;
export const connectorValidateConnection = handleConnectorValidateConnection;

export const getBatchThermalState = handleGetBatchThermalState;
export const simulateDelayImpact = handleSimulateDelayImpact;
export const getSopAndStakeholders = handleGetSopAndStakeholders;
export const rankRescueOptions = handleRankRescueOptions;
export const checkReleaseGate = handleCheckReleaseGate;
export const recordQpDisposition = handleRecordQpDisposition;
