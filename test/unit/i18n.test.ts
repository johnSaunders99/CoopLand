import { catalogs } from '../../src/shared/i18n';
import { activityMessage, legacyQuotaWindow } from '../../src/shared/i18n/legacy';
import { view } from '../../src/renderer/view';
import { trayTip, counted } from '../../src/shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test, expect, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, defaults } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Inbox, NoticeQueue } from '../../src/main/inbox';
import { summary } from '../../src/main/relay';
import { fresh, signature, type Assignment } from '../../src/shared/tasks';
import { legacySignature } from '../../src/shared/i18n/legacy';
import { pickLanguage } from '../../src/shared/i18n/system';
import { compact, num, date, duration, locale, tokenSummary } from '../../src/shared/i18n/format';
import { t, tn, say, text, msg, fields, languages, setLanguage, type Lang } from '../../src/shared/i18n';
const root = () => tempDir(path.resolve('.cache/test/i18n-')),
    stored = (dir: string, file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setLanguage('zh-TW');
});
test('system language: ordered matches, scripts, regions and fallback', () => {
    for (const [list, lang] of [
        [['zh-CN'], 'zh-CN'],
        [['zh-HK'], 'zh-TW'],
        [['en-GB'], 'en'],
        [['fr-CA'], 'fr'],
        [['de-AT'], 'de'],
        [['ja-JP'], 'ja'],
        [['ko-KR'], 'ko'],
        [['es-MX'], 'es'],
        [['pt-BR'], 'en'],
        [['pt-BR', 'fr-FR'], 'fr'],
        [['zh-Hant-TW'], 'zh-TW'],
        [['zh-Hans-SG'], 'zh-CN'],
        [['ZH_mO'], 'zh-TW'],
        [['zh'], 'zh-CN'],
        [[], 'en'],
    ] as [string[], Lang][])
        expect(pickLanguage(list)).toBe(lang);
});
test('settings: detect once, migrate missing language and ignore live override', () => {
    vi.stubEnv('COOPLAND_FAKE', '');
    vi.stubEnv('COOPLAND_LANG', 'zh-CN');
    const dir = root();
    const db = new Store(dir, () => ['pt-BR']);
    expect(db.settings.language).toBe('en');
    expect(stored(dir, 'settings.json').language).toBe('en');
    const detect = vi.fn(() => ['de-DE']);
    expect(new Store(dir, detect).settings.language).toBe('en');
    expect(detect).not.toHaveBeenCalled();
    const old = { ...db.settings } as Partial<typeof db.settings>;
    delete old.language;
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(old));
    expect(new Store(dir, () => ['fr-CA']).settings.language).toBe('fr');
    expect(stored(dir, 'settings.json').islands).toEqual(db.settings.islands);
    vi.stubEnv('COOPLAND_FAKE', '1');
    expect(new Store(root(), detect).settings.language).toBe('zh-CN');
});
test('messages: arguments, missing arguments, nested messages and plural rules', () => {
    expect(t('en', 'inbox.threadTitle', { island: 'Mine', thread: msg('thread.new') })).toBe(
        'Mine · New thread',
    );
    expect(t('en', 'inbox.threadTitle', { island: '{thread}' })).toBe('{thread} · {thread}');
    expect(say('en', '舊記錄')).toBe('舊記錄');
    expect(text('en', { title: '舊字', titleMsg: msg('thread.new') }, 'title')).toBe('New thread');
    for (const [l, n, w] of [
        ['en', 1, '1 item needs attention'],
        ['en', 2, '2 items need attention'],
        ['fr', 0, '0 élément à traiter'],
        ['fr', 1, '1 élément à traiter'],
    ] as const)
        expect(tn(l, 'attention', n)).toBe(w);
});
test('format: localized numbers, compact thresholds, durations and 24-hour dates', () => {
    const dates = new Date(2026, 11, 7, 16, 45).getTime();
    for (const [ix, l] of languages.entries()) {
        expect(num(l, 9999)).toBe(new Intl.NumberFormat(locale(l)).format(9999));
        expect(compact(l, 9999)).toBe(num(l, 9999));
        expect(compact(l, 123456)).toBe(
            ['12.35 萬', '12.35 万', '123.46k', '123,46 k', '123,46 k', '123,46 k', '12.35万', '12.35만'][ix],
        );
        expect(compact(l, 1250000)).toBe(
            ['125 萬', '125 万', '1.25M', '1,25 M', '1,25 M', '1,25 M', '125万', '125만'][ix],
        );
        expect(duration(l, 3660000)).toBe(
            [
                '1 小時 1 分',
                '1 小时 1 分钟',
                '1 h 1 min',
                '1 h 1 min',
                '1 Std. 1 Min.',
                '1 h 1 min',
                '1 時間 1 分',
                '1시간 1분',
            ][ix],
        );
        expect(date(l, dates, { hour: '2-digit', minute: '2-digit' })).toBe('16:45');
    }
    expect(duration('zh-TW', 60001)).toBe('2 分');
    expect(duration('zh-TW', 90000000)).toBe('1 天 1 小時');
});
test('large token counts use local units and carry into the next unit when rounded', () => {
    expect(compact('zh-TW', 99_999_949)).toBe('9999.99 萬');
    expect(compact('zh-TW', 99_999_950)).toBe('1 億');
    expect(compact('zh-TW', 123_456_789)).toBe('1.23 億');
    expect(compact('zh-CN', 123_456_789)).toBe('1.23 \u4ebf');
    expect(compact('zh-TW', 1_234_567_890_123)).toBe('1.23 兆');
    expect(compact('ja', 123_456_789)).toBe('1.23億');
    expect(compact('ko', 123_456_789)).toBe('1.23억');
    expect(compact('en', 999_995)).toBe('1M');
    expect(compact('en', 999_995_000)).toBe('1B');
    expect(compact('en', 1_234_567_890)).toBe('1.23B');
    for (const lang of ['fr', 'de', 'es'] as const) {
        const fmt = new Intl.NumberFormat(locale(lang), { notation: 'compact', maximumFractionDigits: 2 });
        expect(compact(lang, 1_234_567_890_123)).toBe(fmt.format(1_234_567_890_123));
    }
});
test('token summaries keep small counts exact, preserve missing values and expose the full large count', () => {
    expect(tokenSummary('zh-TW', undefined).text).toBe('—');
    expect(tokenSummary('zh-TW', 12_345_678)).toEqual({ text: '12,345,678', title: undefined });
    expect(tokenSummary('zh-TW', 123_456_789, value => '≈ ' + value)).toEqual({
        text: '≈ 1.23 億',
        title: '≈ 123,456,789',
    });
});
test('legacy signatures: every M5 status, bad JSON and idempotence', () => {
    for (const [old, code] of Object.entries({
        草稿: 'draft',
        完成: 'done',
        額度暫停: 'paused',
        進行中: 'running',
        待驗收: 'review',
        缺交付物: 'missing',
        失敗: 'failed',
        已停止: 'stopped',
        排隊中: 'queued',
        可派工: 'ready',
        '等 A、B': 'blocked',
    })) {
        const raw = JSON.stringify([['a', null, old]]),
            want = JSON.stringify([['a', null, code]]);
        expect(legacySignature(raw)).toBe(want);
        expect(legacySignature(want)).toBe(want);
    }
    expect(legacySignature('{')).toBe('{');
});
test('M5 upgrade: no duplicate items, notifications, log rewrites or second migration', () => {
    const dir = root(),
        fixture = 'test/fixtures/legacy-m5';
    vi.stubEnv('COOPLAND_LANG', 'ja-JP');
    fs.cpSync(fixture, dir, { recursive: true });
    const notices = vi.fn();
    const db = new Store(dir),
        svc = new Service(
            db,
            () => {},
            () => false,
            notices,
        );
    const [task] = db.state.tasks;
    expect(task.finishedReport).toBe(signature(task));
    expect(task.reportedSignature).toBe(signature(task));
    expect(db.state.threads.map(th => th.title)).toEqual(['', '', 'Work', 'Archive']);
    expect(task.assignments[0].attempts[0].errorMsg).toEqual({ code: 'appClosed' });
    const log = 'threads/' + db.state.threads[0].id + '.jsonl';
    expect(fs.readFileSync(path.join(dir, log))).toEqual(fs.readFileSync(path.join(fixture, log)));
    svc.monitor.tasks();
    for (let n = 0; n < 3; n++) svc.monitor.tick();
    expect(svc.monitor.box.items.map(i => i.state)).toEqual(['closed']);
    expect(notices).not.toHaveBeenCalled();
    expect(stored(dir, 'inbox.json').retired[0]).toContain('done');
    svc.close();
    const files = ['settings.json', 'state.json', 'inbox.json', log];
    const before = files.map(f => fs.statSync(path.join(dir, f)).mtimeMs);
    new Service(new Store(dir), () => {}).close();
    expect(files.map(f => fs.statSync(path.join(dir, f)).mtimeMs)).toEqual(before);
});
test('inbox: language switch and identical detail do not reopen closed items', () => {
    const notify = vi.fn(),
        box = new Inbox(root(), notify),
        m = msg('thread.new');
    box.add({ kind: 'done', key: 'x', title: 'X', ...fields('detail', m) });
    box.close(() => true);
    notify.mockClear();
    setLanguage('en');
    box.revise(box.items[0], structuredClone(m));
    expect(box.items[0].state).toBe('closed');
    expect(notify).not.toHaveBeenCalled();
});
test('notifications: flush uses the current German brand and kind', () => {
    const emit = vi.fn(),
        q = new NoticeQueue(
            () => defaults().notify,
            () => false,
            emit,
            () => {},
        );
    const box = new Inbox(root(), i => q.add(i));
    box.add({ kind: 'missing', key: 'key', title: 'X', ...fields('detail', msg('thread.new')) });
    setLanguage('de');
    q.flush();
    expect(emit.mock.calls[0][0]).toMatchObject({
        title: 'CoopLand · Ergebnisse fehlen',
        body: 'X: Neuer Verlauf',
    });
});
function service(lang: Lang) {
    const dir = root();
    vi.stubEnv('COOPLAND_LANG', lang);
    vi.stubEnv('COOPLAND_DATA', dir);
    const s = new Service(new Store(dir), () => {});
    const project = s.project(dir),
        i = s.db.settings.islands[0];
    s.settings({
        ...s.db.settings,
        checkpoints: { ...s.db.settings.checkpoints, enabled: false },
        islands: s.db.settings.islands.map((v, n) => ({ ...v, name: 'Island ' + n })),
    });
    const th = s.thread(s.create(project, i.id));
    return { s, project, i, th };
}
test('activity: switching languages mid-turn does not append a duplicate label', () => {
    const { s, th } = service('zh-TW');
    try {
        vi.stubEnv('COOPLAND_SCENARIO', 'silent');
        s.send(th.id, 'Wait', th.options);
        const n = s.active.get(th.id)!.n;
        n.emit('reasoning.delta', { count: 1 });
        const labels = () => s.db.logs[th.id].filter(e => e.kind === 'activity');
        const count = labels().length;
        s.settings({ ...s.db.settings, language: 'en' });
        n.emit('reasoning.delta', { count: 2 });
        expect(labels()).toHaveLength(count);
        expect(text('en', labels().at(-1)!.data, 'label')).toBe('Thinking');
    } finally {
        s.close();
    }
});
test.each(['en', 'zh-CN'] as const)('agent prompts: planning, assignment and relay in %s', lang => {
    const { s, project, i, th } = service(lang);
    try {
        const send = vi.spyOn(s, 'send').mockReturnValue('00000000-0000-4000-8000-000000000001');
        const id = s.tasks.command({
            op: 'create',
            project,
            island: i.id,
            title: 'Check',
            goal: 'Run tests',
        }) as string;
        const task = s.tasks.task(id);
        s.tasks.command({ op: 'plan', task: id });
        const a: Assignment = {
            ...fresh(i.id),
            id: 'a',
            task: id,
            title: 'Review',
            brief: 'Read files',
            attempts: [],
        };
        const outputs = [
            send.mock.calls[0][1],
            s.tasks.prompt(task, a),
            summary({ ...th, title: 'Review' }, 'Island', [], ['Verify'], [], 'X:/demo'),
        ];
        expect(outputs[0]).toContain('dependsOn');
        for (const out of outputs) {
            expect(out).not.toMatch(
                lang === 'en' ? /[\u3400-\u9fff]/ : /[檔讀請這體規協調嶼標題執預徑權並後]/,
            );
            expect(out.length).toBeGreaterThan(30);
        }
    } finally {
        s.close();
    }
});
test('resume: send French default but preserve custom text', () => {
    const { s, th } = service('fr');
    try {
        s.db.add(th.id, 'turn', 'turn.ended', { status: 'limit' });
        const send = vi.spyOn(s, 'sendContinuation').mockReturnValue('00000000-0000-4000-8000-000000000002');
        for (const saved of [t('zh-TW', 'quota.resumeText'), 'Keep this exact text.']) {
            s.settings({ ...s.db.settings, quota: { ...s.db.settings.quota!, resumeText: saved } });
            s.limits.resume(th);
            expect(send.mock.calls.at(-1)![1]).toBe(
                saved.startsWith('Keep') ? saved : t('fr', 'quota.resumeText'),
            );
        }
    } finally {
        s.close();
    }
});

test('singular and plural copy: English, French and German counts and token units', () => {
    const cases = [
        [
            'en',
            [
                'Attempt 1',
                'Attempt 2',
                '1 active turn',
                '2 active turns',
                '1 question',
                '2 questions',
                '1 file',
                '2 files',
                '1 token',
                '2 tokens',
            ],
        ],
        [
            'fr',
            [
                'Tentative 1',
                'Tentative 2',
                '1 tour actif',
                '2 tours actifs',
                '1 question',
                '2 questions',
                '1 fichier',
                '2 fichiers',
                '1 token',
                '2 tokens',
            ],
        ],
        [
            'de',
            [
                'Versuch 1',
                'Versuch 2',
                '1 aktive Runde',
                '2 aktive Runden',
                '1 Frage',
                '2 Fragen',
                '1 Datei',
                '2 Dateien',
                '1 Token',
                '2 Token',
            ],
        ],
    ] as const;
    for (const [l, expected] of cases) {
        const actual = [
            'count.attempt',
            'count.active',
            'count.questions',
            'count.files',
            'count.tokens',
        ].flatMap(key => [1, 2].map(n => tn(l, key, n, { value: n })));
        expect(actual).toEqual(expected);
    }
    expect(trayTip('en', 3, 2)).toBe('CoopLand · 3 items need attention · 2 active turns');
    expect(say('fr', counted('count.questions', 0))).toBe('0 question');
});
test('M5 quota: exact built-in labels only, new metadata and custom names survive', () => {
    const w = (label: string) => ({ label });
    for (const [raw, key] of [
        ['每週', 'quota.weekly'],
        ['5 小時', 'quota.5Hours'],
    ]) {
        const v = w(raw);
        legacyQuotaWindow(v);
        expect(text('de', v, 'label')).toBe(t('de', key));
        expect(v.label).toBe(raw);
    }
    for (const raw of ['Other 每週', '5 小時 ', 'Custom']) {
        const v = w(raw);
        legacyQuotaWindow(v);
        expect(v).toEqual({ label: raw });
    }
    const newer = { label: '每週', labelMsg: msg('thread.new') };
    legacyQuotaWindow(newer);
    expect(newer.labelMsg.code).toBe('thread.new');
});
test('M5 status bar: localize exact App labels and leave dynamic activities intact', () => {
    setLanguage('de');
    const row = (label: string) => ({
        kind: 'activity' as const,
        seq: 1,
        at: 1,
        threadId: 't',
        data: { label },
    });
    expect(view([row('完成')]).activity).toBe(t('de', 'chat.done'));
    expect(view([row('已停止')]).activity).toBe(t('de', 'inbox.stopped'));
    expect(view([row('正在改 src/a.ts')]).activity).toBe('正在改 src/a.ts');
    expect(activityMessage({ label: '完成 ' })).toBe('完成 ');
    expect(view([row('出錯：額度')]).activity).toBe(t('de', 'chat.error') + t('de', 'kind.quota'));
    expect(view([row('出錯：自訂原因')]).activity).toBe('出錯：自訂原因');
});

test('all plural templates: singular and plural branches resolve their full arguments in six languages', () => {
    for (const lang of ['en', 'fr', 'de', 'es', 'ja', 'ko'] as const) {
        const c: Record<string, string> = catalogs[lang];
        for (const one of Object.keys(c).filter(k => k.endsWith('.one'))) {
            const key = one.slice(0, -4);
            for (const n of [1, 2]) {
                const raw = c[key + (n === 1 ? '.one' : '.other')];
                expect(raw).toBeTruthy();
                const args = Object.fromEntries(
                    [...raw.matchAll(/\{(\w+)\}/g)].map(([, k]) => [k, k === 'n' ? n : k.toUpperCase()]),
                );
                expect(tn(lang, key, n, args)).toBe(raw.replace(/\{(\w+)\}/g, (_, k) => String(args[k])));
            }
        }
    }
});
