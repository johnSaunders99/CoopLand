import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModeSwitch } from '../../src/renderer/mode-controls';
import { SettingsPane } from '../../src/renderer/settings';
import { islandOptions } from '../../src/shared/agents';
import { Service } from '../../src/main/service';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { Store, defaults, validSettings } from '../../src/main/store';
import { tempDir } from '../fixtures/temp-dir';
import {
    catalogIsland,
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
        svc.models[island] = [{ model: options.model, default: false, efforts: ['low'] }];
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

test('island settings open on the chosen provider with new-chat access before appearance', () => {
    const s = snapshot();
    const [codex, claude] = s.settings.islands;
    codex.defaultPermission = 'full';
    claude.defaultPermission = 'read';
    const acp = {
        ...claude,
        id: 'a',
        provider: 'acp' as const,
        defaultPermission: undefined,
        defaultMode: 'turbo',
    };
    s.settings.islands.push(acp);
    for (const i of s.settings.islands) {
        const html = renderToStaticMarkup(
            React.createElement(SettingsPane, {
                snapshot: s,
                initial: s.settings,
                islandId: i.id,
                api: {} as import('../../src/shared/types').Api,
                done: () => {},
            }),
        );
        const field = html.slice(html.indexOf('island-defaults'), html.indexOf('island-command'));
        expect(field).toContain(`value="${i.defaultPermission ?? 'turbo'}" selected=""`);
        expect(field).toContain('model-picker');
        expect(field.includes('value="turbo"')).toBe(i === acp);
        expect(field.includes('value="read"')).toBe(i !== acp);
    }
});

test('sidebar icons stay local to each island and out of legacy settings', async () => {
    const dir = tempDir(path.resolve('.cache/test/modes-'));
    const db = new Store(dir),
        cfg = structuredClone(db.settings);
    const i = cfg.islands[0];
    i.sidebarIcon = 'resident';
    db.configure(cfg);
    expect(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).not.toContain('sidebarIcon');
    const [first, second] = new Store(dir).settings.islands;
    expect(first.sidebarIcon).toBe('resident');
    expect(second.sidebarIcon).toBeUndefined();
    const created = await catalogIsland(featured[3], 'en', undefined, async () => ({ id: 'ep', home: '' }));
    expect({ ...first, ...created }.sidebarIcon).toBeUndefined();
    for (const invalid of [
        'https://example.invalid/icon',
        'data:image/svg+xml;base64,AA==',
        'data:image/png;base64,AA==',
        'x'.repeat(17000),
    ]) {
        i.sidebarIcon = invalid;
        expect(() => db.configure(cfg)).toThrow();
    }
    delete i.sidebarIcon;
    db.configure(cfg);
    expect(new Store(dir).settings.islands[0].sidebarIcon).toBeUndefined();
});

test('worker model selector keeps the two DSH routes distinct, including after restart', async () => {
    const dir = tempDir(path.resolve('.cache/test/modes-'));
    const s = snapshot();
    const i = s.settings.islands[0];
    const pro = '["deepseek-account","deepseek-v4-pro"]';
    const flash = '["deepseek-account","deepseek-flash"]';
    Object.assign(i, {
        provider: 'acp',
        preset: 'dsh',
        args: ['--profile', 'acp'],
        model: pro,
        character: '',
    });
    s.models[i.id] = [pro, flash].map((model, n) => ({
        model,
        name: n ? 'Flash' : 'Pro',
        group: 'deepseek-account',
        efforts: [],
        default: !n,
    }));
    const db = new Store(dir);
    db.configure(s.settings, s.models);
    const svc = new Service(db, () => {});
    try {
        svc.models[i.id] = s.models[i.id];
        const cfg = structuredClone(db.settings);
        cfg.islands[0].workerModel = flash;
        svc.settings(cfg);
        const html = renderToStaticMarkup(
            React.createElement(SettingsPane, {
                snapshot: svc.snapshot(),
                initial: cfg,
                islandId: i.id,
                api: {} as import('../../src/shared/types').Api,
                done: () => {},
            }),
        );
        const selected = (id: string) => html.split('data-testid="' + id + '"')[1].split('</select>')[0];
        expect(selected('model-picker')).toContain('selected="">Pro</option>');
        expect(selected('worker-model-picker')).toContain('selected="">Flash</option>');
        expect(html).toContain('appearance-resident-deepseek_pro');
        expect(html).toContain('appearance-resident-deepseek"');
        expect(html).not.toContain('appearance-resident-deepseek_s');
        expect(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).not.toContain('workerModel');
        expect(new Store(dir).settings.islands[0]).toMatchObject({ model: pro, workerModel: flash });
        const made = await catalogIsland(featured[3], 'en', undefined, async () => ({ id: 'ep', home: '' }));
        expect({ ...cfg.islands[0], ...made }.workerModel).toBeUndefined();
        const changed = structuredClone(cfg);
        changed.islands[0].workerModel = 'unlisted';
        expect(() => svc.settings(changed)).toThrow();
        svc.models[i.id] = s.models[i.id].slice(0, 1);
        const stale = structuredClone(cfg);
        stale.islands[0].name = 'Reef';
        stale.islands[0].character = 'deepseek_pro';
        svc.settings(stale);
        expect(new Store(dir).settings.islands[0]).toMatchObject({
            workerModel: flash,
            character: 'deepseek_pro',
        });
        expect(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).not.toContain('deepseek_pro');
        const reset = structuredClone(stale);
        delete reset.islands[0].workerModel;
        reset.islands[0].character = '';
        svc.settings(reset);
        expect(new Store(dir).settings.islands[0].workerModel).toBeUndefined();
        expect(new Store(dir).settings.islands[0].model).toBe(pro);
    } finally {
        svc.close();
    }
});

test('native permission defaults survive restart without granting access to old chats or new islands', async () => {
    const dir = tempDir(path.resolve('.cache/test/modes-'));
    const db = new Store(dir);
    const svc = new Service(db, () => {});
    try {
        const project = svc.project(dir);
        const cfg = structuredClone(db.settings);
        const [codex, claude] = cfg.islands;
        const old = svc.thread(svc.create(project, codex.id));
        codex.defaultPermission = 'full';
        claude.defaultPermission = 'read';
        svc.settings(cfg);
        expect(old.options.permission).toBe('ask');
        expect(svc.thread(svc.create(project, codex.id)).options.permission).toBe('full');
        expect(svc.thread(svc.create(project, claude.id)).options.permission).toBe('read');
        expect(svc.thread(svc.create(project, codex.id, old.options)).options.permission).toBe('ask');
        expect(new Store(dir).settings.islands.map(i => islandOptions(i).permission)).toEqual([
            'full',
            'read',
        ]);
        expect(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).not.toContain('defaultPermission');
        const made = await catalogIsland(featured[3], 'en', undefined, async () => ({ id: 'ep', home: '' }));
        expect(islandOptions({ ...codex, ...made }).permission).toBe('ask');
        const invalid = { ...codex, provider: 'acp' as const, args: ['acp'] };
        expect(() => validSettings({ ...cfg, islands: [invalid] })).toThrow();
        svc.settings({ ...cfg, islands: cfg.islands.map(i => ({ ...i, defaultPermission: undefined })) });
        expect(new Store(dir).settings.islands.map(i => islandOptions(i).permission)).toEqual(['ask', 'ask']);
    } finally {
        svc.close();
    }
});
