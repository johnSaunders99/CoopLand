import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModeSwitch } from '../../src/renderer/mode-controls';
import { Service } from '../../src/main/service';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { Store, defaults, validSettings } from '../../src/main/store';
import { tempDir } from '../fixtures/temp-dir';
import {
    choices,
    featured,
    islandPreset,
    mergeSelection,
    recentThreads,
    threadIsland,
    type Scan,
} from '../../src/shared/modes';
import { pose } from '../../src/shared/pose';
import { languages, setLanguage, language, t } from '../../src/shared/i18n';
import { firstThreadTitle, type Snapshot, type Thread } from '../../src/shared/types';
function snapshot(): Snapshot {
    return {
        settings: defaults(),
        state: { projects: [], threads: [], tasks: [] },
        work: {},
        logs: {},
        models: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
    };
}
const scan: Scan = {
    codex: { state: 'installed' },
    claude: { state: 'installed' },
    antigravity: { state: 'installed' },
    deepseek: { state: 'setup', version: '4.0.0' },
    gemini: { state: 'installed' },
    qwen: { state: 'missing' },
};
const th = (id: string, island: string, project = 'p'): Thread => ({
    id,
    island,
    project,
    title: id,
    options: { permission: 'ask', model: '', effort: '' },
});
test('first run and legacy data choose different defaults, malformed values are not migrated', () => {
    const root = tempDir(path.resolve('.cache/test/modes-')),
        s = new Store(root).settings;
    expect(s).toMatchObject({ onboarded: false, mode: 'island' });
    const { mode, onboarded, ...old } = s;
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(old));
    expect(new Store(root).settings).toMatchObject({ onboarded: true, mode: 'agent', islands: s.islands });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).mode).toBe('agent');
    for (const p of [{ mode: 'work' }, { onboarded: 1 }])
        expect(() => validSettings({ ...s, ...p } as typeof s)).toThrow();
});
test('three featured defaults, endpoints require an installed host; other programs are opt-in', () => {
    const s = snapshot();
    expect(
        islandPreset({ ...s.settings.islands[0], provider: 'acp', exe: 'tools/gemini.cmd', args: ['--acp'] }),
    ).toBe('gemini');
    expect(featured.map(a => a.id)).toEqual(['claude', 'codex', 'antigravity', 'deepseek']);
    const rows = choices(s, scan);
    expect(
        rows
            .filter(r => r.checked)
            .map(r => r.a.id)
            .sort(),
    ).toEqual(['antigravity', 'claude', 'codex']);
    expect(rows.find(r => r.a.id === 'deepseek')).toMatchObject({ enabled: true, checked: false });
    expect(rows.find(r => r.a.id === 'gemini')).toMatchObject({ enabled: true, checked: false });
    for (const state of ['missing', 'old'] as const) {
        const v = choices(s, { ...scan, claude: { state }, antigravity: { state } });
        expect(v.filter(r => r.enabled).map(r => r.a.id)).not.toEqual(expect.arrayContaining(['deepseek']));
        expect(v.find(r => r.a.id === 'antigravity')?.enabled).toBe(false);
    }
});
test('first scan replaces only unused starter islands; empty scan keeps defaults; rescans cannot duplicate', () => {
    const s = snapshot(),
        [c, a] = s.settings.islands,
        agy = { ...c, id: 'new', preset: 'antigravity' };
    expect(mergeSelection(s, [])).toEqual([c, a]);
    expect(mergeSelection(s, [agy])).toEqual([agy]);
    s.state.threads.push(th('used', a.id));
    expect(mergeSelection(s, [agy])).toEqual([a, agy]);
    s.settings.islands.push({ ...c, id: 'custom', name: 'Custom' });
    expect(mergeSelection(s, [agy]).map(i => i.id)).toContain('custom');
    s.settings.islands.pop();
    s.settings.onboarded = true;
    expect(choices(s, scan).find(r => r.a.id === 'claude')).toMatchObject({ existing: true, enabled: false });
    expect(mergeSelection(s, [{ ...a, id: 'dup', preset: 'claude' }, agy, agy])).toEqual([c, a, agy]);
});
test('cross-project thread selection uses last visit then latest activity and excludes removals', () => {
    const s = snapshot(),
        [a, b] = s.settings.islands;
    s.state.threads = [
        th('one', a.id),
        th('two', a.id, 'q'),
        th('three', b.id),
        { ...th('old', a.id), archivedAt: 1 },
    ];
    s.logs.one = [{ seq: 1, threadId: 'one', at: 30, kind: 'message.done', data: {} }];
    expect(recentThreads(s, a.id).map(t => t.id)).toEqual(['one', 'two']);
    expect(recentThreads(s, a.id, 'two')[0].project).toBe('q');
    expect(threadIsland(s, 'two')).toBe(a.id);
    s.state.pendingRemoval = 'two';
    expect(threadIsland(s, 'two')).toBeUndefined();
    expect(recentThreads(s, a.id, 'two')[0].id).toBe('one');
    expect(recentThreads(s, a.id, 'old', true)[0].id).toBe('old');
});
test('only a reported DeepSeek authentication failure gets the setup hint', () => {
    const s = snapshot(),
        i = s.settings.islands[1],
        thread = th('one', i.id);
    i.preset = 'deepseek';
    s.state.threads = [thread];
    s.logs.one = [
        { kind: 'turn.started', data: {} },
        { kind: 'error', data: { category: 'auth' } },
        { kind: 'turn.ended', data: { status: 'failed' } },
    ].map((v, n) => ({
        ...v,
        kind: v.kind as Snapshot['logs'][string][number]['kind'],
        turnId: 't',
        threadId: 'one',
        seq: n + 1,
        at: n,
    }));
    expect(pose(s, thread, 4, 0).label).toBe(t(s.settings.language, 'modes.keyNeeded'));
    delete i.preset;
    expect(pose(s, thread, 4, 0).sign).toBe('×');
});

test('first message title counts characters, not halves of surrogate pairs', () => {
    expect(firstThreadTitle('  ' + 'a'.repeat(39) + '🌿 next')).toBe('a'.repeat(39) + '🌿');
});

test('the view switch is never named after the ACP mode selector', () => {
    const before = language();
    try {
        for (const lang of languages) {
            setLanguage(lang);
            const html = renderToStaticMarkup(
                React.createElement(ModeSwitch, { mode: 'agent', disabled: false, select: () => {} }),
            );
            expect(html).toContain('aria-label="' + t(lang, 'modes.viewMode') + '"');
            expect(t(lang, 'modes.viewMode')).not.toBe(t(lang, 'chat.mode'));
        }
    } finally {
        setLanguage(before);
    }
});
test('new thread publishes and saves chosen options before the first turn', () => {
    const dir = tempDir(path.resolve('.cache/test/modes-')),
        db = new Store(dir),
        svc = new Service(db, () => {});
    try {
        const project = svc.project(dir),
            island = db.settings.islands[1].id,
            options = { model: 'fixture', effort: 'low', permission: 'read' as const, budget: 18000 };
        const id = svc.create(project, island, options);
        expect(svc.snapshot().state.threads.find(th => th.id === id)?.options).toEqual(options);
        expect(new Store(dir).state.threads.find(th => th.id === id)?.options).toEqual(options);
        expect(() => svc.create(project, island, { ...options, budget: -1 })).toThrow();
        expect(db.state.threads).toHaveLength(1);
        db.settings.islands[1].turnBudget = { low: 12000 };
        for (const [requested, stored] of [
            [undefined, 12000],
            [null, null],
        ] as const) {
            expect(
                svc.thread(svc.create(project, island, { ...options, budget: requested })).options.budget,
            ).toBe(stored);
        }
        expect(svc.thread(svc.create(project, island)).options).toEqual({
            model: '',
            effort: '',
            permission: 'ask',
        });
    } finally {
        svc.close();
    }
});
