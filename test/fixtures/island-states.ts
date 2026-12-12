import { Activity } from '../../src/shared/activity';
import { fields } from '../../src/shared/i18n';
import { fresh, type Task } from '../../src/shared/tasks';
import type { Snapshot, Thread, Event } from '../../src/shared/types';

// Renderer contract samples, not recordings of a CLI. Reuse in the desktop replay.
export const states = [
    ['idle', 'idle', ''],
    ['thinking', 'think', '…'],
    ['command', 'test', ''],
    ['slow-command', 'test', '⧗'],
    ['test', 'test', ''],
    ['editing', 'type', ''],
    ['reading', 'think', ''],
    ['searching', 'think', ''],
    ['web', 'think', ''],
    ['replying', 'type', ''],
    ['approval', 'wave', '!'],
    ['question', 'wave', '?'],
    ['quiet', 'think', '…'],
    ['stuck', 'confused', '!'],
    ['loop', 'confused', '!'],
    ['missing', 'confused', '!'],
    ['failed', 'confused', '×'],
    ['limit', 'sleep', 'z'],
    ['done', 'cheer', ''],
    ['long-complete', 'cheer', ''],
    ['idle-sleep', 'sleep', ''],
] as const;
export function sampleState(name: string, base: Snapshot, th: Thread, now: number, offset = 0): Snapshot {
    const s = structuredClone(base),
        turnId = 'demo-' + name,
        rows: Event[] = [],
        activity = new Activity();
    s.logs[th.id] = rows;
    function event(kind: Event['kind'], data: Event['data'], age = 0) {
        const at = now - age,
            add = (kind: Event['kind'], data: Event['data']) =>
                rows.push({ seq: offset + rows.length + 1, at, kind, data, turnId, threadId: th.id });
        add(kind, data);
        add('activity', fields('label', activity.apply(kind, data)));
    }
    const age =
        name === 'idle-sleep' || name === 'long-complete'
            ? 610000
            : name === 'stuck'
              ? 500000
              : name === 'quiet'
                ? 61000
                : name === 'slow-command'
                  ? 31000
                  : 50;
    event('turn.started', {}, age + 10);
    const tools: Record<string, [string, string]> = {
        command: ['command', 'node --version'],
        'slow-command': ['command', 'node --version'],
        test: ['command', 'npm test'],
        editing: ['fileChange', 'src/app.ts'],
        reading: ['read', 'README.md'],
        searching: ['search', 'parse'],
        web: ['web', 'docs'],
    };
    if (tools[name]) {
        const [type, target] = tools[name];
        event('tool.started', { id: 'tool', type, target, title: target }, age);
    }
    if (name === 'thinking') event('reasoning.delta', { text: '…' });
    if (name === 'replying') event('message.delta', { role: 'assistant', text: 'OK' });
    if (name === 'approval') event('approval.requested', { id: 'req', title: 'npm test' });
    if (name === 'question')
        event('input.requested', {
            id: 'req',
            questions: [{ header: 'A / B', question: 'A / B?', options: [], multiSelect: false }],
        });
    if (name === 'loop')
        for (let n = 0; n < 3; n++)
            event('tool.done', { type: 'command', id: 'repeat' + n, target: 'npm test', exitCode: 1 });
    if (name === 'failed') event('error', { category: 'crash', message: 'exit', willRetry: false });
    if (name === 'limit')
        s.quota = {
            [th.island]: {
                island: th.island,
                provider: 'codex',
                source: 'turn-limit',
                observedAt: now,
                allowed: false,
                rejectedReset: now + 420000,
                windows: [],
            },
        };
    const ends: Record<string, string> = {
        idle: 'interrupted',
        'idle-sleep': 'interrupted',
        done: 'completed',
        'long-complete': 'completed',
        missing: 'completed',
        failed: 'failed',
        limit: 'limit',
    };
    if (ends[name]) event('turn.ended', { status: ends[name] }, name === 'idle-sleep' ? age : 0);
    if (name === 'missing') {
        const a = {
            ...fresh(th.island),
            id: 'work',
            task: 'sample',
            title: 'Build',
            attempts: [
                {
                    id: 'attempt',
                    n: 1,
                    thread: th.id,
                    kind: 'dispatch' as const,
                    startedAt: now - 100,
                    turns: [turnId],
                    status: 'missing' as const,
                },
            ],
        };
        const task: Task = {
            id: 'sample',
            project: th.project,
            title: 'Build',
            goal: 'Check report',
            autoDispatch: false,
            reportToCoordinator: false,
            maxParallel: 1,
            phase: 'active',
            createdAt: now - 100,
            assignments: [a],
        };
        s.state.tasks = [task];
    }
    return s;
}
