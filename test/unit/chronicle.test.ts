import { expect, test } from 'vitest';
import { chronicle } from '../../src/shared/chronicle';
import type { TurnRow } from '../../src/shared/history';

// 1.5.0 work chronicle: one local day, derived from turn rows and event logs, with no model call and nothing stored.
const day = new Date(2026, 11, 3).getTime(),
    at = (h: number, m = 0) => new Date(2026, 11, 3, h, m).getTime();
const row = (thread: string, start: number, end: number, status = 'completed', input = 100): TurnRow =>
    ({
        thread,
        turn: thread + start,
        island: 'i',
        provider: 'codex',
        model: 'm',
        effort: 'high',
        kind: 'chat',
        project: 'p',
        startedAt: start,
        endedAt: end,
        status,
        counts: { input },
        unreported: false,
    }) as TurnRow;
test('a day counts its ended turns, files, finished assignments, workers and the longest turn', () => {
    const rows = [
        row('a', at(9), at(9, 30)),
        row('a', at(13), at(15), 'failed'),
        row('w', at(10), at(10, 5), 'limit', 50),
        row('a', at(9) - 86400000, at(10) - 86400000),
    ];
    const s: any = {
        logs: {
            a: [
                {
                    at: at(9, 5),
                    kind: 'tool.started',
                    data: { type: 'fileChange', relativePaths: ['src/a.ts', 'src/b.ts'] },
                },
                {
                    at: at(14),
                    kind: 'tool.started',
                    data: { type: 'fileChange', relativePaths: ['src/a.ts'] },
                },
                {
                    at: at(9) - 86400000,
                    kind: 'tool.started',
                    data: { type: 'fileChange', relativePaths: ['old.ts'] },
                },
            ],
            w: [{ at: at(10), kind: 'turn.started', data: {} }],
        },
        state: {
            threads: [{ id: 'a' }, { id: 'w', delegatedFrom: { thread: 'a' } }],
            tasks: [
                {
                    assignments: [
                        { id: 'x', attempts: [{ thread: 'a', status: 'completed', endedAt: at(9, 30) }] },
                        {
                            id: 'y',
                            attempts: [{ thread: 'a', status: 'completed', endedAt: at(9) - 86400000 }],
                        },
                    ],
                },
            ],
        },
    };
    const c = chronicle(s, rows, day + 5 * 3600000);
    expect(c).toEqual({
        turns: 3,
        completed: 1,
        failed: 1,
        limit: 1,
        tokens: 250,
        assignments: 1,
        files: 2,
        workers: 1,
        relays: 0,
        longest: { thread: 'a', ms: 2 * 3600000 },
        first: at(9),
        last: at(15),
    });
    expect(chronicle(s, rows, day + 86400000)).toEqual({
        turns: 0,
        completed: 0,
        failed: 0,
        limit: 0,
        tokens: 0,
        assignments: 0,
        files: 0,
        workers: 0,
        relays: 0,
    });
});
