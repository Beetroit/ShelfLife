import Resolver from '@forge/resolver';

const uiResolver = new Resolver();

uiResolver.define('healthCheck', async () => {
  return { ok: true, service: 'shelflife', phase: 0 };
});

export const resolver = uiResolver.getDefinitions();

export const workflowValidator = async (): Promise<{
  result: boolean;
  errorMessage?: string;
}> => {
  return { result: true };
};

export const releaseGuardTrigger = async (
  event: Record<string, unknown>,
): Promise<void> => {
  void event;
};

export const telemetryWebtrigger = async (): Promise<{
  statusCode: number;
  headers: Record<string, string[]>;
  body: string;
}> => {
  return {
    statusCode: 200,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify({ ok: true, phase: 0 }),
  };
};

export const connectorOnConnectionChange = async (
  event: Record<string, unknown>,
): Promise<void> => {
  void event;
};

export const connectorValidateConnection = async (
  event: Record<string, unknown>,
): Promise<{ success: boolean }> => {
  void event;
  return { success: true };
};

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
