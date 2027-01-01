import { msg } from '../shared/i18n';
import { usageTotal } from '../shared/group-chat';
import { acpChatNote } from './acp-chat-config';
import { withDiscussionFolder } from './discussion-folder';
import { runAcpChat } from './group-chat';
import { check, type Store } from './store';
import type { ProviderAdapter, Run } from './providers/types';

// A one-shot text discussion. The normal ACP adapter has access to the project and must
// never serve these transcripts, even when the same island is also doing regular work.
export class CouncilAcp implements ProviderAdapter {
    private live: { stop?: () => void } = {};
    constructor(private db: Store) {}
    async send(r: Run) {
        check(r.thread.council && r.options.permission === 'ask' && !r.images && !r.getMcp);
        const system = 'Discuss the supplied text only. ' + acpChatNote;
        const result = await withDiscussionFolder(
            this.db.root,
            this.db.state,
            r.island,
            system,
            (cwd, patch) => {
                return runAcpChat(
                    r.island,
                    {
                        system,
                        patch,
                        model: r.options.model,
                        effort: r.options.effort || '',
                    },
                    cwd,
                    r.text,
                    { tea: true, strict: true, live: this.live, beforePrompt: r.beforePrompt },
                );
            },
        );
        if (r.n.ended) return;
        if (r.cancel) return r.n.end('interrupted');
        if (result.selection) r.n.emit('model', { ...result.selection, source: 'acp-selection' });
        const { usage, text, limit, modelUnavailable, error } = result;
        if (usage.estimated) r.n.inputEstimate = usage.input;
        else if (usageTotal(usage)) {
            const { input, cacheRead, cacheWrite, output } = usage;
            for (const k of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) r.n.known.add(k);
            r.n.set({ input, cacheRead, cacheWrite, output, reasoning: 0 });
        }
        if (limit) return r.n.end('limit');
        if (result.choiceFailure) return r.n.end('failed', result.choiceFailure, 'model');
        if (error || modelUnavailable || !text.trim()) {
            const reason = modelUnavailable
                ? 'tea.model'
                : error?.startsWith('tool:')
                  ? 'tea.tool'
                  : 'provider.providerReportedAFailure';
            return r.n.end('failed', msg(reason), 'protocol');
        }
        r.n.emit('message.done', { id: r.localTurn, role: 'assistant', text });
        r.n.end('completed');
    }
    async stop(r: Run) {
        r.cancel = true;
        this.close();
        r.n.end('interrupted');
    }
    close() {
        this.live.stop?.();
    }
}
