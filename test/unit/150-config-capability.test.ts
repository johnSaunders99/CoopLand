import { acpEffort } from '../fixtures/effort-catalog';
import { expect, test } from 'vitest';
import { checkBoardRows, checkedRoute, proposedRoute } from '../../src/main/task-changes';
import type { Service } from '../../src/main/service';
import { effectiveEffort, islandAccess, modelEntry } from '../../src/shared/agents';
import { proposedPlan } from '../../src/shared/task-plan-diff';
import { assignmentFast, fresh, parsePlan, planChoices, validate, type Input } from '../../src/shared/tasks';
import type { Island, ModelList } from '../../src/shared/types';
import { flowP0 } from '../fixtures/flow-p0';

function island(id: string, provider: Island['provider']): Island {
    return {
        id,
        provider,
        preset: id,
        name: id,
        exe: '',
        home: '',
        args: [],
        model: '',
        effort: 'high',
        quietMinutes: {},
        idleMinutes: 15,
    };
}
const codex = island('codex', 'codex');
const claude = island('claude', 'claude');
const agy = island('antigravity', 'acp');
const dsh = island('dsh', 'acp');
const islands = [codex, claude, agy, dsh];
const account = '["deepseek-account","fixture"]';
const models: Record<string, ModelList> = {
    codex: [
        { model: 'one', default: true, efforts: ['high'], fastTier: 'priority' },
        { model: 'two', default: false, efforts: ['low'], fastTier: 'fast' },
        { model: 'fast', default: false, efforts: ['high'] },
    ],
    claude: [{ model: 'one', default: true, efforts: ['high'] }],
    antigravity: [{ model: 'one', default: true, efforts: ['high', 'max'], capabilities: acpEffort }],
    dsh: [
        { model: 'other', default: true, efforts: ['low'] },
        {
            model: account,
            capabilities: acpEffort,
            default: false,
            group: 'deepseek-account',
            efforts: ['off', 'high', 'max'],
        },
    ],
};
// Real board route validators, synthetic catalog, no providers or storage.
function fixtureService(catalog = models) {
    return {
        db: { settings: { islands } },
        island: (id: string) => islands.find(i => i.id === id)!,
        models: catalog,
        limits: { preflight() {} },
    } as unknown as Service;
}
const service = fixtureService();
const preference = { codexFast: true };
const input = (i: Island, key: string): Input => ({
    ...fresh(i.id, key),
    title: 'Check ' + key,
    brief: 'Synthetic work',
    model: i === dsh ? account : 'one',
});

test('mixed JSON: one eligible, one standard, six non-Codex rows; no implicit pins or grants', () => {
    const rows = [
        input(codex, 'A'),
        { ...input(codex, 'B'), model: 'fast', permission: 'read' },
        ...[claude, agy, dsh, claude, agy, dsh].map((i, n) => input(i, 'C' + n)),
    ];
    const raw = (assignments: unknown[]) => '```json\n' + JSON.stringify({ assignments }) + '\n```';
    // A requested tier is no longer stripped: reject every incompatible row instead.
    const forced = parsePlan(raw(rows.map(a => ({ ...a, fast: true }))), islands, [], undefined, models);
    expect(forced.problems).toHaveLength(7);
    expect(forced.assignments.every(a => a.fast === true)).toBe(true);
    expect(() =>
        checkBoardRows(service, { ...flowP0().task, ...preference, assignments: [] }, forced.assignments),
    ).toThrow();
    const parsed = parsePlan(raw(rows), islands, [], undefined, models);
    expect(parsed.problems).toEqual([]);
    expect(parsed.assignments).toEqual(rows);
    const task = { ...flowP0().task, ...preference, assignments: [] };
    expect(checkBoardRows(service, task, parsed.assignments).size).toBe(8);
    expect(
        parsed.assignments.map(a => assignmentFast(task, a, service.island(a.island), models[a.island])),
    ).toEqual(['prefer', ...Array(7).fill('off')]);
    expect(parsed.assignments).toEqual(rows);
    expect(rows.every(a => a.gate === 'auto')).toBe(true);
});

test('task preference is soft; a model switch never borrows another tier, effort or grant', () => {
    const a = input(codex, 'A');
    expect(assignmentFast({}, a, codex, models.codex)).toBe('off');
    expect(assignmentFast(preference, { ...a, fast: false }, codex, models.codex)).toBe('off');
    expect(assignmentFast({}, { ...a, fast: true }, codex, models.codex)).toBe('require');
    const next = { ...a, model: 'two' };
    expect(planChoices(codex, models.codex, next.model)).toMatchObject({
        fastSupported: true,
        efforts: ['low'],
    });
    expect(effectiveEffort(codex, models.codex, next.model, '')).toBe('');
    expect(validate([next], islands, [], undefined, models)).toHaveLength(1);
    expect(() => checkedRoute(service, next, true)).toThrow();
    expect(() => checkedRoute(service, { ...next, effort: 'low' }, true)).not.toThrow();
    const standard = { ...a, model: 'fast' };
    expect(assignmentFast(preference, standard, codex, models.codex)).toBe('off');
    expect(assignmentFast(preference, { ...standard, fast: true }, codex, models.codex)).toBe('invalid');
    expect(() => checkedRoute(service, standard, true)).toThrow();
    expect(() => checkedRoute(service, standard, false)).not.toThrow();
    expect(standard).toMatchObject({ effort: 'high', permission: 'ask', gate: 'auto' });
});

test('unknown, stale or malformed catalogs never certify a concrete Fast tier', () => {
    const row = { ...input(codex, 'A'), model: '' };
    expect(planChoices(codex, models.codex).fastSupported).toBe(true);
    expect(planChoices({ ...codex, model: 'fast' }, models.codex).fastSupported).toBe(false);
    expect(planChoices(codex, models.codex, 'missing').fastSupported).toBeNull();
    expect(assignmentFast(preference, row, undefined, models.codex)).toBe('off');
    expect(assignmentFast(preference, row, claude, models.codex)).toBe('off');
    for (const list of [undefined, [], [{ ...models.codex[0], model: '' }]]) {
        expect(planChoices(codex, list).fastSupported).toBeNull();
        expect(assignmentFast(preference, row, codex, list)).toBe('off');
        expect(assignmentFast({}, { ...row, fast: true }, codex, list)).toBe('invalid');
    }
    const bad = [{ ...models.codex[0], fastTier: 'unknown' }] as unknown as ModelList;
    expect(planChoices(codex, bad).fastSupported).toBe(false);
    expect(modelEntry(codex, bad)?.fastTier).toBeUndefined();
    expect(() => checkedRoute(fixtureService({ codex: bad }), row, true)).toThrow();
    expect(() => checkedRoute(service, { ...row, model: 'missing' })).toThrow();
});

test.each([claude, agy, dsh])('$id cannot inherit a Codex tier, including from stale metadata', i => {
    const a = input(i, 'A');
    const list = models[i.id].map(m => ({ ...m, fastTier: 'priority' as const }));
    expect(modelEntry(i, list)?.model).toBe(a.model);
    expect(modelEntry(i, list)?.fastTier).toBeUndefined();
    expect(list[0].fastTier).toBe('priority');
    expect(assignmentFast(preference, a, i, list)).toBe('off');
    expect(assignmentFast(preference, { ...a, fast: true }, i, list)).toBe('invalid');
    expect(() => checkedRoute(service, a, true)).toThrow();
});

test('a change of island cannot turn a pin into Turbo or rewrite a review decision', () => {
    const a = {
        ...input(codex, 'A'),
        id: 'a',
        task: 't',
        attempts: [],
        permission: 'full' as const,
        gate: 'review' as const,
        fast: true,
    };
    const change = { task: 't', assignment: 'a', revision: 1, requestId: 'r', island: agy.id };
    const moved = proposedRoute(a, change);
    expect(moved.fast).toBeUndefined();
    expect(moved.row).toMatchObject({ permission: 'ask', effort: '', model: '', gate: 'review' });
    expect(assignmentFast(preference, moved.row, agy, models[agy.id])).toBe('off');
    expect(islandAccess({ ...agy, defaultMode: 'turbo' }).permission).toBe('full');
    const read = proposedRoute({ ...a, permission: 'read' }, change).row;
    expect(read.permission).toBe('read');
    expect(validate([read], islands, [], undefined, models)).toHaveLength(1);
    const prior = input(agy, 'A');
    const incoming = { ...prior, permission: 'full' as const };
    expect(proposedPlan([prior], [incoming], [prior]).assignments[0].permission).toBe('ask');
    expect(validate([{ ...prior, effort: 'max' }], islands, [], undefined, models)).toHaveLength(1);
    expect(validate([{ ...input(dsh, 'D'), effort: 'max' }], islands, [], undefined, models)).toEqual([]);
});
