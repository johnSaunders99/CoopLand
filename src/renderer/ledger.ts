import { ledger, tokenSum } from '../shared/ledger';
import { quotaMeter, type Quota } from '../shared/quota';
import type { CapabilityEvidence, Event, ProviderCapabilities } from '../shared/types';
export * from '../shared/ledger';

// Evidence for this thread, not a provider-wide promise. Ask again with a new
// clock on refresh; time-dependent account data never belongs in ledger's cache.
export function threadMeter(rows: Event[], quota?: Quota, model = '', now = Date.now()) {
    const { context, total, sessionCost, missing } = ledger(rows);
    const account = quotaMeter(quota, model, now);
    const evidence = (known: boolean): CapabilityEvidence =>
        known ? { state: 'available', source: 'provider-event' } : { state: 'unknown' };
    const capabilities: ProviderCapabilities = {
        context: evidence(context.used != null),
        usage: evidence(tokenSum(total) != null),
        cost: evidence(sessionCost != null || total.costUsd != null),
        limits: {
            state: account.limits.state,
            ...(account.limits.windows.length ? { source: 'provider-event' } : {}),
        },
    };
    return { context, total, missing, sessionCost, ...account, capabilities };
}
