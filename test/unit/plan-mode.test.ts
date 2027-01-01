import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { view } from '../../src/renderer/view';
import { AsyncQuestions, asyncReply } from '../../src/renderer/inbox';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Codex Plan mode with the fake app server: a read-only plan turn that asks, a plan card, then back to the chosen access.
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
const until = async (f: () => unknown, ms = 30000) => {
    const start = Date.now();
    while (!f()) {
        if (Date.now() - start > ms) throw Error('timeout: ' + f);
        await new Promise(r => setTimeout(r, 15));
    }
};
function setup() {
    const root = tempDir(path.resolve('.cache/test/plan-')),
        cwd = path.join(root, 'project');
    fs.mkdirSync(cwd);
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    const s = new Service(db, () => {});
    services.push(s);
    const project = s.project(cwd),
        codex = db.settings.islands.find(i => i.provider === 'codex')!,
        claude = db.settings.islands.find(i => i.provider === 'claude')!;
    const turns = () => {
        const f = path.join(root, 'fixture-codex-turns.jsonl');
        return fs.existsSync(f)
            ? fs
                  .readFileSync(f, 'utf8')
                  .trim()
                  .split('\n')
                  .map(l => JSON.parse(l))
            : [];
    };
    return { s, db, root, project, codex, claude, turns };
}
const ended = (s: Service, id: string, n: number) =>
    until(() => !s.active.has(id) && (s.db.logs[id] ?? []).filter(e => e.kind === 'turn.ended').length >= n);

test('non-blocking Codex questions with empty text accept choices and free text in the same turn', async () => {
    const { s, db, project, codex, turns } = setup();
    const t = s.thread(s.create(project, codex.id));
    const turn = s.send(t.id, '[[fake:async-question]]', t.options);
    const question = () => view(db.logs[t.id]).cards.find(c => c.d.questions)?.d;
    await until(() => question());
    const { questions, seq } = question()!;
    expect(s.active.get(t.id)!.inputs.size).toBe(0);
    expect(s.monitor.box.items.some(i => i.kind === 'question')).toBe(false);
    const html = renderToStaticMarkup(createElement(AsyncQuestions, { questions, send: async () => {} }));
    expect(html).toContain('Pick one');
    expect(html).toContain('Any notes?');
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
    expect(html.match(/<input/g)).toHaveLength(2);
    const reply = asyncReply(questions, { '1. Pick one': 'B', '2. Any notes?': '/clear' });
    expect(reply).toBe('1. B\n2. /clear');
    await expect(s.steer(t.id, turn, { text: reply, replyTo: seq + 1 })).rejects.toThrow();
    await s.steer(t.id, turn, { text: reply, replyTo: seq });
    await ended(s, t.id, 1);
    expect(question()!.answered).toBe(true);
    expect(turns()).toHaveLength(1);
    expect(db.logs[t.id].some(e => e.data.text === 'received ' + reply)).toBe(true);
    await expect(s.steer(t.id, turn, { text: reply, replyTo: seq })).rejects.toThrow();
});

test('Plan mode: listed by Codex, read-only, asks on the question card, proposes a plan, and the next turn leaves it once', async () => {
    const { s, db, project, codex, claude, turns } = setup();
    await s.refreshModels(codex.id, true);
    expect(s.index().codexModes?.[codex.id]).toEqual(['plan', 'default']);
    const t = s.thread(s.create(project, codex.id));
    s.send(t.id, '規劃一下 [[fake:plain]]', { ...t.options, permission: 'full', mode: 'plan' });
    await until(() =>
        s.monitor.box.items.some(i => i.thread === t.id && i.kind === 'question' && i.state === 'open'),
    );
    const asked = db.logs[t.id].find(e => e.kind === 'input.requested')!;
    expect(asked.data.questions).toEqual([
        {
            question: '要先改哪一塊？',
            header: '範圍',
            options: [
                { label: '介面', description: '先改畫面' },
                { label: '後端', description: '先改資料' },
            ],
            multiSelect: false,
        },
    ]);
    s.answer(t.id, asked.data.id, { '要先改哪一塊？': '後端' });
    await ended(s, t.id, 1);
    const plan = db.logs[t.id].filter(e => e.kind === 'plan');
    expect(plan).toHaveLength(1);
    expect(plan[0].data.text).toContain('先看後端的程式');
    expect(db.logs[t.id].find(e => e.kind === 'input.resolved')!.data).toMatchObject({
        answers: { '要先改哪一塊？': '後端' },
        by: 'user',
    });
    // Read-only even though full access was chosen; the mode carries the model and effort.
    expect(turns()[0]).toMatchObject({
        sandbox: 'readOnly',
        approvalPolicy: 'never',
        collaborationMode: { mode: 'plan', settings: { developer_instructions: null } },
    });
    expect(turns()[0].collaborationMode.settings.model).toBe(s.thread(t.id).options.model || 'gpt-6.2-astra');
    expect(s.thread(t.id).codexPlan).toBe(true);
    // "Go with this plan": the chosen access again, the default mode named once, then not at all.
    s.send(t.id, '照上面的計畫實作。 [[fake:plain]]', { ...t.options, permission: 'full', mode: undefined });
    await ended(s, t.id, 2);
    expect(turns()[1]).toMatchObject({
        sandbox: 'dangerFullAccess',
        approvalPolicy: 'never',
        collaborationMode: {
            mode: 'default',
            settings: { model: turns()[0].collaborationMode.settings.model },
        },
    });
    expect(s.thread(t.id).codexPlan).toBeUndefined();
    s.send(t.id, '再一次 [[fake:plain]]', { ...t.options, permission: 'ask', mode: undefined });
    await ended(s, t.id, 3);
    expect(turns()[2]).toMatchObject({ sandbox: 'workspaceWrite', collaborationMode: null });
    // Only Codex takes the plan mode.
    const c = s.thread(s.create(project, claude.id));
    expect(() => s.send(c.id, 'x', { ...c.options, mode: 'plan' })).toThrow();
}, 60000);

test('Plan mode: a secret question is never asked; an older Codex lists no modes', async () => {
    const { s, db, project, codex } = setup();
    const t = s.thread(s.create(project, codex.id));
    s.send(t.id, '規劃 [[fake:secret]]', { ...t.options, mode: 'plan' });
    await ended(s, t.id, 1);
    expect(db.logs[t.id].some(e => e.kind === 'input.requested')).toBe(false);
    expect(db.logs[t.id].find(e => e.kind === 'plan')!.data.text).toContain('（沒回答）');
    s.close();
    services.splice(0);
    vi.stubEnv('COOPLAND_FAKE_NO_PLAN', '1');
    const old = setup();
    await old.s.refreshModels(old.codex.id, true);
    expect(old.s.index().codexModes?.[old.codex.id]).toEqual([]);
    const u = old.s.thread(old.s.create(old.project, old.codex.id));
    // A plan turn there still runs read-only, without a mode Codex would not know.
    old.s.send(u.id, '規劃 [[fake:plain]]', { ...u.options, permission: 'full', mode: 'plan' });
    await ended(old.s, u.id, 1);
    expect(old.turns()[0]).toMatchObject({ sandbox: 'readOnly', collaborationMode: null });
}, 60000);
