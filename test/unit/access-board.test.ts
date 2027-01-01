import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { AssignmentEditor, TaskPage } from '../../src/renderer/task-page';
import { tr } from '../../src/shared/i18n';
import { fresh, startedAssignments, type Assignment, type Task } from '../../src/shared/tasks';
import type { Permission, Snapshot } from '../../src/shared/types';

function board() {
    const settings = defaults('zh-TW');
    const [codex, claude] = settings.islands;
    settings.islands.push({ ...codex, id: 'acp', provider: 'acp', name: 'ACP' });
    const row = (key: string, island: string, permission: Permission): Assignment => ({
        ...fresh(island, key),
        key,
        id: 'a' + key,
        task: 't',
        title: 'Work ' + key,
        permission,
        attempts: [],
    });
    const stopped = row('02', codex.id, 'ask');
    stopped.attempts.push({
        id: 'attempt',
        n: 1,
        kind: 'dispatch',
        thread: 'chat',
        startedAt: 10,
        endedAt: 20,
        status: 'stopped',
        turns: [],
    });
    const t: Task = {
        id: 't',
        title: 'Task',
        goal: 'Check',
        project: 'p',
        createdAt: 1,
        phase: 'active',
        autoDispatch: true,
        maxParallel: 2,
        reportToCoordinator: false,
        assignments: [
            stopped,
            row('04', codex.id, 'full'),
            row('05', 'acp', 'full'),
            row('06', claude.id, 'read'),
        ],
        halted: { at: 20, stopped: [stopped.id] },
    };
    const s: Snapshot = {
        settings,
        logs: {},
        inbox: [],
        minuteMs: 60000,
        waits: {},
        models: {},
        state: {
            projects: [{ id: 'p', name: 'Project', path: '/project' }],
            tasks: [t],
            threads: [
                {
                    id: 'chat',
                    title: stopped.title,
                    task: t.id,
                    assignment: stopped.id,
                    island: codex.id,
                    project: t.project,
                    options: { permission: 'ask', effort: 'high', model: '' },
                },
            ],
        },
    };
    const render = () =>
        renderToStaticMarkup(
            createElement(TaskPage, {
                initialEvidence: true,
                t,
                s,
                now: 50,
                open: () => {},
                leave: () => {},
                answer: () => {},
                act: async () => {},
            }),
        );
    return { s, t, stopped, render };
}

const card = (html: string, key: string) => html.split('data-key="' + key + '"')[1].split('</article>')[0];

test('stopped ask is never blank among full, Turbo and read-only cards', () => {
    const html = board().render();
    expect(card(html, '02')).toContain(tr('chat.askEachTime'));
    expect(card(html, '02')).not.toContain('work-access-override');
    expect(card(html, '04')).toContain(tr('chat.fullAccess'));
    expect(card(html, '05')).toContain(tr('models.turbo'));
    expect(card(html, '06')).toContain(tr('chat.readOnly'));
});

test('a chat override is separate from the permission used by board continuation', () => {
    const { s, stopped, render } = board();
    s.state.threads[0].options.permission = 'full';
    const html = card(render(), '02').split('work-access-override')[1].split('</div>')[0];
    const [assignment, chat] = html.split(tr('taskAccess.thread'));
    expect(assignment).toContain(tr('task.assignment'));
    expect(assignment).toContain(tr('chat.askEachTime'));
    expect(chat).toContain(tr('chat.fullAccess'));
    expect(stopped.permission).toBe('ask');
});

test('editing discloses pending-only scope and the collapsed stopped assignment still identifies ask', () => {
    const { t, s } = board();
    const html = renderToStaticMarkup(
        createElement(AssignmentEditor, {
            t,
            s,
            xs: t.assignments,
            started: startedAssignments(t),
            issues: new Map(),
            set: () => {},
        }),
    );
    const [editor, history] = html.split('class="draft-history"');
    expect(editor).toContain(tr('taskAccess.pendingOnly'));
    expect(editor).not.toContain('data-testid="access-reset"');
    const summary = history.split('data-key="02"><summary>')[1].split('</summary>')[0];
    expect(summary).toContain(tr('chat.askEachTime'));
    expect(history).not.toContain('<select');
});
