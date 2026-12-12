import path from 'node:path';
import fs from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Codex } from '../../src/main/providers/codex';
import { agyModels, claudeModels, mergeAgy } from '../../src/main/model-probe';
let s: Service;
afterEach(() => {
    s?.close();
    vi.unstubAllEnvs();
});
test('Claude initialize resolves the recommended model without losing selectable aliases', () => {
    const rows = fs
        .readFileSync('test/fixtures/cli-samples/claude-stream-plain.jsonl', 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(l => JSON.parse(l).msg)
        .find(m => m.response?.response?.models).response.response.models;
    const list = claudeModels(rows);
    expect(list.find(m => m.default)).toMatchObject({
        model: 'claude-opus-5-5',
        name: 'Opus 5.5',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(list.find(m => m.model === 'opus')?.description).toBeTruthy();
    expect(claudeModels(null)).toEqual([]);
});
test('agy parses actual tab-separated rows and keeps the CLI effort matrix with ACP defaults', () => {
    const list = agyModels(
        'Fetching available models...\r\n\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-opus-5-5-xhigh\tClaude Opus 5.5 (XHigh)\n',
    );
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ name: 'Gemini 4 Neon', efforts: ['low', 'high'] });
    expect(list[1].efforts).toEqual([]);
    expect(list[2].groupName).toBe('Claude');
    expect(agyModels('ERROR: not available\n')).toEqual([]);
    expect(
        mergeAgy(list, [{ ...list[0], default: true, defaultEffort: 'high', efforts: [] }])[0],
    ).toMatchObject({ default: true, defaultEffort: 'high', efforts: ['low', 'high'] });
});
test('fresh islands discover without a thread; deduplication, expiry, failure and persistence', async () => {
    const dir = tempDir(path.resolve('.cache/test/model-catalog-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    s = new Service(db, () => {});
    const [codex, claude] = db.settings.islands,
        agy = { ...codex, id: uuid(), provider: 'acp' as const, args: ['acp'] },
        dsh = { ...agy, id: uuid(), preset: 'dsh', args: ['--profile', 'acp'] };
    s.settings({ ...db.settings, islands: [codex, claude, agy, dsh] });
    const p = s.refreshModels(agy.id, false);
    expect(s.refreshModels(agy.id, true)).toBe(p);
    await Promise.all([p, ...[codex, claude, dsh].map(i => s.refreshModels(i.id, false))]);
    expect(s.models[dsh.id]).toBeUndefined();
    for (const i of [codex, claude, agy]) expect(s.models[i.id]?.length).toBeGreaterThan(0);
    expect(db.state.threads).toHaveLength(0);
    expect(s.pool.size).toBe(0);
    const at = s.modelStatus[agy.id].at,
        list = s.models[agy.id];
    await s.refreshModels(agy.id, false);
    expect(s.modelStatus[agy.id].at).toBe(at);
    s.modelStatus[agy.id].at = Date.now() - 43200001;
    vi.stubEnv('COOPLAND_SCENARIO', 'models-error');
    await s.refreshModels(agy.id, false);
    expect(s.modelStatus[agy.id].failed).toBe(true);
    expect(s.models[agy.id]).toEqual(list);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    await s.refreshModels(agy.id, true);
    expect(s.modelStatus[agy.id].failed).toBeFalsy();
    s.close();
    s = new Service(new Store(dir), () => {});
    expect(s.models[agy.id]).toEqual(list);
    expect(s.modelStatus[agy.id].at).toBeGreaterThanOrEqual(at!);
});

test('uses a live Codex server for a fresh catalog without starting a thread or stopping the server', async () => {
    const dir = tempDir(path.resolve('.cache/test/live-models-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    const db = new Store(dir);
    s = new Service(db, () => {});
    const i = db.settings.islands[0];
    await s.limits.refresh(i.id, true);
    const adapter = s.pool.get(i.id) as Codex,
        wire = adapter.wire!;
    await vi.waitFor(() => expect(s.models[i.id]?.length).toBeGreaterThan(0));
    const rpc = vi.spyOn(wire, 'rpc');
    await s.refreshModels(i.id, true);
    expect(rpc.mock.calls.map(c => c[1])).toEqual(['model/list', 'collaborationMode/list']);
    expect(adapter.wire).toBe(wire);
    expect(wire.checkAlive()).toBe(true);
    expect(db.state.threads).toHaveLength(0);
});
