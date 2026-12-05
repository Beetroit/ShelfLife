import Resolver from '@forge/resolver';
import {
  handleConnectorOnConnectionChange,
  handleConnectorValidateConnection,
} from './handlers/connector';
import { handleTelemetryWebtrigger } from './handlers/webtrigger';
import {
  handleReleaseGuardTrigger,
  handleWorkflowValidator,
} from './handlers/workflow-validator';

const uiResolver = new Resolver();

uiResolver.define('healthCheck', async () => {
  return { ok: true, service: 'shelflife', phase: 3 };
});

export const resolver = uiResolver.getDefinitions();
export const workflowValidator = handleWorkflowValidator;
export const releaseGuardTrigger = handleReleaseGuardTrigger;
export const telemetryWebtrigger = handleTelemetryWebtrigger;
export const connectorOnConnectionChange = handleConnectorOnConnectionChange;
export const connectorValidateConnection = handleConnectorValidateConnection;

const actionStub =
  (name: string) =>
  async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    return { ok: true, action: name, phase: 0, receivedKeys: Object.keys(payload) };
  };

export const getBatchThermalState = actionStub('get-batch-thermal-state');
export const simulateDelayImpact = actionStub('simulate-delay-impact');
export const getSopAndStakeholders = actionStub('get-sop-and-stakeholders');
export const rankRescueOptions = actionStub('rank-rescue-options');
export const checkReleaseGate = actionStub('check-release-gate');
export const recordQpDisposition = actionStub('record-qp-disposition');
