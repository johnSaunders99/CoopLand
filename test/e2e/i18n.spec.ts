import { sidebarOverflow } from './sidebar-bounds';
import { inboxNow } from '../../src/shared/task-result';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { test, base, screens, type Desktop } from './desktop';
import { languages, t, trayTip, htmlLanguage, type Lang } from '../../src/shared/i18n';
const system: Record<Lang, string> = {
    'zh-TW': 'zh-HK',
    'zh-CN': 'zh-CN',
    en: 'pt-BR',
    fr: 'fr-CA',
    de: 'de-AT',
    es: 'es-MX',
    ja: 'ja-JP',
    ko: 'ko-KR',
};
const root = () => fs.mkdtempSync(path.join(base, 'i18n-'));
const readNotices = (dir: string) => {
    const file = path.join(dir, 'notifications.jsonl');
    return fs.existsSync(file)
        ? fs
              .readFileSync(file, 'utf8')
              .split('\n')
              .filter(Boolean)
              .map(v => JSON.parse(v))
        : [];
};
// 2026-12-11: this layout check failed about every second run while another session drove a desktop app with
// computer use on the same screen (the test window was hidden, so resizes were dropped and screenshots timed out);
// 3 runs out of 3 passed once that stopped. Run E2E with nobody driving the desktop. The resize goes to the main
// window by its minimum width (getAllWindows() order is not fixed) and is repeated inside the poll, which helps
// with brief interruptions but cannot stop a hidden window.
const resize = (d: Desktop, w: number, h: number) =>
    d.application().evaluate(
        ({ BrowserWindow }, [w, h]) => {
            const all = BrowserWindow.getAllWindows(),
                win = all.find(x => x.getMinimumSize()[0] >= 800) ?? all[0];
            if (win.isMaximized()) win.unmaximize();
            win.setContentSize(w, h);
        },
        [w, h],
    );
async function chrome(p: Page, d: Desktop, l: Lang, n = 0) {
    const L = (k: string) => t(l, k);
    await expect(p.locator('html')).toHaveAttribute('lang', htmlLanguage(l));
    await expect(p).toHaveTitle(L('brand.name'));
    await expect
        .poll(() =>
            d.application().evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()),
        )
        .toBe(L('brand.name'));
    await expect(p.locator('.prefs')).toHaveText(L('chat.islandSettings'));
    await expect(p.getByRole('button', { name: L('chat.addProject'), exact: true }).first()).toBeVisible();
    await expect
        .poll(() => d.application().evaluate(() => (globalThis as any).coopTest().labels))
        .toEqual([
            L('tray.open'),
            t(l, 'tray.inbox', { n }),
            L('float.title'),
            L('tray.dnd'),
            L('tray.quit38'),
        ]);
    await expect
        .poll(() => d.application().evaluate(() => (globalThis as any).coopTest().tooltip))
        .toBe(trayTip(l, n, 0));
}
async function shot(p: Page, l: Lang, name: string, full = true) {
    expect(await p.evaluate(sidebarOverflow)).toEqual([]);
    const errors = await p.evaluate(
        ({ full, lang }) => {
            const bad: string[] = [],
                ctx = document.createElement('canvas').getContext('2d')!;
            const visible = (e: HTMLElement) => {
                const r = e.getBoundingClientRect();
                return (
                    e.checkVisibility() &&
                    r.width > 0 &&
                    r.height > 0 &&
                    r.right > 0 &&
                    r.left < innerWidth &&
                    r.bottom > 0 &&
                    r.top < innerHeight
                );
            };
            for (const el of Array.from(
                document.querySelectorAll<HTMLElement>(
                    'button,a,label,th,h1,h2,h3,h4,select,[role=tab],aside nav>*',
                ),
            )) {
                if (!visible(el)) continue;
                const box = el.getBoundingClientRect(),
                    parent = el.parentElement!,
                    style = getComputedStyle(el);
                if (
                    full &&
                    ((el.clientWidth > 0 &&
                        el.scrollWidth > el.clientWidth + 1 &&
                        style.textOverflow !== 'ellipsis') ||
                        box.right > parent.getBoundingClientRect().right + 1)
                )
                    bad.push(el.tagName + ': overflow: ' + el.innerText);
                if (!el.matches('button,label,th,h1,h2,h3,h4')) continue;
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    if (node.parentElement?.closest('select,textarea,button,label,th,h1,h2,h3,h4') !== el)
                        continue;
                    const str = node.textContent || '';
                    // Director fix 2026-12-07: breaking a line between CJK characters is normal typesetting, so in Chinese and Japanese only
                    // Latin-script runs are checked. Korean keeps words whole (word-break: keep-all), so Hangul words are checked too.
                    // Ellipsis lines report duplicate rects in Chromium, so count distinct lines.
                    // A line break right after a hyphen (Codex-|Insel) is a normal break opportunity, not a split word.
                    const spans = Array.from(
                        str.matchAll(
                            lang.startsWith('zh') || lang === 'ja'
                                ? /[\p{Script=Latin}\p{Nd}]+/gu
                                : lang === 'ko'
                                  ? /[\p{Script=Hangul}\p{Script=Latin}\p{Nd}]+/gu
                                  : /[^\s\-‐]+/gu,
                        ),
                        x => [x.index!, x[0]] as const,
                    );
                    for (const [at, word] of spans) {
                        const r = document.createRange();
                        r.setStart(node, at);
                        r.setEnd(node, at + word.length);
                        if (
                            new Set(
                                Array.from(r.getClientRects())
                                    .filter(x => x.width > 0)
                                    .map(x => Math.round(x.top)),
                            ).size > 1
                        )
                            bad.push(el.tagName + ' splits “' + word + '”: ' + str);
                    }
                }
            }
            if (full) {
                for (const el of Array.from(
                    document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
                        'footer input,footer select,.taskprefs input[placeholder],.settings .fields select',
                    ),
                )) {
                    if (
                        !visible(el) ||
                        (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type))
                    )
                        continue;
                    const css = getComputedStyle(el),
                        content =
                            el instanceof HTMLSelectElement
                                ? el.selectedOptions[0]?.text
                                : el.placeholder || el.value;
                    if (!content) continue;
                    ctx.font = [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].join(' ');
                    // Director fix 2026-12-07: only a select's arrow is always shown; number spinners and datalist arrows appear on hover.
                    const affordance = el instanceof HTMLSelectElement ? 18 : 0;
                    const room =
                            el.clientWidth -
                            parseFloat(css.paddingLeft) -
                            parseFloat(css.paddingRight) -
                            affordance,
                        need = ctx.measureText(content).width;
                    if (need > room + 1)
                        bad.push(
                            el.tagName +
                                ' clips “' +
                                content +
                                '”: ' +
                                need.toFixed(1) +
                                ' > ' +
                                room.toFixed(1),
                        );
                }
                if (document.documentElement.scrollWidth > innerWidth)
                    bad.push('page has horizontal overflow');
            }
            return bad;
        },
        { full, lang: l },
    );
    expect(errors, l + ': ' + name).toEqual([]);
    await p.screenshot({ path: path.join(screens, 'i18n-' + l + '-' + name + '.png') });
}
for (const l of languages)
    test(`populated pages, tray, notification and layout: ${l}`, async ({ desktop }) => {
        const dir = root(),
            p = await desktop.open(dir, 'plain', true, { language: system[l], unfocused: true });
        await chrome(p, desktop, l);
        await p.locator('.addProject').click();
        await expect
            .poll(() => p.evaluate(async () => (await window.coop.snapshot()).state.projects.length))
            .toBe(1);
        const ids = await p.evaluate(async () => {
            const api = window.coop,
                s = await api.snapshot(),
                i = s.settings.islands[0],
                project = s.state.projects[0].id;
            await api.settings({ ...s.settings, checkpoints: { ...s.settings.checkpoints, enabled: false } });
            const thread = await api.create(project, i.id);
            await api.send(thread, 'Inspect sample files [[fake:edit]]', {
                model: '',
                effort: 'high',
                permission: 'ask',
            });
            return { thread, project, island: i.id };
        });
        await expect
            .poll(() =>
                p.evaluate(
                    async id =>
                        (await window.coop.snapshot()).logs[id]?.some(
                            e => e.kind === 'turn.ended' && e.data.status === 'completed',
                        ),
                    ids.thread,
                ),
            )
            .toBe(true);
        await p.evaluate(async ({ project, island }) => {
            const api = window.coop,
                task = (await api.task({
                    op: 'create',
                    title: 'Release checklist',
                    goal: 'Review two samples',
                    project,
                }))!;
            await api.task({
                op: 'settings',
                task,
                title: 'Release checklist',
                autoDispatch: false,
                reportToCoordinator: false,
                maxParallel: 1,
            });
            const a = {
                key: 'A',
                title: 'Check sample',
                brief: 'Inspect sample [[fake:plain]]',
                island,
                effort: 'high',
                permission: 'ask' as const,
                gate: 'auto' as const,
                writeScope: [],
                deliverables: [],
                dependsOn: [],
            };
            await api.task({
                op: 'draft',
                task,
                assignments: [a, { ...a, key: 'B', title: 'Review notes', dependsOn: ['A'] }],
            });
            await api.task({ op: 'approve', task });
            const first = (await api.snapshot()).state.tasks.find(x => x.id === task)!.assignments[0];
            await api.task({ op: 'action', action: 'dispatch', task, assignment: first.id });
            await api.quota(island, 'refresh');
        }, ids);
        await expect
            .poll(() =>
                p.evaluate(async () => {
                    const s = await window.coop.snapshot();
                    return s.state.tasks[0].assignments[0].attempts.at(-1)?.status;
                }),
            )
            .toBe('completed');
        // Viewing the first thread closes its completion item. Keep two other genuine items open for the inbox screenshot.
        for (const title of ['Review notes', 'Review summary']) {
            const id = await p.evaluate(
                async ({ project, island, title }) => {
                    const api = window.coop,
                        id = await api.create(project, island);
                    await api.send(id, title + ' [[fake:plain]]', {
                        permission: 'ask',
                        effort: '',
                        model: '',
                    });
                    return id;
                },
                { ...ids, title },
            );
            await expect
                .poll(() =>
                    p.evaluate(
                        async id =>
                            (await window.coop.snapshot()).inbox.some(
                                i => i.thread === id && i.kind === 'done',
                            ),
                        id,
                    ),
                )
                .toBe(true);
        }
        await expect
            .poll(() => readNotices(dir).some(n => n.title.startsWith(t(l, 'brand.prefix'))), {
                timeout: 10000,
            })
            .toBe(true);
        await chrome(p, desktop, l, inboxNow(await p.evaluate(() => window.coop.snapshot())).length);
        const thread = () =>
                p.locator('aside button.thread').filter({ hasText: 'Inspect sample files' }).click(),
            task = () => p.locator('aside .task-link').filter({ hasText: 'Release checklist' }).click();
        /* Director fix 2026-12-07: the task's thread button also matched */ await thread();
        await p.getByTestId('activity-log').first().locator(':scope > summary').click();
        await expect(p.locator('details.tool').first()).toBeVisible();
        await expect(p.locator('.receipt').last()).toContainText(/token|トークン|토큰/i);
        await shot(p, l, 'thread');
        await task();
        await p.getByTestId('board-more').click();
        await expect(p.locator('.board h4 > span:first-child')).toHaveText(t(l, 'inbox.needsAttention'));
        const ended = p.getByTestId('ended-toggle');
        await expect(ended).toContainText(t(l, 'board.ended'));
        await expect(ended).toHaveAttribute('aria-expanded', 'false');
        await ended.click();
        await expect(p.locator('[data-key=A] .work-status')).toHaveText(t(l, 'chat.done'));
        await expect(p.locator('.board section').first().locator('[data-key=B]')).toBeVisible();
        await shot(p, l, 'task');
        await p.locator('.inboxlink').click();
        const history = p.getByTestId('inbox-history');
        await expect(history).not.toHaveAttribute('open', '');
        await history.locator(':scope > summary').click();
        await expect(history.locator('.inboxrow,.inbox-done-group').first()).toBeVisible();
        await shot(p, l, 'inbox');
        await p.locator('.quota-nav button').first().click();
        await expect(p.locator('.quota-cards')).toContainText(/\d+(?:[.,]\d+)?\s*%/);
        await shot(p, l, 'quota');
        await p.locator('.prefs').click();
        await expect(p.locator('.settings h1')).toHaveText(t(l, 'settings.islandSettings'));
        await shot(p, l, 'settings');
        await expect
            .poll(
                async () => {
                    await resize(desktop, 820, 600);
                    return p.evaluate(() => innerWidth);
                },
                { timeout: 15000 },
            )
            .toBe(820);
        await expect.poll(() => p.evaluate(sidebarOverflow)).toEqual([]);
        if (l === 'de') {
            await thread();
            await shot(p, l, 'small-thread', false);
            await task();
            await shot(p, l, 'small-task', false);
        }
    });
test('change language live and switch back', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain', true, { language: 'zh-TW' });
    await p.locator('.prefs').click();
    await expect(p.locator('.settings h1')).toHaveText(t('zh-TW', 'settings.islandSettings'));
    await p.getByTestId('settings-tab-general').click();
    for (const l of ['en', 'zh-TW'] as const) {
        await p.locator('.settings select').first().selectOption(l);
        await chrome(p, desktop, l);
        await expect(p.getByTestId('settings-tab-general')).toHaveText(t(l, 'settings.tabGeneral'));
        expect(await p.evaluate(async () => (await window.coop.snapshot()).settings.language)).toBe(l);
    }
});
test('M5 logs stay verbatim and monitor remains quiet', async ({ desktop }) => {
    const dir = root();
    fs.cpSync('test/fixtures/legacy-m5', dir, { recursive: true });
    const count = JSON.parse(fs.readFileSync(path.join(dir, 'inbox.json'), 'utf8')).items.length,
        p = await desktop.open(dir, 'plain', true, { language: 'pt-BR', minuteMs: 100, unfocused: true });
    await expect(p.locator('html')).toHaveAttribute('lang', 'en');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).language).toBe('en');
    await expect(p.locator('.status')).toHaveText('正在改 src/a.ts');
    const ticks = () => desktop.application().evaluate(() => (globalThis as any).coopTest().ticks as number);
    const start = await ticks();
    await expect.poll(ticks).toBeGreaterThanOrEqual(start + 2);
    await p.waitForTimeout(2100);
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-general').click();
    await p.locator('.settings select').first().selectOption('de');
    await expect(p.locator('html')).toHaveAttribute('lang', 'de');
    const quota = p.locator('.quota-nav');
    await expect(quota).toContainText(t('de', 'delivery.remaining'));
    await expect(quota).not.toContainText(t('de', 'quota.weekly'));
    await expect(quota).not.toContainText(t('de', 'quota.5Hours'));
    await expect(quota.locator('progress')).toHaveCount(0);
    await quota.locator('.quota-row').first().click();
    await expect(p.locator('dialog.quota-popover')).toContainText(t('de', 'delivery.noReading'));
    await p.keyboard.press('Escape');
    await p.locator('aside button.thread').filter({ hasText: 'Archive' }).click();
    await expect(p.locator('.status')).toHaveText(t('de', 'chat.done'));
    expect(readNotices(dir)).toHaveLength(0);
    expect(await p.evaluate(async () => (await window.coop.snapshot()).inbox.length)).toBe(count);
});
