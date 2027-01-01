import { capabilityAgent, lastKnownEfforts, modelEfforts, modelEntry } from './agents';
import type { CapabilityEvidence, Island, ModelList } from './types';

const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);

// OpenCode 2.x configOptions() reports both model and mode. Only treat
// this complete two-control shape as a model with no adjustable variants.
// Neither a bare model row, a toggle nor a malformed selector proves this.
export function openCodeNoVariants(reply: unknown, model: string): boolean {
    if (!record(reply) || !Array.isArray(reply.configOptions) || reply.configOptions.length !== 2)
        return false;
    const controls: unknown[] = reply.configOptions;
    const selected = (id: string) =>
        controls.some(
            c =>
                record(c) &&
                c.id === id &&
                c.category === id &&
                c.type === 'select' &&
                typeof c.currentValue === 'string' &&
                c.currentValue.trim() !== '' &&
                (id !== 'model' || c.currentValue === model) &&
                Array.isArray(c.options) &&
                c.options.some(
                    (item: unknown) =>
                        record(item) &&
                        (Array.isArray(item.options)
                            ? item.options.some(
                                  (child: unknown) => record(child) && child.value === c.currentValue,
                              )
                            : item.value === c.currentValue),
                ),
        );
    return selected('model') && selected('mode');
}

export function openCodeEvidence(
    evidence: CapabilityEvidence,
    version: string | undefined,
    complete: boolean,
): CapabilityEvidence {
    return complete &&
        /^v?2\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version ?? '') &&
        evidence.state === 'unknown' &&
        evidence.source === 'acp-config' &&
        !evidence.reason
        ? { ...evidence, state: 'unsupported' }
        : evidence;
}

// Filter the caller's island/session catalog, never choose a model for the user.
export function openCodeAlternatives(
    i: Pick<Island, 'provider' | 'preset'> & { model?: string },
    list: ModelList | undefined,
    model: string,
    includeHistory = false,
): ModelList {
    if (i.provider !== 'acp' || i.preset !== 'opencode' || !list?.length) return [];
    const current = modelEntry(i, list, model)?.model;
    return list.filter(
        row =>
            row.model !== current &&
            row.agentId === capabilityAgent(i) &&
            row.capabilities?.effort?.at !== undefined &&
            (includeHistory ? lastKnownEfforts(i, row) : modelEfforts(i, row)).some(
                value => value !== 'default',
            ),
    );
}
