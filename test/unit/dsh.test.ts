import React from 'react';
import { acpEffort } from '../fixtures/effort-catalog';
import { ledger, tokenSum } from '../../src/shared/ledger';
import { renderToStaticMarkup } from 'react-dom/server';
import { UsagePage, QuotaNav } from '../../src/renderer/quota';
import { t } from '../../src/shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { isAgy, agentFor } from '../../src/shared/agents';
import { probeAgent } from '../../src/main/agent-catalog';
import { quotaBand, quotaPercent, outfits, subCharacter, roomFor } from '../../src/shared/island-art';
import { modelForDsh } from '../../src/main/providers/acp';
import * as usage from '../../src/main/providers/agy-usage';
import { choices, featuredFor } from '../../src/shared/modes';
import { fresh, validate } from '../../src/shared/tasks';
import { watch } from '../../src/shared/watch';
import type { Event } from '../../src/shared/types';
const root = () => tempDir(path.resolve('.cache/test/dsh-'));
let svc: Service | undefined;
afterEach(() => {
    svc?.close();
    svc = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
test('legacy identities keep their quota band and only refresh on demand without migrating settings', async () => {
    const dir = root();
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir),
        legacy = {
            ...db.settings.islands[0],
            provider: 'acp' as const,
            args: ['acp'],
            name: 'DeepSeek',
            model: 'gemini-4-carbon',
        },
        custom = { ...legacy, id: uuid(), exe: path.join(dir, 'custom.exe') },
        dsh = { ...legacy, id: uuid(), preset: 'dsh', args: ['--profile', 'acp'] };
    expect(
        [
            legacy,
            { ...legacy, exe: path.join(dir, 'AGY.EXE') },
            custom,
            dsh,
            { ...legacy, preset: 'kiro' },
            { ...legacy, args: [] },
        ].map(isAgy),
    ).toEqual([true, true, false, false, false, false]);
    db.configure({ ...db.settings, islands: [legacy, custom, dsh] });
    const reader = vi.spyOn(usage, 'readAgy').mockResolvedValue([
        {
            name: 'Test',
            buckets: [
                {
                    id: 'gemini-5h',
                    window: '5h',
                    remaining_fraction: 0.15,
                    reset_time: new Date(Date.now() + 3600000).toISOString(),
                },
            ],
        },
    ]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    svc = new Service(db, () => {});
    await vi.advanceTimersByTimeAsync(30000);
    expect(reader).not.toHaveBeenCalled();
    await svc.quota(legacy.id, 'refresh');
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader.mock.calls[0][0].id).toBe(legacy.id);
    await svc.quota(legacy.id, 'refresh');
    expect(reader).toHaveBeenCalledTimes(2);
    const q = svc.limits.values[legacy.id];
    expect(quotaBand(quotaPercent(legacy, q))).toBe('yellow');
    expect(quotaPercent(custom, q)).toBe(0);
    const s = svc.snapshot(),
        cards = renderToStaticMarkup(React.createElement(UsagePage, { s }));
    expect(cards).toContain('15%');
    expect(cards).toContain(t('zh-TW', 'r61Meter.notConnected'));
    expect(renderToStaticMarkup(React.createElement(QuotaNav, { s, open: () => {} }))).toContain('15%');
    const scan = {
        dsh: { state: 'installed' },
        claude: { state: 'installed' },
        deepseek: { state: 'setup' },
    } as const;
    expect(featuredFor(scan).map(a => a.id)).toEqual(['claude', 'codex', 'antigravity', 'dsh']);
    expect(choices(s, scan).find(c => c.a.id === 'dsh')).toMatchObject({ existing: true, enabled: false });
    expect(choices(s, scan).find(c => c.a.id === 'deepseek')).toMatchObject({
        existing: false,
        enabled: true,
        checked: false,
    });
    const paired = outfits([{ ...dsh, provider: 'claude', preset: 'deepseek' }, dsh]);
    expect(paired.map(a => a.terrain.key)).toEqual(['reef', 'reef']);
    expect(paired[1].character.key).toBe('deepseek');
    expect(subCharacter(paired[1].character).key).toBe('deepseek_s');
    expect(roomFor(dsh, 'reef').island).toBe('reef');
    for (const i of [custom, dsh]) {
        await svc.limits.refresh(i.id, true);
        expect(svc.limits.values[i.id]).toBeUndefined();
    }
    expect(reader).toHaveBeenCalledTimes(2);
    expect(new Store(dir).settings.islands[0].preset).toBeUndefined();
});
test('Harness catalog launches validated shim and diagnoses only an old Node on the same executable', async () => {
    const a = agentFor('dsh')!,
        dir = root(),
        shim = path.join(dir, 'dsh.cmd'),
        node = path.join(dir, 'node.exe'),
        script = path.join(dir, 'fake-acp.mjs');
    fs.copyFileSync('test/fakes/fake-acp.cmd', shim);
    fs.writeFileSync(script, '');
    fs.writeFileSync(node, '');
    expect(a).toMatchObject({ bin: 'dsh', kind: 'acp', args: ['--profile', 'acp'], character: 'deepseek' });
    for (const version of ['v24.8.9', 'v24.9.0']) {
        const run = vi.fn(async (_bin: string, args: string[]) => {
            if (args.length > 1) throw Error('probe failed');
            return version;
        });
        const result = await probeAgent(a, shim, run);
        expect(run.mock.calls).toEqual([
            [node, [script, '--version']],
            [node, ['--version']],
        ]);
        expect(result.state).toBe(version === 'v24.8.9' ? 'old' : 'setup');
        if (result.state === 'old') expect(result.reason).toBe('dsh.node');
    }
    expect(await probeAgent(a, shim, async () => 'dsh 0.2.2-rc.5')).toMatchObject({
        state: 'installed',
        version: '0.2.2-rc.5',
    });
});
test('assignment effort is validated against its destination, not every ACP island', () => {
    const a = { ...fresh('one'), title: 'Sample', brief: 'Sample' };
    const valid = (preset: string, effort: string) =>
        validate([{ ...a, effort }], [{ id: 'one', provider: 'acp', preset }], [], undefined, {
            one: [
                {
                    model: preset === 'dsh' ? acct : 'fixture',
                    default: true,
                    efforts: preset === 'dsh' ? ['off', 'medium', 'max'] : ['low'],
                    capabilities: acpEffort,
                },
            ],
        });
    expect(valid('dsh', 'off')).toEqual([]);
    expect(valid('dsh', 'max')).toEqual([]);
    expect(valid('dsh', 'medium')).toEqual([]);
    expect(valid('dsh', 'xhigh')).not.toEqual([]);
    expect(valid('kiro', 'off')).not.toEqual([]);
});
const acct = '["deepseek-account","deepseek-flash"]',
    official = '["deepseek-official","deepseek-v4-flash"]';
test('account group overrides only a missing preference; model identifiers stay opaque', () => {
    const account = { value: acct, name: 'A', group: 'deepseek-account' };
    expect(modelForDsh('', [account], official)).toBe(acct);
    expect(modelForDsh('', [], official)).toBe(official);
    expect(modelForDsh(official, [account], official)).toBe(official);
});
test('Harness initialization has a two minute floor; normal wait thresholds remain intact', () => {
    const rows = [
        { kind: 'turn.started', at: 0, data: {} },
        { kind: 'activity', at: 1, data: { labelMsg: { code: 'dsh.starting' } } },
    ] as Event[];
    expect(watch(rows, 119999, 1000, true).code).toBe('dsh.starting');
    expect(watch(rows, 120000, 1000, true).state).toBe('stuck');
    expect(watch(rows.slice(0, 1), 119999, 1000, true).state).toBe('stuck');
});
test.each(['dsh', 'dsh-nokey'])('replays isolated recorded ACP messages: %s', async scenario => {
    const dir = root();
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_SCENARIO', scenario);
    const db = new Store(dir),
        i = {
            ...db.settings.islands[0],
            provider: 'acp' as const,
            id: uuid(),
            args: ['--profile', 'acp'],
            preset: 'dsh',
            model: '',
        };
    db.configure({
        ...db.settings,
        islands: [i],
        checkpoints: { ...db.settings.checkpoints, enabled: false },
    });
    const s = (svc = new Service(db, () => {})),
        th = s.thread(s.create(s.project(dir), i.id));
    const send = async (effort: string) => {
        const id = s.send(th.id, 'test', { ...th.options, effort });
        await vi.waitFor(
            () => expect(db.logs[th.id].some(e => e.kind === 'turn.ended' && e.turnId === id)).toBe(true),
            { timeout: 6500 },
        );
        return db.logs[th.id].filter(e => e.turnId === id);
    };
    s.models[i.id] = [
        {
            model: scenario === 'dsh' ? acct : official,
            default: true,
            efforts: ['off', 'max'],
            capabilities: acpEffort,
        },
    ];
    const events = await send('off');
    expect(th.options.model).toBe(scenario === 'dsh' ? acct : official);
    expect(new Store(dir).state.threads[0].options.model).toBe(th.options.model);
    if (scenario === 'dsh') {
        expect(s.snapshot().acp[i.id].models.map(m => m.groupName)).toEqual([
            'DeepSeek',
            'DeepSeek Account',
            'DeepSeek Account',
        ]);
        expect(events.some(e => e.kind === 'message.done' && e.data.text === 'alpha')).toBe(true);
        expect(events.find(e => e.kind === 'context')?.data).toMatchObject({
            used: expect.any(Number),
            size: expect.any(Number),
        });
        expect(events.some(e => e.kind === 'usage' && e.data.estimated)).toBe(true);
        expect(events.some(e => e.kind === 'usage' && e.data.scope === 'final' && e.data.unreported)).toBe(
            true,
        );
        /* 6a: the sum of context sizes is an input estimate, kept out of the reported totals. */ const used =
                events.filter(e => e.kind === 'context').reduce((n, e) => n + e.data.used, 0),
            l = ledger(db.logs[th.id]);
        expect(used).toBeGreaterThan(0);
        expect(events.find(e => e.kind === 'usage' && e.data.scope === 'final')!.data.estimatedInput).toBe(
            used,
        );
        expect([l.estimatedInput, l.missing, tokenSum(l.total)]).toEqual([used, 1, undefined]);
        const more = await send('max');
        expect(more.some(e => e.kind === 'tool.started')).toBe(true);
        const out = fs
            .readFileSync(db.file('raw', th.id), 'utf8')
            .trim()
            .split('\n')
            .map(l => JSON.parse(l))
            .filter(x => x.dir === 'out' && x.msg.method === 'session/set_config_option')
            .map(x => [x.msg.params.configId, x.msg.params.value]);
        expect(out).toEqual(
            expect.arrayContaining([
                ['model', acct],
                ['reasoning_effort', 'off'],
                ['reasoning_effort', 'max'],
            ]),
        );
    } else
        expect(events.find(e => e.kind === 'error')?.data).toMatchObject({
            category: 'auth',
            messageMsg: { code: 'dsh.auth' },
        });
});
