import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Service } from '../../src/main/service';
import { Store } from '../../src/main/store';
import { catalogs, languages, setLanguage, t, type Lang } from '../../src/shared/i18n';
import { parsePlan, type Input } from '../../src/shared/tasks';
import { tempDir } from '../fixtures/temp-dir';

// 150-FLOW H: planner and discussion prompts must keep access, model capability and the
// review gate independent, and must not steer ordinary technical work to manual review.

const slots = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map(x => x[1]))].sort();
const value = (lang: Lang, key: string) => (catalogs[lang] as Record<string, string>)[key];

// Only keys present in the 1.5.0 planner and board.
const configKeys = [
    'fast.usage',
    'fast.missing',
    'fast.unavailable',
    'fast.assignments',
    'roundTool.catalog',
    'roundTool.queue',
    'roundTool.expired',
    'prompt.noModels',
    'prompt.islandAsksEveryCommand',
    'engine.tooManyAssignments',
    'plan.invalidListOrMoreThan128Assignments',
    'plan.invalidEffortPermissionsOrReviewMethod',
    'board.preview',
    'promote.pending',
    'scope.conflict',
    'task.reviewMethod',
    'task.manualReview',
    'review.auto',
];

test.each(languages)('%s: planning prompts separate permission, model capability and gate', lang => {
    const plan = value(lang, 'prompt.plan');
    expect(slots(plan)).toEqual(slots(value('zh-TW', 'prompt.plan')));
    expect(slots(plan)).toEqual(['extra', 'goal', 'islands', 'root', 'schema', 'task']);
    for (const word of [
        'permission',
        'model',
        'effort',
        'gate',
        'full',
        'fastSupported',
        '"auto"',
        '"review"',
    ])
        expect(plan).toContain(word);
    // The gate paragraph explains auto first, then reserves review, and gives an example using both.
    const gate = plan.split('\n').find(l => l.startsWith('gate'))!;
    expect(gate).toBeTruthy();
    expect(gate.indexOf('"auto"')).toBeLessThan(gate.indexOf('"review"'));
    expect(gate.match(/"auto"/g)!.length).toBeGreaterThanOrEqual(2);
    expect(gate.match(/"review"/g)!.length).toBeGreaterThanOrEqual(2);
    expect(gate).toMatch(/6/);
    // The independence rule comes before the per-field rules it governs.
    expect(plan.indexOf('gate')).toBeLessThan(plan.indexOf(gate));
    // Never advertise a blanket default for full or for either gate value.
    expect(plan).not.toMatch(/"?full"? *(?:by default|par défaut|standardmäßig|por defecto)/i);
});

test('the legacy plan-prompt prefix stays recognizable', () => {
    // store.ts recognizes earlier planner turns by the text before {root}.
    for (const lang of languages) {
        const head = value(lang, 'prompt.plan').split('{root}')[0];
        expect(head).toContain('{task}');
        expect(head).not.toMatch(/gate|fastSupported/);
    }
});

test('zh-TW prompt text stays Traditional and zh-CN avoids Taiwan terms', () => {
    const simplified = /[这设们说从对将档显关择储单专么吗变边历权续围权验检确设为]/u;
    for (const key of ['prompt.plan']) {
        expect(value('zh-TW', key)).not.toMatch(simplified);
        for (const word of ['使用者', '程式', '预设', '档案', '支援'])
            expect(value('zh-CN', key)).not.toContain(word);
        expect(value('ja', key)).not.toContain('，');
        expect(value('ko', key)).not.toMatch(/[㐀-鿿぀-ヿ]/u);
    }
});

test.each(configKeys)('%s is translated in all eight languages with matching placeholders', key => {
    const source = value('zh-TW', key);
    expect(source?.trim()).toBeTruthy();
    for (const lang of languages) {
        const v = value(lang, key);
        expect(v?.trim(), lang).toBeTruthy();
        expect(slots(v), lang).toEqual(slots(source));
        if (!lang.startsWith('zh')) expect(v, lang).not.toBe(source);
    }
});

let service: Service | undefined;
afterEach(() => {
    service?.close();
    service = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});

test.each(languages)('%s: the sent planner prompt carries the gate rule and both gates parse', lang => {
    const dir = tempDir(path.resolve('.cache/test/150-prompt-l10n-'));
    vi.stubEnv('COOPLAND_DATA', dir);
    vi.stubEnv('COOPLAND_LANG', lang);
    const s = new Service(new Store(dir), () => {});
    service = s;
    s.settings({ ...s.db.settings, checkpoints: { ...s.db.settings.checkpoints, enabled: false } });
    const islands = s.db.settings.islands;
    const send = vi.spyOn(s, 'send').mockReturnValue('turn');
    const task = s.tasks.command({
        op: 'create',
        project: s.project(dir),
        title: 'Plan',
        goal: 'Split',
        island: islands[0].id,
    }) as string;
    s.tasks.task(task).autoDispatch = false;
    s.tasks.command({ op: 'plan', task });
    const prompt = send.mock.calls.at(-1)![1] as string;
    const rules = t(lang, 'prompt.plan');
    const gate = rules.split('\n').find(l => l.startsWith('gate'))!;
    expect(prompt).toContain(gate);
    expect(prompt).toContain('fastSupported=');

    // The format example is a shape, not a recommendation: technical rows stay automatic.
    const sample: Input = JSON.parse(prompt.split('\n').at(-1)!).assignments[0];
    expect(sample.gate).toBe('auto');
    const island = islands[0].id;
    const rows: Input[] = [
        { ...sample, key: 'A', island, title: 'Build', writeScope: ['src/a.ts'], deliverables: ['src/a.ts'] },
        {
            ...sample,
            key: 'B',
            island,
            title: 'Test',
            writeScope: ['test/a.test.ts'],
            deliverables: ['test/a.test.ts'],
            dependsOn: ['A'],
        },
        {
            ...sample,
            key: 'C',
            island,
            title: 'Final acceptance',
            permission: 'read',
            gate: 'review',
            writeScope: [],
            deliverables: [],
            dependsOn: ['A', 'B'],
        },
    ];
    const parsed = parsePlan('```json\n' + JSON.stringify({ assignments: rows }) + '\n```', islands);
    expect(parsed.problems).toEqual([]);
    expect(parsed.assignments.map(a => a.gate)).toEqual(['auto', 'auto', 'review']);
});
