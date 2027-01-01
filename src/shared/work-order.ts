import type { WorkItem } from './work';

// A native job stays in its launch turn. A new Codex child turn may reuse
// the job; a late wait/progress frame alone cannot start another attempt.
// MCP workers have their own journal and may resume on the same parent card.
export function staleNativeWork(previous: Partial<WorkItem>, next: Partial<WorkItem>) {
    if (previous.worker || previous.type !== 'subagent' || previous.turnId !== next.turnId) return false;
    if (previous.workAttempt !== next.workAttempt)
        return (previous.workAttempt ?? 0) > (next.workAttempt ?? 0);
    return (
        (previous.status === 'completed' ||
            previous.status === 'stopped' ||
            (previous.status === 'failed' && next.status === 'running')) &&
        previous.status !== next.status
    );
}
