import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { TaskAccess, accessChanges } from '../../src/renderer/task-access';
import { roundAccess } from '../../src/shared/task-access';
import { fresh, type Assignment, type Task } from '../../src/shared/tasks';
import { tr } from '../../src/shared/i18n';
import type { Snapshot } from '../../src/shared/types';

function fixture() {
    const settings = defaults('zh-TW');
    const native = settings.islands[0];
    const acp = { ...native, id: 'acp', provider: 'acp' as const };
    settings.islands.push(acp);
    const row = (key: string, permission: Assignment['permission'], island = native.id): Assignment => ({
        ...fresh(island, key),
        id: 'row-' + key,
        task: 't',
        permission,
        round: 4,
        attempts: [],
    });
    const stopped = row('02', 'ask');
    stopped.attempts.push({
        kind: 'continue',
        id: 'previous',
        startedAt: 1,
        status: 'stopped',
        n: 2,
        turns: ['second'],
        thread: 'thread',
    });
    const t: Task = {
        id: 't',
        project: 'p',
        title: 'Board',
        goal: 'Check',
        createdAt: 0,
        phase: 'active',
        autoDispatch: true,
        maxParallel: 3,
        reportToCoordinator: false,
        halted: { at: 4, stopped: [stopped.id] },
        assignments: [
            { ...row('older', 'ask'), round: 3 },
            row('01', 'full'),
            stopped,
            { ...row('03', 'full'), doneBy: 'auto' },
            row('04', 'full', acp.id),
            row('05', 'read'),
        ],
    };
    const s = {
        settings,
        state: {
            tasks: [t],
            threads: [
                {
                    id: 'thread',
                    project: t.project,
                    task: t.id,
                    assignment: stopped.id,
                    island: stopped.island,
                    options: { permission: 'ask', model: '', effort: 'high' },
                },
            ],
        },
    } as unknown as Snapshot;
    const run = vi.fn();
    const render = () => renderToStaticMarkup(createElement(TaskAccess, { s, t, run }));
    return { t, s, run, render, stopped };
}

test('current round exposes the single ask exception and separates native full from ACP Turbo', () => {
    const { t, render, run } = fixture();
    const html = render();
    expect(html).toContain(tr('chat.askEachTime') + ' × 1');
    expect(html).toContain('<b>02</b>');
    expect(html).not.toContain('older');
    expect(html).toContain(tr('chat.fullAccess') + ' × 2');
    expect(html).toContain(tr('models.turbo') + ' × 1');
    expect(html).toContain(tr('chat.readOnly') + ' × 1');
    expect(html).toContain('task-access-edit');
    delete t.halted;
    expect(render()).not.toContain('task-access-edit');
    expect(render()).toContain('task-access-summary');
    expect(run).not.toHaveBeenCalled();
});

test('preview includes only explicit changes; stopped assignments require a second opt-in', () => {
    const { s, t, stopped } = fixture();
    const { rows } = roundAccess(t, s);
    const all = new Set(t.assignments.map(a => a.id));
    expect(accessChanges(rows, all, true, '')).toEqual([]);
    expect(accessChanges(rows, new Set(), true, 'full')).toEqual([]);
    expect(accessChanges(rows, all, false, 'full')).toEqual([]);
    expect(accessChanges(rows, all, true, 'full').map(row => row.a.key)).toEqual(['02']);
    expect(accessChanges(rows, all, true, 'ask').map(row => row.a.key)).toEqual(['01', '04']);
    expect(stopped.permission).toBe('ask');
    expect(t.halted).toBeDefined();
});

test('an attempt replacement invalidates a review and removes the newly running row from eligibility', () => {
    const { s, t, stopped } = fixture();
    const before = roundAccess(t, s);
    stopped.attempts.push({ ...stopped.attempts[0], id: 'new', status: 'running', n: 3 });
    const after = roundAccess(t, s);
    expect(before.signature).not.toBe(after.signature);
    expect(accessChanges(after.rows, new Set([stopped.id]), true, 'full')).toEqual([]);
});
