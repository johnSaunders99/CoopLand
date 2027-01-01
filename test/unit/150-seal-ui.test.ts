import { act, createElement as h } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { AgentCatalog } from '../../src/renderer/agent-catalog';
import { dispatchLinks, taskViews } from '../../src/renderer/Sidebar';
import { TaskPage } from '../../src/renderer/task-page';
import { InboxPage } from '../../src/renderer/inbox';
import { tr } from '../../src/shared/i18n';
import { inboxNow } from '../../src/shared/task-result';
import { fresh } from '../../src/shared/tasks';
import type { Api, Snapshot } from '../../src/shared/types';
import { click, mount, roots, stubHost, type Host } from '../fixtures/renderer-host';
import { sample } from './150-final-sample';

afterEach(async () => {
    await act(async () => roots.splice(0).forEach(r => r.unmount()));
    vi.unstubAllGlobals();
});

const cls = (key: string) => (n: Host) => n.attrs.class?.split(' ').includes(key) ?? false;

test.each(['welcome-close', 'modes.enter'])(
    'welcome: %s keeps the starter islands without selecting an unavailable agent',
    async key => {
        const s = sample('round1');
        s.settings = defaults('zh-TW');
        s.settings.onboarded = false;
        const save = vi.fn(async () => {});
        const close = vi.fn();
        const api = {
            platform: 'win32',
            snapshot: async () => s,
            settings: save,
            agentCatalog: async () => ({
                claude: { state: 'missing' },
                codex: { state: 'missing' },
                dsh: { state: 'missing' },
                antigravity: { state: 'missing' },
            }),
        } as unknown as Api;
        stubHost(api);
        const host = await mount(h(AgentCatalog, { welcome: s, api, close }));
        const catalog = host.id('agent-catalog')!;
        const scroll = catalog.find(cls('catalog-scroll'))!;
        expect(scroll.find(cls('catalog-actions'))).toBeUndefined();
        expect(scroll.id('welcome-close')).toBeUndefined();
        expect(scroll.find(cls('catalog-help'))?.attrs.open).toBeUndefined();
        expect(scroll.id('agent-claude')?.find(cls('agent-command'))?.parentNode?.tagName).toBe('DETAILS');
        expect(catalog.find(cls('catalog-actions'))?.button('modes.enter')).toBeDefined();
        expect(save).not.toHaveBeenCalled();
        await click(key === 'welcome-close' ? host.id(key) : host.button(key));
        expect(close).toHaveBeenCalledOnce();
        expect(save).toHaveBeenCalledWith({ ...s.settings, onboarded: true });
    },
);

function pending() {
    const s = sample('round1');
    const task = s.state.tasks[0];
    task.autoDispatch = false;
    task.assignments.push(
        ...['BASE', 'PATH'].map(key => ({
            ...fresh('codex', key),
            title: 'Check ' + key,
            brief: 'Review ' + key,
            id: 'row-' + key,
            task: task.id,
            round: 2,
            attempts: [],
        })),
    );
    return s;
}

const noop = () => {};
const run = async (f: () => Promise<unknown>) => {
    await f();
};
const manual = (s: Snapshot) => dispatchLinks(s, taskViews(s, {}), inboxNow(s));
const renderBoard = (s: Snapshot) =>
    mount(
        h(TaskPage, {
            s,
            t: s.state.tasks[0],
            now: Date.now(),
            act: run,
            open: noop,
            leave: noop,
            answer: noop,
        }),
    );

test('both pending controls survive reopening and historic focus, only a chosen current assignment dispatches', async () => {
    const s = JSON.parse(JSON.stringify(pending())) as Snapshot;
    const task = s.state.tasks[0];
    const send = vi.fn(async () => {});
    stubHost({ snapshot: async () => s, task: send, files: async () => [] });
    const page = await renderBoard(s);
    const row = (key: string) => page.find(n => n.attrs['data-key'] === key);
    const check = () => {
        for (const key of ['BASE', 'PATH']) {
            const card = row(key)!;
            expect(card.button('task.dispatch')).toBeDefined();
            expect(card.attrs['data-dispatch']).toBe('true');
        }
        expect(page.find(cls('needs'))?.textContent).toContain('2');
    };
    check();
    expect(page.id('show-result')).toBeUndefined();
    expect(row('M')).toBeUndefined();
    await click(page.id('board-more'));
    check();
    expect(page.textContent.indexOf('Check PATH')).toBeLessThan(page.textContent.indexOf(tr('promote.edit')));
    await click(page.id('focus-round-1'));
    expect(row('M')).toBeDefined();
    expect(page.id('taskline')?.textContent).toContain('0/2');
    check();
    const pane = Object.assign(page.find(cls('taskpage'))!, { scrollTop: 400 });
    await click(page.id('focus-round-2'));
    expect(pane.scrollTop).toBe(0);
    expect(row('M')).toBeUndefined();
    check();
    expect(send).not.toHaveBeenCalled();
    await click(row('PATH')?.button('task.dispatch'));
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ op: 'action', task: task.id, assignment: 'row-PATH', action: 'dispatch' }),
    );
});

test('inbox contains real task links and does not create any receipt or repeat live requests', async () => {
    const s = pending();
    const task = s.state.tasks[0];
    const prior = structuredClone(s.inbox);
    const go = vi.fn();
    stubHost({});
    const links = manual(s);
    expect(links.map(v => v.assignment.key)).toEqual(['BASE', 'PATH']);
    const oldView = taskViews(s, { [task.id]: { through: 2, round: 1 } })(task);
    expect(oldView.scope.currentProgress).toContain('0/2');
    expect(oldView.scope.progress).toContain('1/1');
    const page = await mount(
        h(InboxPage, { s, go, act: run, now: Date.now(), focus: '', dispatches: links }),
    );
    expect(page.textContent).toContain('Check BASE');
    expect(page.textContent).toContain('Check PATH');
    expect(page.textContent).not.toContain(tr('inbox.noItems'));
    await click(page.button('inbox.openTask'));
    expect(go).toHaveBeenCalledWith({ type: 'task', id: task.id, evidence: true });
    expect(s.inbox).toEqual(prior);
    const active = {
        kind: 'approval',
        task: task.id,
        assignment: 'row-BASE',
        state: 'open',
    } as Snapshot['inbox'][number];
    expect(dispatchLinks(s, taskViews(s, {}), [active])).toEqual([links[1]]);
});

test('draft, scheduled, waiting and historical rows cannot be mistaken for a dispatch', () => {
    const s = pending(),
        task = s.state.tasks[0];
    const [, base, path] = task.assignments;
    path.dependsOn = ['BASE'];
    expect(manual(s).map(v => v.assignment.key)).toEqual(['BASE']);
    s.quotaHolds = [base.island];
    expect(manual(s)).toHaveLength(0);
    s.quotaHolds = [];
    s.loginBlocked = [base.island];
    expect(manual(s)).toHaveLength(0);
    s.loginBlocked = [];
    task.halted = { at: 1, stopped: [] };
    expect(manual(s)).toHaveLength(0);
    delete task.halted;
    task.autoDispatch = true;
    expect(manual(s)).toHaveLength(0);
    task.autoDispatch = false;
    task.phase = 'draft';
    expect(manual(s)).toHaveLength(0);
});
