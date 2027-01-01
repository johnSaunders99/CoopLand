import { agentFor } from '../../shared/agents';
import { tr } from '../../shared/i18n';
import type { ExternalRow, Island } from '../../shared/types';

export function provider(i: Pick<Island, 'preset' | 'provider'>) {
    const name = agentFor(i.preset || i.provider)?.name;
    return name ? tr(name) : i.provider === 'acp' ? 'ACP' : i.provider;
}
export const sourceName = (i: Island) => (i.name === provider(i) ? i.name : i.name + ' · ' + provider(i));
export const stamp = (value?: number) => (value ? tr('format.date', { value }) : tr('external.unknown'));
export const activity = (row: ExternalRow) =>
    tr(
        {
            idle: 'external.idle',
            unknown: 'external.uncertain',
            active: 'external.active_external',
            approval: 'external.approval',
            input: 'external.input',
        }[row.activity],
    );
export const modeName = (mode: 'resume' | 'fork' | 'handoff') =>
    tr(mode === 'fork' ? 'external.fork' : mode === 'resume' ? 'external.resume' : 'external.summary');
