import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store, uuid, validOptions } from '../../src/main/store';
import { languages, setLanguage, t, type Lang } from '../../src/shared/i18n';
import { parsePlan, type Input } from '../../src/shared/tasks';
import type { Island } from '../../src/shared/types';
import { tempDir } from '../fixtures/temp-dir';

let service: Service;
afterEach(() => {
    service?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

const pair = JSON.stringify(['deepseek-account', 'fixture-flash']);
function setup(lang: Lang) {
    const dir = tempDir(path.resolve('.cache/test/task-planner-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_LANG', lang);
    const s = new Service(new Store(dir), () => {});
    service = s;
    const [codex, claude] = s.db.settings.islands;
    const acp: Island = {
        ...claude,
        id: uuid(),
        provider: 'acp',
        args: ['acp'],
        name: 'A',
        preset: 'antigravity',
    };
    const dsh = { ...acp, id: uuid(), name: 'B', preset: 'dsh', args: ['--profile', 'acp'] };
    const islands = [codex, { ...claude, model: 'configured-only' }, acp, dsh];
    s.settings({ ...s.db.settings, islands, checkpoints: { ...s.db.settings.checkpoints, enabled: false } });
    const row = (model: string, efforts: string[]) => ({
        model,
        efforts,
        name: 'Display only',
        default: false,
    });
    s.models[codex.id] = [row('code-one', []), row('code-two', ['minimal']), row('x'.repeat(151), [])];
    const live = { effort: { state: 'available', source: 'acp-config' } } as const;
    s.models[acp.id] = [{ ...row('agent', ['low', 'high', 'max']), capabilities: live }];
    s.models[dsh.id] = [
        { ...row(pair, ['off', 'low', 'high', 'max']), group: 'deepseek-account', capabilities: live },
    ];
    const send = vi.spyOn(s, 'send').mockReturnValue(uuid());
    const task = s.tasks.command({
        op: 'create',
        project: s.project(dir),
        title: 'Plan',
        goal: 'Split',
        island: codex.id,
    }) as string;
    const state = s.tasks.task(task);
    state.autoDispatch = false;
    const plan = (op: 'plan' | 'repair') => {
        s.tasks.command({ op, task });
        state.coordinator!.planning = false; // send is intercepted, so there is no turn.ended
        return send.mock.calls.at(-1)![1];
    };
    return { s, task, state, islands, acp, dsh, codex, claude, plan };
}

const example = (prompt: string): Input => JSON.parse(prompt.split('\n').at(-1)!).assignments[0];
const line = (prompt: string, i: Island) => prompt.split('\n').find(l => l.includes('`' + i.id + '`'))!;
const block = (a: Input) => '```json\n' + JSON.stringify({ assignments: [a] }) + '\n```';

test.each(languages)(
    'planner (%s) lists usable JSON IDs and actual access/effort choices by island',
    lang => {
        const { plan, acp, codex, dsh, claude, islands } = setup(lang);
        const prompt = plan('plan');
        const rules = t(lang, 'prompt.plan');
        for (const word of [
            'ask',
            'full',
            'Turbo',
            'read',
            'DeepSeek',
            'max',
            'model',
            'writeScope',
            'deliverables',
        ])
            expect(rules).toContain(word);
        expect(line(prompt, acp)).toContain(
            'permission=ask|full · effort="" · model: "agent" (effort=low|high)',
        );
        expect(line(prompt, dsh)).toContain(
            'permission=ask|full · effort=off|low|high|max · model: ' + JSON.stringify(pair),
        );
        expect(line(prompt, codex)).toContain('permission=read|ask|full');
        expect(line(prompt, codex)).toContain(
            '"code-one" (effort=low|medium|high|xhigh|max), "code-two" (effort=minimal)',
        );
        expect(line(prompt, claude)).toContain(t(lang, 'prompt.noModels'));
        expect(line(prompt, claude)).toContain('configured-only');
        expect(line(prompt, acp)).not.toContain('max');
        expect(prompt).not.toContain('Display only');
        expect(prompt).not.toContain('x'.repeat(151));
        const sample = example(prompt);
        expect(sample).toMatchObject({ model: '', permission: 'ask' });
        expect(sample.writeScope).toEqual(expect.arrayContaining(sample.deliverables));
        expect(parsePlan(block({ ...sample, island: acp.id }), islands).problems).toEqual([]);
    },
);

test('what the planner advertises passes both task draft and turn validation, including after repair', () => {
    const { s, plan, task, state, islands, acp, dsh, codex } = setup('en');
    const prompt = plan('plan');
    const sample = example(prompt);
    const draft = (a: Input) => {
        const parsed = parsePlan(block(a), islands, [], undefined, s.models);
        s.tasks.command({ op: 'draft', task, assignments: parsed.assignments });
        expect(state.draft?.problems?.length).toBe(parsed.problems.length);
        return parsed.problems.length === 0;
    };
    for (const island of [acp, dsh, codex]) {
        const [, permissions, levels] = line(prompt, island).match(
            /permission=([a-z|]+) · effort=([a-z|]+|"")/,
        )!;
        for (const permission of ['ask', 'full', 'read'] as const) {
            for (const effort of ['', 'off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
                const allowed =
                    permissions.split('|').includes(permission) &&
                    (!effort || levels.split('|').includes(effort));
                const check = () =>
                    validOptions(
                        { permission, effort, model: '' },
                        island.provider,
                        island.preset,
                        s.models[island.id],
                        island.model,
                    );
                if (allowed) expect(check).not.toThrow();
                else expect(check).toThrow();
                expect(draft({ ...sample, island: island.id, permission, effort })).toBe(allowed);
            }
        }
    }
    const full: Input = { ...sample, island: dsh.id, permission: 'full', model: pair, effort: 'max' };
    for (const field of ['writeScope', 'deliverables'])
        for (const bad of ['C:/outside', '../outside', 'docs/*'])
            expect(draft({ ...full, [field]: [bad] })).toBe(false);
    expect(draft({ ...full, deliverables: ['docs/'] })).toBe(false);
    const tooLong = { ...full, model: 'x'.repeat(151) };
    expect(parsePlan(block(tooLong), islands).problems).toHaveLength(1);
    expect(() => s.tasks.command({ op: 'draft', task, assignments: [tooLong] })).toThrow();
    expect(draft({ ...full, permission: 'read' })).toBe(false);
    expect(() => s.tasks.command({ op: 'approve', task })).toThrow();
    expect(line(plan('repair'), dsh)).toBe(line(prompt, dsh));
    expect(draft(full)).toBe(true);
    s.tasks.command({ op: 'approve', task });
    expect(state.assignments[0]).toMatchObject(full);
});

test('an explicit default advertises only its levels; repair withdraws invalidated levels and tiers', () => {
    const { s, plan, acp, codex } = setup('en');
    s.models[acp.id][0].default = true;
    s.hooks.models(codex.id, [{ model: 'speed', default: true, fastTier: 'priority', efforts: ['high'] }]);
    const initial = plan('plan');
    expect(line(initial, acp)).toContain('effort=low|high · model:');
    expect(line(initial, codex)).toContain('defaultFastSupported=true');
    s.modelStatus[acp.id] = { failed: true };
    s.modelStatus[codex.id] = { at: Date.now() - 43200000 };
    const repair = plan('repair');
    for (const i of [acp, codex]) expect(line(repair, i)).toContain('effort="" · model:');
    expect(line(repair, acp)).toContain('"agent" (effort="")');
    expect(line(repair, codex)).toContain('fastSupported={"speed":null}');
});
