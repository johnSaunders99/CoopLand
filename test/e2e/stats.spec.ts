import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base, screens, test } from './desktop';
import { t } from '../../src/shared/i18n';

const root = () => fs.mkdtempSync(path.join(base, 'm7-stats-'));
async function turn(p: Page, project: string, provider: 'codex' | 'claude', effort: string) {
    const thread = await p.evaluate(
        async ({ project, provider, effort }) => {
            const a = window.coop,
                island = (await a.snapshot()).settings.islands.find(i => i.provider === provider)!;
            const id = await a.create(project, island.id);
            await a.send(id, '[[fake:plain]]', { permission: 'ask', model: '', effort });
            return id;
        },
        { project, provider, effort },
    );
    await expect
        .poll(() =>
            p.evaluate(
                async id =>
                    (await window.coop.snapshot()).logs[id]?.some(
                        e => e.kind === 'turn.ended' && e.data.status === 'completed',
                    ),
                thread,
            ),
        )
        .toBe(true);
}
test('statistics match the ledger, honor both filters, and switch language', async ({ desktop }) => {
    const dir = root(),
        p = await desktop.open(dir, 'plain', true);
    const project = await p.evaluate(async () => {
        const a = window.coop,
            s = await a.snapshot();
        await a.settings({ ...s.settings, checkpoints: { ...s.settings.checkpoints, enabled: false } });
        return (await a.project())!;
    });
    // Backdate the isolated main-process clock for one real fake-provider turn.
    await desktop.application().evaluate(() => {
        const env = globalThis as typeof globalThis & { originalNow?: () => number };
        env.originalNow = Date.now;
        Date.now = () => env.originalNow!() - 45 * 86400000;
    });
    try {
        await turn(p, project, 'codex', 'max');
    } finally {
        await desktop.application().evaluate(() => {
            const env = globalThis as typeof globalThis & { originalNow?: () => number };
            Date.now = env.originalNow!;
            delete env.originalNow;
        });
    }
    await turn(p, project, 'codex', 'high');
    const second = path.join(dir, 'project-b');
    fs.mkdirSync(second);
    await desktop.application().evaluate((_, dir) => {
        process.env.COOPLAND_TEST_PROJECT = dir;
    }, second);
    const projectB = await p.evaluate(async () => (await window.coop.project())!);
    await turn(p, projectB, 'claude', 'low');
    await p.getByTestId('open-stats').click();
    const stats = p.locator('.stats-page'),
        numbers = stats.locator('.stats-total dd');
    await expect(numbers.nth(0)).toHaveText('2');
    const amount = await numbers.nth(1).innerText();
    const today = stats.locator('.stats-heat rect').last();
    await expect(today).not.toHaveAttribute('data-level', '0');
    await expect(today.locator('title')).toContainText(amount);
    await stats.getByRole('link', { name: t('zh-TW', 'stats.ledger') }).click();
    const row = p.locator('.scrollbook tbody tr').last();
    await expect(row.locator('td').nth(0)).toHaveText('2');
    await expect(row.locator('td').nth(6)).toHaveText(amount);
    await p.getByTestId('open-stats').click();
    await stats.locator('select').first().selectOption('365');
    await expect(numbers.first()).toHaveText('3');
    await stats.locator('select').nth(1).selectOption(projectB);
    await expect(numbers.first()).toHaveText('1');
    await expect(stats.locator('.stats-bars .panel').first().locator('.stats-bar')).toHaveCount(1);
    await stats.locator('select').nth(1).selectOption(project);
    await expect(numbers.first()).toHaveText('2');
    await stats.locator('select').nth(1).selectOption('');
    await stats.locator('select').first().selectOption('30');
    await stats.locator('details summary').click();
    await expect(stats.locator('details tbody tr')).toHaveCount(30);
    await stats.locator('details summary').click();
    // 1.5.0 work chronicle: picking today summarizes its two turns locally; the 45-day-old one is not counted.
    await today.click();
    const chron = stats.getByTestId('chronicle');
    await expect(chron).toContainText(
        t('zh-TW', 'chronicle.turns', { n: '2', done: '2', failed: '0', limit: '0' }),
    );
    await expect(chron).toContainText(t('zh-TW', 'chronicle.note'));
    // 12/11 手記: the day's own note saves to journal.json after a pause; export (simulation) writes journal-export.md.
    const note = chron.getByTestId('journal');
    await note.fill('今天把群聊島的設計定了。');
    await expect
        .poll(
            () =>
                fs.existsSync(path.join(dir, 'journal.json')) &&
                fs.readFileSync(path.join(dir, 'journal.json'), 'utf8').includes('群聊島'),
            { timeout: 5000 },
        )
        .toBe(true);
    await chron.scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(screens, 'stats-chronicle-zh-TW.png') });
    await chron.getByRole('button', { name: t('zh-TW', 'journal.export') }).click();
    await expect
        .poll(
            () =>
                fs.existsSync(path.join(dir, 'journal-export.md')) &&
                fs.readFileSync(path.join(dir, 'journal-export.md'), 'utf8'),
        )
        .toContain('今天把群聊島的設計定了。');
    await chron.getByRole('button', { name: t('zh-TW', 'chat.close') }).click();
    await expect(chron).toHaveCount(0);
    await p.screenshot({ path: path.join(screens, 'm7-stats-zh-TW.png') });
    await p.evaluate(async () => {
        const a = window.coop,
            s = await a.snapshot();
        await a.settings({ ...s.settings, language: 'de' });
    });
    await expect(stats.getByRole('heading', { name: 'Statistik', exact: true })).toBeVisible();
    await p.screenshot({ path: path.join(screens, 'm7-stats-de.png') });
    // F2: in AGENT mode the life page opens from the statistics page (the sidebar keeps its three pages).
    await p.getByTestId('stats-life').click();
    await expect(p.getByTestId('life-page')).toBeVisible();
    await expect(p.locator('.workspace-pages button')).toHaveCount(3);
});
test('expand a real assignment, zoom the approval wait, restore the time axis', async ({ desktop }) => {
    const p = await desktop.open(root(), 'plain', true);
    await p.evaluate(async () => {
        const a = window.coop,
            project = (await a.project())!,
            island = (await a.snapshot()).settings.islands[0].id;
        const task = (await a.task({
            op: 'create',
            title: '時間軸驗證',
            goal: '檢查批准',
            project,
        })) as string;
        await a.task({
            op: 'draft',
            task,
            assignments: [
                {
                    key: 'A',
                    title: '檢查檔案',
                    brief: '[[fake:approval]]',
                    island,
                    writeScope: [],
                    deliverables: [],
                    dependsOn: [],
                    effort: 'high',
                    gate: 'auto',
                    permission: 'ask',
                },
            ],
        });
        await a.task({ op: 'approve', task });
    });
    await p.getByRole('button', { name: /● 時間軸驗證/ }).click();
    await p.getByTestId('board-more').click();
    const card = p.locator('.workcard[data-key="A"]');
    const allow = card.getByRole('button', { name: '允許', exact: true });
    await expect(allow).toBeVisible();
    // Advance only this disposable Electron instance; no three-minute real sleep.
    await desktop.application().evaluate(() => {
        const base = Date.now;
        Date.now = () => base() + 180000;
    });
    await allow.click();
    await p.getByTestId('ended-toggle').click();
    await expect(card.locator('.work-status')).toHaveText('完成');
    await p.locator('.taskmore summary').filter({ hasText: '時間軸' }).click();
    const toggle = p.locator('.lane-toggle').first();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const detail = p.locator('.timeline-detail').first(),
        svg = detail.locator('svg');
    for (const selector of ['.turn-span', '.call-mark', '.tool-span', '.approval-span', '.detail-pause'])
        await expect(svg.locator(selector).first()).toBeVisible();
    const ticks = () =>
        svg.locator('.detail-tick').evaluateAll(xs => xs.map(x => Number(x.getAttribute('data-at'))));
    const before = await ticks(),
        full = Number(await svg.getAttribute('data-span'));
    const box = (await svg.boundingBox())!;
    await p.mouse.move(box.x + box.width * 0.7, box.y + 25);
    for (let i = 0; i < 3; i++) await p.mouse.wheel(0, -100);
    await expect.poll(async () => Number(await svg.getAttribute('data-span'))).toBeLessThan(full);
    await expect
        .poll(async () => {
            const t = await ticks();
            return t[1] - t[0];
        })
        .toBeLessThan(before[1] - before[0]);
    await detail.getByRole('button', { name: '全部' }).click();
    expect(await ticks()).toEqual(before);
    await detail.scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(screens, 'm7-stats-timeline.png') });
    await detail.locator('.detail-turns button').first().click();
    await expect(p.locator('.conversation [data-turn]').first()).toBeVisible();
});
test('recorded child reply and Read belong to the Agent disclosure, not the main conversation', async ({
    desktop,
}) => {
    const p = await desktop.open(root(), 'subagent', true);
    await p.locator('.addProject').click();
    await p.getByLabel('島', { exact: true }).selectOption({ label: 'Claude 島' });
    await p.getByLabel('訊息', { exact: true }).fill('[[fake:subagent]]');
    await p.getByRole('button', { name: '送出 ↑' }).click();
    await p.locator('.approval').getByRole('button', { name: '允許', exact: true }).click();
    // The subagent is one row in the conversation; its own reply and tool calls appear only in the work panel.
    const agent = p.locator('.conversation [data-testid="work-line"]');
    await expect(agent).toHaveCount(1);
    await expect(agent).toContainText('Read notes.txt first line');
    await expect(p.locator('.conversation > .bubble.assistant')).toHaveCount(1);
    await expect(p.locator('.conversation .bubble.assistant p')).toHaveText('beta');
    await expect(p.locator('.conversation .child-message')).toHaveCount(0);
    await agent.locator('.work-open').click();
    const panel = p.getByTestId('panel-detail');
    await expect(panel.locator('.child-message')).toHaveText('beta');
    await expect(panel.locator('details[data-tool-type="agent"] > summary')).toHaveText('呼叫內容');
    await expect(panel.locator('details[data-tool-type="read"] > summary')).toContainText('notes.txt');
});
