import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { acpSubagent, plainModel } from '../../src/main/providers/acp-subagent';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Normalizer } from '../../src/main/providers/normalize';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { characters, helperFigure } from '../../src/shared/island-art';
import type { WorkItem } from '../../src/shared/work';
import { tempDir } from '../fixtures/temp-dir';
// 12/11: agy and dsh subagents over ACP, from real recordings (test/fixtures/cli-samples/*-acp-subagent.jsonl).
const sample = (name: string) =>
    fs
        .readFileSync(`test/fixtures/cli-samples/${name}-acp-subagent.jsonl`, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(l => JSON.parse(l));
const c = (key: string) => characters.find(x => x.key === key)!;
function replay(name: string, model: string) {
    const work: WorkItem[] = [],
        n = new Normalizer((k, d) => {
            if (k === 'work.updated') work.push(d as WorkItem);
        }, 'acp');
    n.start('test');
    const turn = new AcpTurn(n, name === 'dsh', { turnId: 'turn-1', model: () => model });
    for (const { dir, msg } of sample(name)) {
        if (dir !== 'in') continue;
        if (msg.method === 'session/update') turn.update(msg.params.update);
        if (msg.result?.stopReason) turn.finish(msg.result);
    }
    const latest = new Map(work.map(w => [w.id, w]));
    return { work, latest: [...latest.values()] };
}
test('agy: invoke_subagent opens a subagent per call, by tier or the session model, closed when the turn ends', () => {
    const { work, latest } = replay('agy', 'gemini-4-neon-high');
    expect(work.filter(w => w.status === 'running').map(w => [w.title, w.model, w.agentType])).toEqual([
        ['First Line Reader', 'Gemini flash_lite', 'research'],
        ['Second Line Reader', 'gemini-4-neon-high', 'research'],
    ]);
    for (const w of latest)
        expect(w).toMatchObject({
            type: 'subagent',
            turnId: 'turn-1',
            background: true,
            status: 'completed',
            endedAt: expect.any(Number),
        });
    expect(latest.map(w => w.origin)).toEqual(
        sample('agy')
            .filter(r => r.msg.params?.update?.sessionUpdate === 'tool_call')
            .map(r => r.msg.params.update.toolCallId),
    );
    // Neon's flash_lite subagent is Gemini; the inherited one is Neon herself; on a Claude model, inherit is that model.
    expect([
        helperFigure(c('neon'), latest[0].model).key,
        helperFigure(c('neon'), latest[1].model).key,
    ]).toEqual(['gemini', 'neon']);
    expect(
        replay('agy', 'claude-opus-5-5-high').latest.map(w => helperFigure(c('gemini'), w.model).key),
    ).toEqual(['gemini', 'opus']);
});
test('dsh: subagent with no model runs on the session model; wait_agent is not a subagent', () => {
    const { latest } = replay('dsh', '["deepseek-account","deepseek-flash"]');
    expect(latest.map(w => [w.title, w.model, w.agentType, w.status])).toEqual([
        ['Read README first line', 'deepseek-flash', 'readme-reader', 'completed'],
    ]);
    expect(helperFigure(c('deepseek'), latest[0].model).key).toBe('deepseek_s');
});
test('the general rule: subagent and delegation calls only, with the model they ask for', () => {
    const call = (name: string, rawInput: object, kind = 'other') =>
        acpSubagent({ toolCallId: 'x', title: name, kind, rawInput }, 'parent-model');
    expect(call('spawn_agent', { model: 'claude-haiku-5-5', description: 'Look around' })).toEqual({
        title: 'Look around',
        model: 'claude-haiku-5-5',
    });
    expect(call('delegate_task', { prompt: 'Check the build' })).toEqual({
        title: 'Check the build',
        model: 'parent-model',
    });
    expect(
        call('subagent_fork', {
            description: 'Try B',
            name: 'b',
            model: 'deepseek-pro',
            provider: 'deepseek-account',
        }),
    ).toEqual({ title: 'Try B', model: 'deepseek-pro', agentType: 'b' });
    expect(
        acpSubagent({ title: 'Run invoke_subagent', kind: 'other', rawInput: { Model: 'pro', Prompt: 'p' } }),
    ).toMatchObject({ model: 'Gemini pro' });
    for (const name of [
        'wait_agent',
        'list_agents',
        'list_subagent_models',
        'send_message',
        'interrupt_agent',
        'read_file',
        'task',
    ])
        expect(call(name, { model: 'x' })).toBeUndefined();
    expect(call('subagent', { prompt: 'p' }, 'execute')).toBeUndefined();
    expect(acpSubagent({ title: 'subagent', kind: 'other' })).toBeUndefined();
    expect([
        plainModel('[\"deepseek-account\",\"deepseek-flash\"]'),
        plainModel('gemini-4-neon-high'),
        plainModel('[1,2]'),
        plainModel('  '),
    ]).toEqual(['deepseek-flash', 'gemini-4-neon-high', '[1,2]', undefined]);
});
test('a cancelled turn stops its subagents; a turn that breaks off leaves them lost', () => {
    for (const [end, status] of [
        ['cancel', 'stopped'],
        ['break', 'lost'],
    ] as const) {
        const work: WorkItem[] = [],
            n = new Normalizer((k, d) => {
                if (k === 'work.updated') work.push(d as WorkItem);
            }, 'acp');
        n.start('test');
        const turn = new AcpTurn(n, false, { turnId: 't', model: () => 'gemini-4-carbon-low' });
        turn.update({
            sessionUpdate: 'tool_call',
            toolCallId: 'a',
            name: 'invoke_subagent',
            kind: 'other',
            status: 'in_progress',
            rawInput: { Model: 'flash', Prompt: 'p' },
        });
        if (end === 'cancel') turn.finish({ stopReason: 'cancelled' });
        else turn.close('lost');
        expect(work.at(-1)).toMatchObject({ status, model: 'Gemini flash' });
    }
});
const services: Service[] = [];
afterEach(() => {
    for (const s of services.splice(0)) s.close();
    vi.unstubAllEnvs();
});
test('an Antigravity island: subagents show in the conversation work, on the island model, finished with the turn', async () => {
    const root = tempDir(path.resolve('.cache/test/acp-sub-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    const s = new Service(new Store(root), () => {});
    services.push(s);
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    const i = {
        ...cfg.islands[0],
        id: uuid(),
        provider: 'acp' as const,
        args: ['acp'],
        name: 'Antigravity 島',
        preset: 'antigravity',
    };
    cfg.islands.push(i);
    s.settings(cfg);
    const t = s.thread(s.create(s.project(root), i.id));
    const turn = s.send(t.id, '[[fake:subagent]]', t.options);
    await vi.waitFor(
        () =>
            expect((s.db.logs[t.id] ?? []).some(e => e.turnId === turn && e.kind === 'turn.ended')).toBe(
                true,
            ),
        { timeout: 7000, interval: 15 },
    );
    const work = s.work(t.id);
    expect(work.map(w => [w.title, w.status, w.turnId === turn])).toEqual([
        ['First Line Reader', 'completed', true],
        ['Second Line Reader', 'completed', true],
    ]);
    // The inherited one runs on the session's current model, as the fake agent reports it.
    const current = (s.db.logs[t.id] ?? []).find(e => e.kind === 'model')?.data.name;
    expect(current).toMatch(/gemini/i);
    expect(work.map(w => w.model)).toEqual(['Gemini flash_lite', current]);
});
