import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid } from '../../src/main/store';
import { Wire } from '../../src/main/providers/wire';
import { AcpConfig } from '../../src/main/providers/acp-config';
import { probeModels } from '../../src/main/model-probe';
import { ModelFields, ModeField } from '../../src/renderer/model-fields';
import { tr } from '../../src/shared/i18n';
import { snapshotCapabilities } from '../../src/shared/agents';
import { tempDir } from '../fixtures/temp-dir';

let s: Service;
afterEach(() => {
    s?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});
function setup(scenario: string, preset = 'custom-acp') {
    const root = tempDir(path.resolve('.cache/test/acp-config-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', scenario);
    s = new Service(new Store(root), () => {});
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    const island = {
        ...cfg.islands[0],
        id: uuid(),
        provider: 'acp' as const,
        preset,
        exe: path.join(root, 'fixture.exe'),
        args: ['--stdio'],
    };
    cfg.islands.push(island);
    s.settings(cfg);
    return { root, island };
}

const opaque = '["pool","v2:pro"]';
test('ACP refresh uses session/options without creating a session when advertised', async () => {
    const { island } = setup('acp-options');
    const write = vi.spyOn(Wire.prototype, 'write');
    await s.refreshModels(island.id, true);
    const sent = write.mock.calls.map(c => c[1]);
    expect(sent.map(m => m.method)).toEqual(['initialize', 'session/options']);
    expect(sent[1].params).toEqual({ cwd: expect.any(String) });
    expect(s.models[island.id]).toMatchObject([{ model: 'basic', default: true }]);
    expect(s.db.state.threads).toHaveLength(0);
});

test('Qwen: an empty refresh is a failed catalog read, not evidence against every model', async () => {
    const { island } = setup('acp-options', 'qwen');
    const rpc = Wire.prototype.rpc;
    vi.spyOn(Wire.prototype, 'rpc').mockImplementation(function (this: Wire, ...args) {
        if (args[1] === 'session/options') return Promise.resolve({ configOptions: [] });
        return rpc.apply(this, args);
    });
    await s.refreshModels(island.id, true);
    expect(s.models[island.id]).toBeUndefined();
    expect(snapshotCapabilities(s.snapshot(), island)).toMatchObject({
        efforts: [],
        capabilities: { model: { state: 'failed' }, effort: { state: 'failed' } },
    });
});

test('custom ACP: refresh is manual, isolated, prompt-free and cached; failed refresh keeps the catalog', async () => {
    const { island, root } = setup('acp-config');
    const write = vi.spyOn(Wire.prototype, 'write');
    await s.refreshModels(island.id, false);
    expect(write).not.toHaveBeenCalled();
    const pending = s.refreshModels(island.id, true);
    expect(s.refreshModels(island.id, true)).toBe(pending);
    await pending;
    const sent = write.mock.calls.map(c => c[1]);
    expect(sent.map(m => m.method)).toEqual([
        'initialize',
        'session/new',
        'session/set_config_option',
        'session/set_config_option',
        'session/close',
    ]);
    expect(sent.slice(2, 4).map(m => m.params)).toEqual(
        [opaque, 'basic'].map(value => ({
            sessionId: sent[4].params.sessionId,
            configId: 'routing',
            value,
        })),
    );
    expect(sent[0].params.clientCapabilities.terminal).toBe(false);
    expect(sent[1].params.mcpServers).toEqual([]);
    expect(path.dirname(sent[1].params.cwd)).toBe(fs.realpathSync.native(root));
    expect(fs.existsSync(sent[1].params.cwd)).toBe(false);
    expect(s.pool.size).toBe(0);
    expect(s.db.state.threads).toHaveLength(0);
    const list = s.models[island.id];
    expect(list.map(m => m.model)).toEqual(['basic', opaque]);
    expect(list[1]).toMatchObject({
        group: 'pool',
        groupName: 'Pool',
        efforts: ['low', 'max'],
        defaultEffort: 'low',
        capabilities: { effort: { source: 'acp-config', state: 'available' } },
    });
    expect(s.acp[island.id].modes.map(m => m.value)).toEqual(['normal', 'review']);
    const ui = renderToStaticMarkup(
        createElement(ModelFields, {
            s: s.snapshot(),
            island,
            model: opaque,
            effort: 'max',
            settings: true,
            onChange: () => {},
        }),
    );
    expect(ui).toContain('label="Pool"');
    expect(ui).toContain('value="max" selected');
    expect(ui).toContain(tr('models.probeAcp'));
    expect(ui).not.toContain('disabled=""');
    const picker = renderToStaticMarkup(
        createElement(ModeField, {
            agy: false,
            modes: s.acp[island.id].modes,
            value: 'review',
            onChange: () => {},
        }),
    );
    expect(picker).toContain('Review');
    expect(picker).not.toContain('agy');
    expect(picker).not.toContain('accept-edits');
    s.close();
    s = new Service(new Store(root), () => {});
    expect(s.acp[island.id].cached).toBe(true);
    vi.stubEnv('COOPLAND_SCENARIO', 'auth');
    await s.refreshModels(island.id, true);
    expect(s.modelStatus[island.id].failed).toBe(true);
    expect(s.models[island.id]).toEqual(list);
    expect(snapshotCapabilities(s.snapshot(), island, opaque)).toMatchObject({
        efforts: [],
        capabilities: { effort: { state: 'failed' } },
    });
});

test.each(['acp-config', 'acp-legacy'])(
    '%s applies the negotiated IDs before the prompt and after resume',
    async scenario => {
        const { root, island } = setup(scenario, 'gemini');
        const modern = scenario === 'acp-config';
        await s.refreshModels(island.id, true);
        const cfg = structuredClone(s.db.settings);
        Object.assign(cfg.islands.at(-1)!, {
            model: modern ? opaque : 'pro',
            effort: modern ? 'max' : '',
            defaultMode: 'review',
        });
        s.settings(cfg);
        s.close();
        s = new Service(new Store(root), () => {});
        const id = s.create(s.project(root), island.id);
        for (const start of ['session/new', 'session/resume']) {
            const opts = s.thread(id).options;
            expect(opts).toMatchObject({
                model: modern ? opaque : 'pro',
                effort: modern ? 'max' : '',
                mode: 'review',
            });
            const rpc = vi.spyOn(Wire.prototype, 'rpc');
            s.send(id, 'fixture', opts);
            await vi.waitFor(() => expect(s.active.has(id)).toBe(false), { timeout: 6000 });
            const calls = rpc.mock.calls.filter(c => c[1].startsWith('session/'));
            expect(calls.map(c => c[1])).toEqual([
                start,
                ...(modern
                    ? ['session/set_config_option', 'session/set_config_option']
                    : ['session/set_model']),
                'session/set_mode',
                'session/prompt',
            ]);
            if (modern) {
                expect(calls[1][2]).toMatchObject({ configId: 'routing', value: opaque });
                expect(calls[2][2]).toMatchObject({ configId: 'depth', value: 'max' });
            } else expect(calls[1][2]).toMatchObject({ modelId: 'pro' });
            expect(calls.at(-2)![2]).toMatchObject({ modeId: 'review' });
            rpc.mockRestore();
            s.close();
            s = new Service(new Store(root), () => {});
        }
    },
);

test('non-agy ACP never receives an invented mode, and a stale explicit mode fails before prompt', async () => {
    const { island, root } = setup('acp-legacy');
    const id = s.create(s.project(root), island.id);
    const rpc = vi.spyOn(Wire.prototype, 'rpc');
    s.send(id, 'fixture', { ...s.thread(id).options, permission: 'full' });
    await vi.waitFor(() => expect(s.active.has(id)).toBe(false), { timeout: 6000 });
    expect(rpc.mock.calls.map(c => c[1])).toEqual(['initialize', 'session/new', 'session/prompt']);
    rpc.mockClear();
    s.send(id, 'fixture', { ...s.thread(id).options, permission: 'ask', mode: 'default' });
    await vi.waitFor(() => expect(s.active.has(id)).toBe(false), { timeout: 6000 });
    expect(rpc.mock.calls).toHaveLength(0);
    expect(s.db.logs[id].filter(e => e.kind === 'turn.ended').at(-1)?.data.status).toBe('failed');
});

test('ungrouped selectors without categories, malformed rows and a cancelled manual probe', async () => {
    const { island, root } = setup('acp-config');
    const c = new AcpConfig(island);
    c.update({
        configOptions: [
            null,
            { id: 'model', type: 'select', currentValue: 'a', options: [null, { value: 'a' }] },
            { id: 'mode', type: 'select', currentValue: 'edit', options: [{ value: 'edit', name: 'Edit' }] },
            { id: 'reasoning_effort', options: [{ value: 'constructor' }, { value: 'low' }] },
        ],
    });
    expect(c.catalog()).toMatchObject({
        models: [{ model: 'a', name: 'a', default: true, efforts: ['low'] }],
        modes: [{ value: 'edit', name: 'Edit' }],
    });
    const ctl = new AbortController();
    const pending = probeModels(island, root, ctl.signal);
    ctl.abort();
    await expect(pending).rejects.toThrow('probe stopped');
    expect(fs.readdirSync(root).some(n => n.startsWith('acp-probe-'))).toBe(false);
});
