import { acpEffort } from '../fixtures/effort-catalog';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { chatEffort } from '../../src/main/group-chat';
import { claudeModels } from '../../src/main/model-probe';
import { Wire } from '../../src/main/providers/wire';
import { Service } from '../../src/main/service';
import { Store, defaults, validOptions, validSettings } from '../../src/main/store';
import { ModelFields } from '../../src/renderer/model-fields';
import { RelayForm } from '../../src/renderer/quota';
import { StatsPage } from '../../src/renderer/stats';
import { TaskPage } from '../../src/renderer/task-page';
import { effortChoices } from '../../src/shared/agents';
import { forecast, history, prediction } from '../../src/shared/history';
import { effortLabel, languages, setLanguage, t, tr } from '../../src/shared/i18n';
import { fresh, parsePlan, planChoices, validate } from '../../src/shared/tasks';
import type { Island, ModelList } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const astra = 'gpt-6.3-astra',
    other = 'fixture-small',
    future = 'deep_v2-long';
const catalog = (): ModelList => [
    { model: other, efforts: ['low', 'high'], default: false },
    { model: astra, efforts: ['high', 'persistent', future], default: true },
    {
        model: 'no-thinking',
        efforts: [],
        default: false,
        capabilities: { effort: { state: 'unsupported', source: 'codex-model-list' } },
    },
];
const options = (model = astra, effort = 'persistent') => ({ model, effort, permission: 'ask' as const });
const row = (i: Island, model = astra, effort = 'persistent') => ({
    ...fresh(i.id),
    title: 'Review',
    brief: 'Check [[fake:plain]]',
    ...options(model, effort),
});
const idle = { async send() {}, async stop() {}, close() {} };
let service: Service;
function setup() {
    const root = tempDir(path.resolve('.cache/test/effort-dynamic-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const s = (service = new Service(db, () => {}));
    const [codex, claude] = db.settings.islands;
    const project = s.project(root);
    s.hooks.models(codex.id, catalog());
    return { s, db, root, codex, claude, project };
}
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

test('Astra: model/list → coordinator JSON → approval → dispatch → fake Codex turn/start', async () => {
    const { s, codex, project, root } = setup();
    // Substitute only discovery. The real adapter and the fake child handle the turn over stdio.
    const rpc = Wire.prototype.rpc;
    vi.spyOn(Wire.prototype, 'rpc').mockImplementation(function (this: Wire, ...args) {
        if (args[1] !== 'model/list') return rpc.apply(this, args);
        return Promise.resolve({
            data: catalog().map(m => ({
                model: m.model,
                isDefault: m.default,
                supportedReasoningEfforts: !m.efforts.length
                    ? []
                    : [...m.efforts, 'bad|level'].map(reasoningEffort => ({
                          reasoningEffort,
                      })),
            })),
        });
    });
    s.models[codex.id] = [];
    await s.refreshModels(codex.id, true);
    expect(s.models[codex.id]).toEqual(catalog());
    s.pool.set(codex.id, idle);
    const task = s.tasks.command({
        op: 'create',
        island: codex.id,
        project,
        title: 'Round',
        goal: 'Check',
    }) as string;
    const state = s.tasks.task(task);
    state.autoDispatch = state.reportToCoordinator = false;
    s.tasks.command({ op: 'plan', task });
    const plan = s.active.get(state.coordinator!.thread!)!;
    expect(plan.text).toContain('permission=read|ask|full · effort=high|persistent|' + future);
    expect(plan.text).toContain('"' + astra + '" (effort=high|persistent|' + future + ')');
    expect(plan.text).toContain('"' + other + '" (effort=low|high)');
    expect(plan.text).not.toContain('bad|level');
    const assignment = row(codex);
    plan.n.emit('message.done', {
        id: 'plan',
        role: 'assistant',
        text: '```json\n' + JSON.stringify({ assignments: [assignment] }) + '\n```',
    });
    plan.n.end('completed');
    expect(state.draft?.problems).toEqual([]);
    expect(state.draft?.assignments).toEqual([assignment]);
    s.tasks.command({ op: 'approve', task });
    expect(state.assignments[0]).toMatchObject(assignment);
    s.pool.delete(codex.id);
    const thread = s.tasks.launch(state, state.assignments[0], 'dispatch');
    await vi.waitFor(() => expect(s.active.has(thread)).toBe(false), { timeout: 10000 });
    const turns = () =>
        fs
            .readFileSync(path.join(root, 'fixture-codex-turns.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .map(l => JSON.parse(l));
    expect(turns()[0]).toMatchObject({ model: astra, effort: 'persistent' });
    expect(history(s.snapshot()).find(r => r.thread === thread)).toMatchObject({
        effort: 'persistent',
        status: 'completed',
    });
    const chat = s.create(project, codex.id, options());
    s.send(chat, 'Plan [[fake:plain]]', { ...options(astra, future), mode: 'plan' });
    await vi.waitFor(() => expect(turns()).toHaveLength(2), { timeout: 10000 });
    expect(turns()[1]).toMatchObject({
        effort: future,
        collaborationMode: { settings: { model: astra, reasoning_effort: future } },
    });
});

test('explicit model wins over island and CLI defaults; no cross-model or cross-island grants', () => {
    const { s, db, codex, claude, project } = setup();
    const check = (i: Island, model: string, effort: string) => {
        const a = row(i, model, effort);
        return validate([a], db.settings.islands, [], undefined, s.models);
    };
    expect(check(codex, '', 'persistent')).toEqual([]);
    expect(check(codex, other, 'persistent')).toHaveLength(1);
    expect(check(codex, 'no-thinking', 'high')).toHaveLength(1);
    expect(check(codex, 'no-thinking', '')).toEqual([]);
    expect(check(codex, astra, 'low')).toHaveLength(1);
    expect(check(claude, astra, 'persistent')).toHaveLength(1);
    codex.model = other;
    expect(check(codex, '', 'persistent')).toHaveLength(1);
    expect(check(codex, astra, future)).toEqual([]);
    const id = s.create(project, codex.id);
    for (const model of [other, '', 'unknown', 'no-thinking']) {
        expect(() => s.create(project, codex.id, options(model))).toThrow();
        expect(() => s.send(id, 'Check', options(model))).toThrow();
    }
    expect(s.active.size).toBe(0);
    expect(db.state.threads).toHaveLength(1);
});

test('draft approval rechecks the catalog and later edits do not invalidate immutable history', () => {
    const { s, project, codex } = setup();
    s.pool.set(codex.id, idle);
    const task = s.tasks.command({ op: 'create', project, title: 'Test', goal: 'Check' }) as string;
    const state = s.tasks.task(task);
    state.autoDispatch = false;
    s.tasks.command({ op: 'draft', task, assignments: [row(codex)] });
    const list = s.models[codex.id];
    s.models[codex.id] = [];
    expect(() => s.tasks.command({ op: 'approve', task })).toThrow();
    s.tasks.command({ op: 'draft', task, assignments: [row(codex)] });
    expect(state.draft?.problems).toHaveLength(1);
    expect(() => s.tasks.command({ op: 'approve', task })).toThrow();
    s.models[codex.id] = list;
    s.tasks.command({ op: 'approve', task });
    const html = renderToStaticMarkup(
        createElement(TaskPage, {
            initialEvidence: true,
            t: state,
            s: s.snapshot(),
            now: Date.now(),
            open: () => {},
            act: async () => {},
            leave: () => {},
            answer: () => {},
        }),
    );
    expect(html).toContain(tr('effort.persistent'));
    const thread = s.tasks.launch(state, state.assignments[0], 'dispatch');
    s.active.get(thread)!.n.end('failed');
    s.models[codex.id] = [];
    const append = () =>
        s.tasks.command({
            op: 'edit',
            task,
            assignments: [row(codex), { ...row(codex, other, 'low'), key: 'B' }],
        });
    // A cold native list accepts the common low level, but not an explicit denial.
    expect(planChoices(codex, [], other).efforts).toContain('low');
    s.models[codex.id] = [{ ...catalog()[2], model: other }];
    expect(append).toThrow();
    expect(state.assignments).toHaveLength(1);
    s.models[codex.id] = catalog().filter(m => m.model === other);
    append();
    expect(state.assignments[1].effort).toBe('low');
    expect(state.assignments[0].effort).toBe('persistent');
    expect(() => s.send(thread, 'Retry', options())).toThrow();
});

test('invalid provider and planner IDs never reach a menu, a draft or a turn; 24 characters are allowed', () => {
    const i = defaults().islands[0];
    const bad = ['High', ' high', 'x\n', 'a|b', 'a.b', '0high', '--option', 'constructor', 'a'.repeat(25)];
    const last = 'a'.repeat(24);
    const list = [{ model: astra, default: true, efforts: [...bad, future, future, last] }];
    expect(effortChoices(i, list)).toEqual([future, last]);
    expect(
        claudeModels([{ value: 'a', supportedEffortLevels: [...bad, future, null, 1] }])[0].efforts,
    ).toEqual([future]);
    for (const e of bad) {
        const raw = '```json\n' + JSON.stringify({ assignments: [row(i, astra, e)] }) + '\n```';
        expect(parsePlan(raw, [i], [], undefined, { [i.id]: list }).problems).toHaveLength(1);
        expect(() => validOptions(options(astra, e), i.provider, i.preset, list)).toThrow();
    }
    expect(() => validOptions(options(astra, last), i.provider, i.preset, list)).not.toThrow();
});

test('no catalog grants only native compatibility; ACP keeps its max restriction and DeepSeek account route', () => {
    const i = defaults().islands[0];
    const acp = { ...i, provider: 'acp' as const, preset: 'antigravity' };
    const dsh = { ...acp, preset: 'dsh' };
    const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'minimal', 'none'];
    const native = [{ model: astra, default: true, efforts: levels }];
    expect(planChoices(i, []).efforts).toEqual(levels.slice(0, 5));
    expect(planChoices(i, native).efforts).toEqual(levels);
    for (const e of levels) {
        const cold = () => validOptions(options('', e), i.provider);
        if (levels.slice(0, 5).includes(e)) expect(cold).not.toThrow();
        else expect(cold).toThrow();
        expect(() => validOptions(options('', e), i.provider, i.preset, native)).not.toThrow();
    }
    expect(() => validOptions(options(), i.provider)).toThrow();
    for (const target of [acp, dsh]) expect(effortChoices(target, [], '')).toEqual([]);
    const menu = [{ model: 'fixture', default: true, efforts: ['off', ...levels], capabilities: acpEffort }];
    expect(effortChoices(acp, [{ ...menu[0], efforts: levels.slice(0, 5) }])).toEqual(levels.slice(0, 4));
    expect(effortChoices(dsh, menu)).toEqual(['off', ...levels]);
    const list = [
        { model: 'default', default: true, efforts: ['low', 'max'], capabilities: acpEffort },
        {
            model: 'account',
            default: false,
            capabilities: acpEffort,
            group: 'deepseek-account',
            efforts: ['off', 'max', 'medium'],
        },
    ];
    expect(planChoices(dsh, list).efforts).toEqual(['off', 'max', 'medium']);
    expect(planChoices(acp, list).efforts).toEqual(['low']);
    expect(() => validOptions(options('', 'max'), 'acp', acp.preset, list)).toThrow();
    for (const e of ['off', 'max'])
        expect(() => validOptions(options('', e), 'acp', 'dsh', list)).not.toThrow();
    expect(() => validOptions(options('', 'medium'), 'acp', 'dsh', list)).not.toThrow();
    expect(() => validOptions(options('', 'xhigh'), 'acp', 'dsh', list)).toThrow();
    expect(chatEffort(['persistent', future])).toBeUndefined();
    expect(chatEffort(['persistent', 'low'])).toBe('low');
});

test('a configured dynamic default survives reopening without extending legacy settings or leaking to another model', () => {
    const { s, db, codex, claude, project, root } = setup();
    const config = (model: string) => ({
        ...db.settings,
        islands: [{ ...codex, model, effort: 'persistent' }, claude],
    });
    expect(() => s.settings(config(other))).toThrow();
    s.settings(config(astra));
    db.saveFloatPosition(20, 30);
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
    expect(disk.islands[0].effort).toBe('');
    expect(() => validSettings(disk)).not.toThrow();
    s.close();
    const reopened = (service = new Service(new Store(root), () => {}));
    expect(reopened.island(codex.id).effort).toBe('persistent');
    const create = (model: string) =>
        reopened.thread(reopened.create(project, codex.id, options(model, ''))).options;
    expect(create('')).toMatchObject({ model: astra, effort: 'persistent', budget: null });
    expect(create(other).effort).toBe('');
    reopened.hooks.models(codex.id, [{ model: astra, default: true, efforts: ['high'] }]);
    reopened.settings({ ...reopened.db.settings, rawDays: 2 });
    const thread = reopened.thread(reopened.create(project, codex.id));
    expect(thread.options.effort).toBe('');
    expect(() => reopened.send(thread.id, 'Check', options())).toThrow();
    reopened.settings(disk);
    reopened.close();
    service = new Service(new Store(root), () => {});
    expect(service.island(codex.id).effort).toBe('');
});

test('localized values stay selectable by raw ID in the picker and relay; a rejected relay leaves no thread', () => {
    const { s, codex, claude, project } = setup();
    const source = s.thread(s.create(project, claude.id));
    const snap = s.snapshot();
    for (const lang of languages) {
        setLanguage(lang);
        const label = t(lang, 'effort.persistent');
        expect(label).not.toBe('effort.persistent');
        const html = renderToStaticMarkup(
            createElement(ModelFields, {
                s: snap,
                island: codex,
                model: '',
                effort: 'persistent',
                onChange: () => {},
            }),
        );
        expect(html).toContain('value="persistent" selected="">' + label);
        expect(html).toContain('value="' + future + '">' + future);
    }
    const d = { ...s.relayDraft(source.id), options: options() };
    const html = renderToStaticMarkup(createElement(RelayForm, { s: snap, t: source, d, done: () => {} }));
    expect(html).toContain('value="persistent" selected="">' + effortLabel('persistent'));
    s.pool.set(codex.id, idle);
    expect(() => s.relay(source.id, codex.id, 'Check', options(other))).toThrow();
    expect(s.db.state.threads).toHaveLength(1);
    const dest = s.relay(source.id, codex.id, 'Check', options());
    expect(s.thread(dest).options).toMatchObject(options());
});

test('statistics and predictions use the exact effort ID, never an invented multiplier', () => {
    const { s, codex, project } = setup();
    const snap = s.snapshot();
    snap.removedUsage = ['persistent', future, future, future].map((effort, n) => ({
        thread: 'source',
        turn: String(n),
        island: codex.id,
        model: astra,
        provider: 'codex',
        effort,
        project,
        kind: 'assignment',
        startedAt: Date.now() - 500,
        endedAt: Date.now(),
        status: 'completed',
        counts: { input: n * 100 + 10 },
        unreported: false,
    }));
    expect(prediction(history(snap), codex.id, future, 'assignment')).toMatchObject({
        n: 3,
        median: 210,
        max: 310,
    });
    expect(forecast(snap, codex.id, 'persistent', 'assignment')).toBe(tr('task.notEnoughHistoryYet'));
    const html = renderToStaticMarkup(createElement(StatsPage, { s: snap, day: 0, openLedger: () => {} }));
    expect(html).toContain('<td>' + effortLabel('persistent') + '</td>');
    expect(html).toContain('<td>' + future + '</td>');
});

test('the collaboration catalog and start_worker enforce the same per-model levels', async () => {
    const { s, db, project, claude, codex } = setup();
    s.settings({ ...db.settings, collab: { ...s.collab.cfg, pairs: [claude.id + '>' + codex.id] } });
    const parent = s.thread(s.create(project, claude.id));
    s.pool.set(parent.id, idle);
    s.pool.set(codex.id, idle);
    s.send(parent.id, 'Check', parent.options);
    const ep = (await s.collab.endpoint(parent.id))!;
    const call = async (name: string, args: object = {}) => {
        const response = await fetch(ep.url, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + ep.token, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: {
                    name: 'coopland_' + name,
                    arguments: args,
                },
            }),
        });
        return (await response.json()).result;
    };
    const islands = JSON.parse((await call('list_islands')).content[0].text);
    expect(islands[0]).toMatchObject({
        model: astra,
        efforts: catalog()[1].efforts,
        models: catalog().map(({ capabilities, ...m }) => ({
            ...m,
            effortState: capabilities?.effort?.state ?? 'available',
        })),
    });
    const start = (model: string) =>
        call('start_worker', { island: codex.id, model, effort: 'persistent', prompt: 'Check' });
    expect((await start(other)).isError).toBe(true);
    expect(db.state.threads).toHaveLength(1);
    const worker = JSON.parse((await start(astra)).content[0].text).worker;
    expect(s.thread(worker).options).toMatchObject(options());
});
