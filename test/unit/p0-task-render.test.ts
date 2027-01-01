import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { TaskPage } from '../../src/renderer/task-page';
import { Timeline } from '../../src/renderer/timeline';
import { fresh, type Task } from '../../src/shared/tasks';
import type { Snapshot } from '../../src/shared/types';

test('seven rounds: hidden timeline builds no SVG and visible points share a date formatter', () => {
    const settings = defaults();
    const island = settings.islands[0].id;
    const t: Task = {
        id: 'board',
        project: 'p',
        title: 'Board',
        goal: 'Reports',
        createdAt: 1,
        phase: 'active',
        maxParallel: 4,
        autoDispatch: true,
        reportToCoordinator: false,
        assignments: [],
    };
    const s: Snapshot = {
        settings,
        state: { projects: [{ id: 'p', name: 'Project', path: 'X:/project' }], threads: [], tasks: [t] },
        inbox: [],
        logs: {},
        waits: {},
        minuteMs: 60000,
        models: {},
    };
    const samples = 36;
    for (let i = 0; i < 123; i++) {
        const id = 'a' + i;
        const thread = 'work' + i;
        const startedAt = 1 + i * 1000;
        t.assignments.push({
            ...fresh(island, id),
            id,
            title: id,
            task: t.id,
            round: i < 97 ? 1 + (i % 6) : 7,
            attempts: [
                { id, n: 1, thread, kind: 'dispatch', status: 'completed', turns: ['turn'], startedAt },
            ],
        });
        s.state.threads.push({
            id: thread,
            project: t.project,
            title: id,
            task: t.id,
            island,
            assignment: id,
            options: { effort: 'high', permission: 'ask', model: '' },
        });
        s.logs[thread] = Array.from({ length: samples }, (_, j) => ({
            threadId: thread,
            turnId: 'turn',
            seq: j + 1,
            at: startedAt + j,
            kind: 'usage',
            data: { scope: j === samples - 1 ? 'final' : 'live', output: j + 1 },
        }));
    }
    const props = { s, t, now: 125000, open: () => {} };
    const formats = vi.spyOn(Intl, 'DateTimeFormat');
    try {
        const closed = renderToStaticMarkup(
            createElement(TaskPage, { ...props, act: async () => {}, answer: () => {}, leave: () => {} }),
        );
        expect(closed).not.toContain('class="timeline"');
        expect(formats.mock.calls.length).toBeLessThan(10);
        formats.mockClear();
        const visible = renderToStaticMarkup(
            createElement(Timeline, { ...props, assignments: t.assignments.slice(-26) }),
        );
        expect(visible.match(/fill="transparent"/g)).toHaveLength(123 * samples);
        expect(visible.match(/class="lane-toggle"/g)).toHaveLength(26);
        expect(formats).toHaveBeenCalledTimes(1);
    } finally {
        formats.mockRestore();
    }
});
