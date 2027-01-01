import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { ApprovalButtons, WorkerCommandStatus } from '../../src/renderer/allow-commands';
import { ThreadList, threadTree } from '../../src/renderer/thread-tree';
import { WorkCard, Working } from '../../src/renderer/work';
import { WorkRow } from '../../src/renderer/work-panel';
import { setLanguage, tr } from '../../src/shared/i18n';
import { fresh } from '../../src/shared/tasks';
import type { Snapshot, Thread } from '../../src/shared/types';
import type { WorkItem } from '../../src/shared/work';

function setup() {
    setLanguage('zh-TW');
    const settings = defaults(),
        parent: Thread = {
            id: 'p',
            title: 'Parent',
            project: 'project',
            island: settings.islands[1].id,
            options: { permission: 'ask', effort: '', model: '' },
        },
        child: Thread = {
            ...parent,
            id: 'c',
            title: 'Child',
            island: settings.islands[0].id,
            workerAccess: 'ask',
            delegatedFrom: { thread: 'p', turn: 'parent-turn', depth: 1 },
        },
        w: WorkItem = {
            id: child.id,
            worker: child.id,
            title: child.title,
            type: 'subagent',
            turnId: 'parent-turn',
            origin: child.id,
            background: true,
            startedAt: 1,
            status: 'running',
        },
        s: Snapshot = {
            settings,
            state: { threads: [child, parent], projects: [], tasks: [] },
            models: {},
            logs: { c: [], p: [] },
            work: { p: [w] },
            inbox: [],
            minuteMs: 60000,
            waits: {},
        };
    return { s, parent, child, w };
}
const run = () => {};
test('shared approval choices follow the request, not the provider; no session placeholder or unavailable grant', () => {
    const { s, child, parent } = setup();
    const buttons = (data: Record<string, unknown>, thread = child.id, floating = false) =>
        renderToStaticMarkup(
            createElement(ApprovalButtons, { s, thread, run, floating, data: { id: '1', ...data } }),
        );
    const command = { command: 'yes', session: false };
    const html = buttons(command);
    expect(html).toContain(tr('inbox.allow'));
    expect(html).toContain(tr('inbox.deny'));
    expect(html).not.toContain(tr('inbox.allowForThread'));
    expect(html).not.toContain('disabled');
    expect(html).toContain(tr('allow.workerButton'));
    expect(html).toContain(tr('allow.workerHint'));
    expect(buttons({})).not.toContain(tr('allow.workerButton'));
    expect(buttons({ session: true })).toContain(tr('inbox.allowForThread'));
    const pair = buttons({ session: true, collabTarget: 'island' });
    expect(pair).toContain(tr('collab.always'));
    expect(pair).not.toContain(tr('inbox.allowForThread'));
    const unavailable = buttons({ ...command, allowUnavailable: 'yes' });
    expect(unavailable).toContain('<button class="primary" disabled="">' + tr('inbox.allow') + '</button>');
    expect(unavailable).not.toContain(tr('allow.workerButton'));
    expect(buttons(command, parent.id)).not.toContain(tr('allow.workerButton'));
    expect(buttons(command, child.id, true)).not.toContain(tr('allow.workerButton'));
    child.workerAccess = 'read';
    expect(buttons(command)).not.toContain(tr('allow.workerButton'));
    child.workerAccess = 'ask';
    child.allowCommands = true;
    expect(buttons(command)).not.toContain(tr('allow.workerButton'));
    const status = renderToStaticMarkup(createElement(WorkerCommandStatus, { thread: child, run }));
    expect(status).toContain(tr('allow.workerOn'));
    expect(status).toContain(tr('inbox.stop'));
});
test('a delegated assignment offers its attempt grant, never a thread grant even when the attempt ends', () => {
    const { s, parent, child } = setup();
    parent.task = 'task';
    parent.assignment = 'a';
    s.state.tasks.push({
        id: 'task',
        project: parent.project,
        title: 'Task',
        goal: 'Goal',
        autoDispatch: true,
        reportToCoordinator: false,
        maxParallel: 1,
        phase: 'active',
        createdAt: 1,
        assignments: [
            {
                ...fresh(parent.island, 'A'),
                id: 'a',
                task: 'task',
                permission: 'ask',
                attempts: [
                    {
                        id: 'r',
                        kind: 'dispatch',
                        n: 1,
                        thread: parent.id,
                        turns: [],
                        startedAt: 1,
                        status: 'running',
                    },
                ],
            },
        ],
    });
    const html = () =>
        renderToStaticMarkup(
            createElement(ApprovalButtons, { s, thread: child.id, run, data: { id: '1', command: 'yes' } }),
        );
    expect(html()).toContain('data-testid="allow-commands"');
    expect(html()).not.toContain('allow-worker-commands');
    const a = s.state.tasks[0].assignments[0];
    a.allowCommands = 'r';
    expect(html()).not.toContain('allow-commands');
    a.attempts[0].status = 'completed';
    expect(html()).not.toContain('allow-worker-commands');
});
test('parent work rows show all open worker approvals, the file preview and the grant stop control', () => {
    const { s, w, parent, child } = setup();
    const row = () =>
        renderToStaticMarkup(
            createElement(WorkRow, {
                s,
                w,
                thread: parent,
                provider: 'claude',
                now: 5,
                open: run,
                openWorker: run,
            }),
        );
    for (const [n, detail] of ['npm test', 'src/a.ts', 'Closed'].entries()) {
        const id = String(n);
        s.inbox.push({
            key: id,
            id,
            kind: 'approval',
            state: n === 2 ? 'closed' : 'open',
            title: child.title,
            thread: child.id,
            request: id,
            turn: 'turn',
            at: 1,
            detail,
        });
        s.logs.c.push({
            kind: 'approval.requested',
            seq: n + 1,
            at: 1,
            turnId: 'turn',
            threadId: child.id,
            data: {
                id,
                title: detail,
                ...(n === 0
                    ? { command: 'yes', session: false }
                    : {
                          session: true,
                          preview: {
                              files: [{ path: detail, kind: 'add', lines: [{ t: '+', s: 'new line' }] }],
                          },
                      }),
            },
        });
    }
    const html = row();
    expect(html).toContain(tr('collab.ask'));
    expect(html).toContain('npm test');
    expect(html).toContain('src/a.ts');
    expect(html).toContain('+new line');
    expect(html).not.toContain('Closed');
    expect(html.split('class="approval waiting"')).toHaveLength(3);
    expect(html.split(tr('inbox.allowForThread'))).toHaveLength(2);
    expect(html.split('allow-worker-commands')).toHaveLength(2);
    expect(renderToStaticMarkup(createElement(Working, { s, t: parent, now: 5 }))).toContain(
        tr('task.awaitingApproval'),
    );
    const expanded = renderToStaticMarkup(
        createElement(WorkCard, {
            s,
            w: { ...w, status: 'completed' },
            thread: parent.id,
            now: 5,
            provider: 'claude',
            openWorker: run,
            children: null,
        }),
    );
    expect(expanded).toMatch(/<details [^>]*open=""/);
    expect(expanded).toContain('+new line');
    child.allowCommands = true;
    s.inbox = [];
    expect(row()).toContain(tr('allow.workerOn'));
    expect(row()).not.toContain('class="approval waiting"');
});
test('sidebar groups nested workers under visible task parents, opens active and selected paths, and promotes orphans', () => {
    const { s, parent, child } = setup();
    const leaf: Thread = {
        ...child,
        id: 'leaf',
        title: 'Leaf',
        delegatedFrom: { thread: child.id, turn: 'turn', depth: 2 },
    };
    s.state.threads.unshift(leaf);
    parent.task = 'task';
    const tree = (selected = '') => threadTree(s, 'project', selected, 5);
    const render = (selected = '') =>
        renderToStaticMarkup(
            createElement(ThreadList, { nodes: tree(selected), render: n => n.thread.title }),
        );
    expect(tree().map(n => n.thread.task)).toEqual(['task']);
    expect(render()).not.toContain('Leaf');
    expect(render('leaf')).toMatch(/Parent.*Child.*Leaf/);
    s.logs.leaf = [{ kind: 'turn.started', seq: 1, threadId: 'leaf', turnId: 't', at: 1, data: {} }];
    expect(render()).toMatch(/Parent.*Child.*Leaf/);
    s.logs.leaf = [];
    s.inbox.push({
        key: 'a',
        id: 'a',
        kind: 'approval',
        state: 'open',
        title: leaf.title,
        thread: 'leaf',
        at: 1,
        detail: 'npm test',
    });
    expect(render()).toMatch(/Parent.*Child.*Leaf/);
    parent.archivedAt = 2;
    expect(tree().map(n => n.thread.id)).toEqual(['c']);
    s.state.threads = [leaf, child];
    expect(tree().map(n => n.thread.id)).toEqual(['c']);
    expect(render()).toMatch(/Child.*Leaf/);
});

test('sidebar keeps selected or active sibling workers visible and collapses settled siblings under previous workers', () => {
    const { s, parent, child } = setup();
    const settled = Array.from({ length: 12 }, (_, i): Thread => ({
        ...child,
        id: 'old-' + i,
        title: 'Settled ' + i,
        delegatedFrom: { thread: parent.id, turn: 'parent-turn', depth: 1 },
    }));
    s.state.threads = [child, ...settled, parent];
    s.logs.c = [{ kind: 'turn.started', seq: 1, threadId: child.id, turnId: 't', at: 1, data: {} }];
    const activeHtml = renderToStaticMarkup(
        createElement(ThreadList, { nodes: threadTree(s, 'project', '', 5), render: n => n.thread.title }),
    );
    expect(activeHtml).toContain('Child');
    expect(activeHtml).toContain(tr('collab.previousWorkers', { n: 12 }));
    expect(activeHtml).not.toContain('Settled 0');

    // Selecting one historical child keeps only that path visible and folds the other 12 settled siblings.
    s.logs.c = [];
    const selectedHtml = renderToStaticMarkup(
        createElement(ThreadList, {
            nodes: threadTree(s, 'project', 'old-3', 5),
            render: n => n.thread.title,
        }),
    );
    expect(selectedHtml).toContain('Settled 3');
    expect(selectedHtml).toContain(tr('collab.previousWorkers', { n: 12 }));
    expect(selectedHtml).not.toContain('Settled 0');
    expect(selectedHtml).not.toContain('Child');
});
