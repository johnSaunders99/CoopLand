import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { codexModels } from '../../src/main/model-probe';
import { Wire } from '../../src/main/providers/wire';
import { Service } from '../../src/main/service';
import { Store, validOptions } from '../../src/main/store';
import { fresh } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

vi.mock('../../src/main/stamp', () => ({ readStamp: async () => ({ error: 'notRepo' }) }));
const options = { model: 'fixture', effort: 'xhigh', permission: 'ask' as const };
let service: Service;
async function setup(support = true, reported = options.model) {
    const root = tempDir(path.resolve('.cache/test/codex-fast-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    // Leave the actual turn, session and IPC exchange to the fake server.
    const rpc = Wire.prototype.rpc;
    vi.spyOn(Wire.prototype, 'rpc').mockImplementation(async function (this: Wire, ...args) {
        const result = await rpc.apply(this, args);
        if (args[1] === 'model/list') {
            result.data[0].supportedReasoningEfforts.push({ reasoningEffort: 'xhigh' });
            if (support) result.data[0].serviceTiers = [{ id: 'priority', name: 'Fast' }];
        }
        if (args[1] === 'thread/start' || args[1] === 'thread/resume') result.model = reported;
        return result;
    });
    const s = (service = new Service(db, () => {}));
    const project = s.project(root),
        island = db.settings.islands[0].id;
    await s.refreshModels(island, true);
    const file = path.join(root, 'fixture-codex-turns.jsonl');
    const turns = () =>
        fs.existsSync(file)
            ? fs
                  .readFileSync(file, 'utf8')
                  .trim()
                  .split('\n')
                  .map(x => JSON.parse(x))
            : [];
    const ended = (id: string) => vi.waitFor(() => expect(s.active.has(id)).toBe(false), { timeout: 12000 });
    return {
        s,
        project,
        island,
        turns,
        ended,
        enable: () => {
            support = true;
        },
    };
}
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

test('Fast comes from the model catalog, never from the model name, effort or access', async () => {
    const data = [
        { model: 'one', serviceTiers: [{ id: 'priority' }] },
        { model: 'two', additionalSpeedTiers: ['fast'] },
        { model: 'three', serviceTiers: [{ id: 'fast' }] },
        { model: 'fast', serviceTiers: [null, { id: 'ultrafast' }] },
        { model: 'five', additionalSpeedTiers: 'fast' },
    ];
    const rows = await codexModels({ rpc: async () => ({ data }) } as unknown as Wire, 'probe');
    expect(rows.map(m => m.fastTier)).toEqual(['priority', 'priority', 'fast', undefined, undefined]);
    const fast = { ...options, fast: true as const };
    const catalog = [
        { model: fast.model, efforts: [fast.effort], default: true, fastTier: 'priority' as const },
    ];
    expect(() => validOptions(fast, 'codex')).toThrow();
    expect(() => validOptions(fast, 'codex', undefined, catalog)).not.toThrow();
    for (const provider of ['acp', 'claude'] as const)
        expect(() => validOptions(fast, provider, undefined, catalog)).toThrow();
});

test('Codex chat opts in and back out on the same thread without changing xhigh or sandbox', async () => {
    const { s, project, island, turns, ended } = await setup();
    expect(s.models[island][0].fastTier).toBe('priority');
    const chat = s.create(project, island, options);
    s.send(chat, 'First', { ...options, fast: true });
    await ended(chat);
    expect(s.thread(chat).options.fast).toBe(true);
    s.send(chat, 'Second', options);
    await ended(chat);
    const calls = turns();
    expect(calls).toHaveLength(2);
    expect(calls[0].serviceTierForTurn).toBe('priority');
    expect(calls[1].threadId).toBe(calls[0].threadId);
    expect(calls[1]).not.toHaveProperty('serviceTierForTurn');
    for (const call of calls) {
        expect(call).not.toHaveProperty('serviceTier');
        expect(call).toMatchObject({
            model: options.model,
            effort: 'xhigh',
            approvalPolicy: 'untrusted',
            sandbox: 'workspaceWrite',
        });
    }
});

test('island full access, Fast and effort stay independent; a new chat inherits access but never Fast', async () => {
    const { s, project, island, turns, ended } = await setup();
    const cfg = structuredClone(s.db.settings);
    cfg.islands[0].defaultPermission = 'full';
    s.settings(cfg);
    const chat = s.create(project, island);
    expect(s.thread(chat).options).toEqual({ model: '', effort: '', permission: 'full' });
    s.send(chat, 'Fast', { ...options, permission: 'full', fast: true });
    await ended(chat);
    s.send(chat, 'Normal', { ...options, permission: 'full' });
    await ended(chat);
    const [fast, normal] = turns();
    expect(fast.serviceTierForTurn).toBe('priority');
    expect(normal).not.toHaveProperty('serviceTierForTurn');
    for (const call of [fast, normal])
        expect(call).toMatchObject({ effort: 'xhigh', approvalPolicy: 'never', sandbox: 'dangerFullAccess' });
    // Fast on one chat is not an island default, and leaves the access default untouched.
    expect(s.thread(s.create(project, island)).options).toEqual({
        model: '',
        effort: '',
        permission: 'full',
    });
    expect(s.db.settings.islands[0].defaultPermission).toBe('full');
});

test('manual model refresh updates the already open Codex connection', async () => {
    const { s, project, island, turns, ended, enable } = await setup(false);
    const chat = s.create(project, island, options);
    s.send(chat, 'Normal', options);
    await ended(chat);
    expect(s.models[island][0].fastTier).toBeUndefined();
    enable();
    await s.refreshModels(island, true);
    s.send(chat, 'Fast', { ...options, fast: true });
    await ended(chat);
    expect(turns()[1]).toMatchObject({ serviceTierForTurn: 'priority', threadId: turns()[0].threadId });
});

test.each([
    [false, 'fixture'],
    [true, 'other'],
] as const)('no prompt sent with unavailable Fast: catalog %s, model %s', async (supported, model) => {
    const { s, project, island, turns, ended } = await setup(supported, model);
    const chat = s.create(project, island, options);
    s.send(chat, 'Unavailable', { ...options, fast: true });
    await ended(chat);
    expect(turns()).toHaveLength(0);
    expect(s.db.logs[chat].some(e => e.kind === 'error')).toBe(true);
});

test.each([true, false])(
    'Codex task preference skips unsupported models and never sticks to a thread (support %s)',
    async supported => {
        const { s, project, island, turns, ended } = await setup(supported);
        const task = s.tasks.command({ op: 'create', project, title: 'Check', goal: 'Check' }) as string;
        const t = s.tasks.task(task);
        const prefs = {
            op: 'settings' as const,
            task,
            title: t.title,
            autoDispatch: false,
            reportToCoordinator: false,
            maxParallel: 3,
        };
        expect(t.codexFast).toBeFalsy();
        s.tasks.command({ ...prefs, codexFast: true });
        s.tasks.command({ ...prefs, maxParallel: 2 });
        expect(t.codexFast).toBe(true);
        t.draft = {
            assignments: [{ ...fresh(island), ...options, title: 'Check', brief: 'Check [[fake:plain]]' }],
        };
        s.tasks.command({ op: 'approve', task });
        const id = s.tasks.launch(t, t.assignments[0], 'dispatch');
        await ended(id);
        expect(turns()).toHaveLength(1);
        expect(turns()[0].serviceTierForTurn).toBe(supported ? 'priority' : undefined);
        expect(turns()[0].effort).toBe('xhigh');
        expect(s.thread(id).options.fast).toBeUndefined();
        s.tasks.command({ ...prefs, codexFast: false });
        expect(t.codexFast).toBe(false);
    },
);
