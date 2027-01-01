import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults, Store, validOptions } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { AcpConfig } from '../../src/main/providers/acp-config';
import { checkedRoute } from '../../src/main/task-changes';
import { turnOptions } from '../../src/main/task-recovery';
import {
    catalogLifetime,
    effortChoices,
    modelCapabilities,
    snapshotCapabilities,
} from '../../src/shared/agents';
import { fresh, planChoices } from '../../src/shared/tasks';
import type { Island, ModelList } from '../../src/shared/types';

const native = defaults().islands[0];
const acp: Island = { ...native, provider: 'acp', preset: 'custom-acp', args: ['--acp'], exe: 'fixture.exe' };
const option = { permission: 'ask' as const, model: '', effort: 'high' };
const live: ModelList[number] = {
    model: 'known',
    default: true,
    efforts: ['high'],
    capabilities: { effort: { state: 'available', source: 'acp-config' } },
};
let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.unstubAllEnvs();
});

test.each([
    native,
    defaults().islands[1],
    acp,
    { ...acp, preset: 'antigravity' },
    { ...acp, preset: 'qoder' },
])(
    '$provider $preset: native compatibility only without a catalog; ACP never inherits an unreported level',
    island => {
        const i = { ...island, effort: 'high' };
        for (const list of [undefined, [], [{ ...live, default: false }]]) {
            if (i.provider !== 'acp' && !list?.length) {
                expect(planChoices(i, list, '').efforts).toContain('high');
                expect(turnOptions(i, { ...option, effort: '' }, list).effort).toBe('high');
                expect(() => validOptions(option, i.provider, i.preset, list)).not.toThrow();
                continue;
            }
            expect(planChoices(i, list, '').efforts).toEqual([]);
            expect(effortChoices(i, list, '')).toEqual([]);
            expect(turnOptions(i, { ...option, effort: '' }, list).effort).toBe('');
            expect(() => validOptions(option, i.provider, i.preset, list)).toThrow();
        }
    },
);
test('unknown, failed, stale, denied and available are distinct; foreign tiers are never transferred', () => {
    for (const [row, state] of [
        [{ ...live, capabilities: undefined }, 'unknown'],
        [{ ...live, agentId: 'qwen' }, 'unknown'],
        [{ ...live, capabilities: { effort: { state: 'failed' } } }, 'failed'],
        [{ ...live, capabilities: { effort: { state: 'unsupported' } } }, 'unsupported'],
        [
            {
                ...live,
                capabilities: {
                    effort: { state: 'available', source: 'acp-config', at: Date.now() - catalogLifetime },
                },
            },
            'stale',
        ],
        [live, 'available'],
    ] as const) {
        const rows: ModelList = [{ ...row, fastTier: 'priority' }];
        const allowed = state === 'available';
        expect(modelCapabilities(acp, rows).capabilities.effort.state).toBe(state);
        expect(planChoices(acp, rows)).toMatchObject({
            efforts: allowed ? ['high'] : [],
            fastSupported: false,
        });
        const validate = () => validOptions(option, 'acp', acp.preset, rows);
        if (allowed) expect(validate).not.toThrow();
        else expect(validate).toThrow();
    }
});
test('saved catalog names survive failure and expiry, but do not grant effort or Fast on reopen', () => {
    const root = tempDir(path.resolve('.cache/test/r3-cap-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    db.settings.checkpoints.enabled = false;
    const i = db.settings.islands[0];
    db.configure(db.settings);
    const s = (service = new Service(db, () => {}));
    const rows: ModelList = [{ model: 'known', default: true, efforts: ['high'], fastTier: 'priority' }];
    s.hooks.models(i.id, rows);
    expect(planChoices(i, s.models[i.id])).toMatchObject({ efforts: ['high'], fastSupported: true });
    for (const status of [
        { failed: true },
        { at: Date.now() - catalogLifetime },
        { at: Date.now() + 60000 },
    ]) {
        s.modelStatus[i.id] = status;
        for (const list of [s.models[i.id], s.snapshot().models[i.id]]) {
            expect(list[0].model).toBe('known');
            expect(planChoices(i, list)).toMatchObject({ efforts: [], fastSupported: null });
            expect(() => validOptions(option, i.provider, i.preset, list)).toThrow();
        }
        expect(() => checkedRoute(s, { ...fresh(i.id), model: 'known' }, true)).toThrow();
        expect(() => checkedRoute(s, { ...fresh(i.id), model: 'known', effort: '' })).toThrow();
    }
    s.close();
    const file = path.join(root, 'models', i.id + '.json');
    fs.writeFileSync(file, JSON.stringify({ at: Date.now() - catalogLifetime, list: rows }));
    const reopened = (service = new Service(new Store(root), () => {}));
    expect(snapshotCapabilities(reopened, i).capabilities.effort?.state).toBe('stale');
    expect(planChoices(i, reopened.models[i.id]).fastSupported).toBeNull();
});
test('cleared ACP and legacy disk catalogs cannot regrant a selector after reopening', () => {
    const root = tempDir(path.resolve('.cache/test/r3-acp-'));
    vi.stubEnv('COOPLAND_DATA', root);
    const db = new Store(root);
    const i = { ...acp, exe: path.join(root, 'fixture.exe') };
    db.settings.islands = [i];
    db.settings.checkpoints.enabled = false;
    db.configure(db.settings);
    fs.mkdirSync(path.join(root, 'models'), { recursive: true });
    const at = Date.now();
    fs.writeFileSync(
        path.join(root, 'models', i.id + '.json'),
        JSON.stringify({ at, list: [live, { model: 'old', default: false, efforts: ['high'] }] }),
    );
    const s = (service = new Service(new Store(root), () => {}));
    expect(planChoices(i, s.models[i.id], 'old').efforts).toEqual([]);
    expect(planChoices(i, s.models[i.id]).efforts).toEqual(['high']);
    s.acp[i.id] = { defaults: {}, modes: [], models: [], capabilities: { model: { state: 'stale', at } } };
    expect(planChoices(i, s.models[i.id]).efforts).toEqual([]);
    expect(() => validOptions(option, 'acp', i.preset, s.models[i.id])).toThrow();
});
test('legacy acknowledgement is not a model report; missing effort never copies a request', () => {
    const c = new AcpConfig(acp);
    const legacy = (currentModelId: string) => ({
        models: { availableModels: [{ modelId: 'a' }, { modelId: 'b' }], currentModelId },
    });
    c.update(legacy('a'));
    expect(c.selection()).toEqual({ name: 'a' });
    c.acknowledge(c.options.get('model')!, 'b');
    expect(c.mismatch('b')).toBeUndefined();
    expect(c.selection()).toBeUndefined();
    c.update(legacy('b'));
    expect(c.selection()).toEqual({ name: 'b' });
    c.update({ configOptions: [{ id: 'effort', currentValue: 'low', options: [{ value: 'high' }] }] });
    expect(c.selection()).toEqual({ name: 'b' });
});

test('effort-only update without a concrete model cannot become a selectable or reported route', () => {
    const c = new AcpConfig(acp);
    c.update({
        configOptions: [{ id: 'thought_level', currentValue: 'high', options: [{ value: 'high' }] }],
    });
    expect(c.offersLevel('high')).toBe(false);
    expect(c.selection()).toBeUndefined();
    expect(c.catalog().models).toEqual([]);
});
