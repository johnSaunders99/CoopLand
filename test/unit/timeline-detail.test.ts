import { expect, test } from 'vitest';
import { timelineDetail, mergeMarks, viewport } from '../../src/shared/timeline-detail';
import type { Event } from '../../src/shared/types';
const log: Event[] = [];
function e(kind: Event['kind'], at: number, data: Event['data'] = {}, turnId = 'x') {
    log.push({ seq: log.length + 1, at, threadId: 't', turnId, kind, data });
}
e('turn.started', 0);
e('context', 10);
e('call', 10);
e('tool.started', 20, { id: 'a', type: 'agent', target: 'read file' });
e('tool.started', 30, { id: 'b' });
e('tool.started', 40, { id: 'read', parent: 'a' });
e('call', 40, { parent: 'a' });
e('tool.done', 50, { id: 'a' });
e('tool.started', 51, { id: 'c' });
e('approval.requested', 90, { id: '1' });
e('approval.resolved', 15089, { id: '1' });
e('turn.ended', 30089, { status: 'completed' });
e('checkpoint', 80000);
e('turn.started', 90000, {}, 'old');
e('context', 90001, {}, 'old');
const runs = [
    { thread: 't', turns: ['x'] },
    { thread: 't', turns: ['old', 'x'] },
];
test('turn-local call fallback, nested tools, open ends, overlap packing and exact 15 s pauses', () => {
    const d = timelineDetail({ t: log }, runs, new Set());
    expect(d.turns.map(t => t.id)).toEqual(['x', 'old']);
    expect(d.turns[1].end).toBe(Infinity);
    expect(d.main.calls).toEqual([10, 90001]);
    expect(d.agents[0].calls).toEqual([40]);
    expect(d.main.tools.map(t => [t.data.id, t.row, t.end])).toEqual([
        ['a', 0, 50],
        ['b', 1, 30089],
        ['c', 0, 30089],
    ]);
    expect(d.agents[0].tools[0]).toMatchObject({ row: 0, end: 30089, start: 40 });
    expect(d.approvals).toEqual([{ start: 90, end: 15089 }]);
    expect(d.pauses).toEqual([{ start: 15089, end: 30089 }]);
    expect(timelineDetail({ t: log }, runs, new Set(['t'])).main.calls).toEqual([10]);
});
test('calls merge per visible pixel, panning and zoom clamp to both boundaries', () => {
    const full = { start: 0, end: 100000 };
    expect(mergeMarks([-1, 50, 51, 1000, 100000, 100001], full, 100)).toEqual([
        { x: 0, n: 2 },
        { x: 1, n: 1 },
        { x: 99, n: 1 },
    ]);
    expect(viewport(full, 400, 1000, 999999)).toEqual(full);
    expect(viewport(full, 400, 99999, 10)).toEqual({ start: 90000, end: 100000 });
    expect(viewport(full, 400, -9999, 10)).toEqual({ start: 0, end: 10000 });
    expect(viewport({ start: 0, end: 200 }, 400, 10, 1)).toEqual({ start: 0, end: 200 });
});

test('multiple threads use event time even if later work was registered first', () => {
    const later = log.map(e => ({ ...e, threadId: 'later', at: e.at + 50000 }));
    const detail = timelineDetail({ t: log, later }, [{ thread: 'later', turns: ['x'] }, ...runs], new Set());
    expect(detail.turns.map(x => x.start)).toEqual([0, 50000, 90000]);
    expect(detail.main.calls).toEqual([10, 50010, 90001]);
    expect(detail.approvals.map(x => x.start)).toEqual([90, 50090]);
    expect(detail.pauses.map(x => x.start)).toEqual([15089, 65089]);
    expect(detail.agents.map(x => x.calls)).toEqual([[40], [50040]]);
});
