import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base, screens, test, type Desktop } from './desktop';
import { languages, t, htmlLanguage } from '../../src/shared/i18n';

const root = () => fs.mkdtempSync(path.join(base, 'm7-float-'));
async function floating(d: Desktop) {
    const found = () =>
        d
            .application()
            .windows()
            .find(w => w.url().endsWith('#float'));
    await expect.poll(() => !!found()).toBe(true);
    const p = found()!;
    await expect(p.locator('.float-tag').first()).toBeVisible();
    return p;
}
const visible = (d: Desktop) =>
    d
        .application()
        .evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some(
                w => w.webContents.getURL().endsWith('#float') && w.isVisible(),
            ),
        );
// Director fix 2026-12-07: Windows dropped the float's topmost flag after its first show and after an island click.
const onTop = (d: Desktop) =>
    d.application().evaluate(
        ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()
                .find(w => w.webContents.getURL().endsWith('#float'))
                ?.isAlwaysOnTop() ?? false,
    );
const floatPosition = (d: Desktop) =>
    d.application().evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
            .find(w => w.webContents.getURL().endsWith('#float'))!
            .getPosition(),
    );
// Fake mode only: main reads this pretend cursor instead of the OS cursor while the grip is held.
const cursor = (d: Desktop, x: number, y: number) =>
    d.application().evaluate(
        (_e, [x, y]) => {
            (globalThis as any).coopCursor = () => ({ x, y });
        },
        [x, y],
    );
const nativeMain = (d: Desktop, op: 'show' | 'hide' | 'minimize' | 'restore') =>
    d.application().evaluate(({ BrowserWindow }, op) => {
        const w = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().endsWith('#float'))!;
        w[op]();
    }, op);
async function enable(p: Page, always = false) {
    await p.locator('.prefs').click();
    await p.getByTestId('settings-tab-notify').click();
    await p.getByTestId('float-enabled').click();
    await expect
        .poll(() => p.evaluate(async () => (await window.coop.snapshot()).settings.float.enabled))
        .toBe(true);
    // The page saves the whole float object from its rendered settings; wait for the re-render before the next change.
    await expect(p.getByTestId('float-enabled')).toBeChecked();
    if (always) await p.getByTestId('float-when').selectOption('always');
}
const shot = (p: Page, name: string) =>
    p.screenshot({ path: path.join(screens, 'm7-float-' + name + '.png'), omitBackground: true });

test('default off, hidden or minimized, restored, and always visible without opening the main window', async ({
    desktop: d,
}) => {
    const p = await d.open(root(), 'plain');
    expect(
        d
            .application()
            .windows()
            .some(w => w.url().endsWith('#float')),
    ).toBe(false);
    await enable(p);
    await expect(p.getByTestId('float-when')).toHaveValue('hidden');
    expect(await visible(d)).toBe(false);
    await nativeMain(d, 'hide');
    await floating(d);
    await expect.poll(() => visible(d)).toBe(true);
    await nativeMain(d, 'show');
    await expect.poll(() => visible(d)).toBe(false);
    await nativeMain(d, 'minimize');
    await expect.poll(() => visible(d)).toBe(true);
    await nativeMain(d, 'restore');
    await expect.poll(() => visible(d)).toBe(false);
    await p.getByTestId('float-when').selectOption('always');
    await expect.poll(() => visible(d)).toBe(true);
    await expect.poll(() => onTop(d)).toBe(true);
    await p.getByTestId('float-enabled').click();
    await expect.poll(() => visible(d)).toBe(false);
});

test('only the painted islands catch the mouse; both renderer identities are enforced', async ({
    desktop: d,
}) => {
    const p = await d.open(root(), 'plain');
    await enable(p, true);
    const f = await floating(d);
    const ignores = () =>
        d.application().evaluate(() => (globalThis as any).coopTest().floatIgnoresMouse as boolean);
    const move = (x: number, y: number) =>
        f.evaluate(
            ([x, y]) =>
                document
                    .elementFromPoint(x, y)!
                    .dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true })),
            [x, y],
        );
    const painted = () =>
        f.evaluate(() => {
            const c = document.querySelector('canvas')!,
                r = c.getBoundingClientRect(),
                ctx = c.getContext('2d')!;
            // Center of the first island, below the character's feet.
            const x = 64,
                y = 142;
            return ctx.getImageData(
                Math.floor((x * c.width) / r.width),
                Math.floor((y * c.height) / r.height),
                1,
                1,
            ).data[3]
                ? [r.x + x, r.y + y]
                : null;
        });
    await expect.poll(painted).not.toBeNull();
    const [x, y] = (await painted())!;
    await move(x, y);
    await expect.poll(ignores).toBe(false);
    await move(3, 3);
    await expect.poll(ignores).toBe(true);
    await shot(f, 'idle');
    const rejected = () => t('zh-TW', 'app.unauthorizedSource');
    await expect(
        f.evaluate(() => window.coop.send('bad', 'test', { permission: 'ask', effort: '', model: '' })),
    ).rejects.toThrow(rejected());
    await expect(p.evaluate(() => window.coop.floatOpen({ type: 'inbox' }))).rejects.toThrow(rejected());
    await expect(p.evaluate(() => window.coop.floatHit(true))).rejects.toThrow(rejected());
});

test('same approval text and decision as inbox; navigate back to the exact thread', async ({
    desktop: d,
}) => {
    const p = await d.open(root(), 'plain');
    await enable(p, true);
    const thread = await p.evaluate(async () => {
        const a = window.coop,
            s = await a.snapshot(),
            id = await a.create((await a.project())!, s.settings.islands[0].id);
        await a.rename(id, 'Float approval');
        await a.send(id, '[[fake:approval]]', { permission: 'ask', model: '', effort: 'low' });
        return id;
    });
    const f = await floating(d),
        card = f.getByTestId('float-card');
    await p.locator('.inboxlink').click();
    const row = p.locator('.inboxrow[data-kind=approval][data-state=open]');
    await expect(row).toBeVisible();
    await expect(card).toBeVisible();
    const content = await row.locator('.request-content').innerText();
    const command = await p.evaluate(async id => {
        const request = (await window.coop.snapshot()).logs[id].find(e => e.kind === 'approval.requested')!;
        return String(request.data.rawCommand ?? request.data.title);
    }, thread);
    expect(command.trim().length).toBeGreaterThan(0);
    expect(content).toContain(command);
    expect(await card.locator('.request-content').innerText()).toBe(content);
    await expect(card).toContainText('Float approval');
    await shot(f, 'approval');
    await card.getByRole('button', { name: t('zh-TW', 'inbox.allow'), exact: true }).click();
    await expect(card).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect
        .poll(() =>
            p.evaluate(
                async id =>
                    (await window.coop.snapshot()).logs[id].find(e => e.kind === 'turn.ended')?.data.status,
                thread,
            ),
        )
        .toBe('completed');
    await nativeMain(d, 'hide');
    await f
        .locator('.float-art')
        .first()
        .click({ position: { x: 64, y: 106 } });
    await expect
        .poll(() =>
            d.application().evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows()
                    .find(w => !w.webContents.getURL().endsWith('#float'))!
                    .isVisible(),
            ),
        )
        .toBe(true);
    await expect(p.locator('.heading h1')).toContainText('Float approval');
    await expect(p.locator('.receipt')).toContainText(t('zh-TW', 'chat.done'));
    await expect.poll(() => onTop(d)).toBe(true);
    await expect(p.locator('.conversation .approval button')).toHaveCount(0);
    await f.locator('.float-mail').click();
    await expect(p.locator('.inboxpage')).toBeVisible();
});

test('a question received while the float is hidden reappears as open-only, never an answer form', async ({
    desktop: d,
}) => {
    const p = await d.open(root(), 'ask');
    await enable(p);
    await nativeMain(d, 'hide');
    await floating(d);
    await nativeMain(d, 'show');
    await expect.poll(() => visible(d)).toBe(false);
    await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            id = await api.create(
                (await api.project())!,
                s.settings.islands.find(i => i.provider === 'claude')!.id,
            );
        await api.rename(id, 'Question thread');
        await api.send(id, '[[fake:ask]]', { permission: 'ask', model: '', effort: 'low' });
    });
    await expect
        .poll(() =>
            p.evaluate(async () =>
                (await window.coop.snapshot()).inbox.some(i => i.kind === 'question' && i.state === 'open'),
            ),
        )
        .toBe(true);
    await nativeMain(d, 'hide');
    const f = await floating(d),
        card = f.getByTestId('float-card');
    await expect(card).toContainText('Color');
    await expect(card.locator('button')).toHaveText([t('zh-TW', 'float.open')]);
    await card.getByRole('button').click();
    await expect.poll(() => visible(d)).toBe(false);
    await expect(p.locator('.heading')).toContainText('Question thread');
    await expect(p.locator('.conversation .questions')).toBeVisible();
});

test('hiding the float freezes its frame count; showing it restores the inbox approval', async ({
    desktop: d,
}) => {
    const p = await d.open(root(), 'plain');
    await enable(p);
    await nativeMain(d, 'hide');
    const f = await floating(d),
        surface = f.locator('.float-surface'),
        frames = async () => Number(await surface.getAttribute('data-frames'));
    await expect.poll(frames).toBeGreaterThan(0);
    await nativeMain(d, 'show');
    await expect.poll(() => visible(d)).toBe(false);
    const stopped = await frames();
    expect(stopped).toBeGreaterThan(0);
    await new Promise(r => setTimeout(r, 2000));
    expect(await frames()).toBe(stopped);
    const id = await p.evaluate(async () => {
        const api = window.coop,
            s = await api.snapshot(),
            id = await api.create((await api.project())!, s.settings.islands[0].id);
        await api.send(id, '[[fake:approval]]', { permission: 'ask', effort: 'low', model: '' });
        return id;
    });
    await p.locator('.inboxlink').click();
    const row = p.locator('.inboxrow[data-kind=approval][data-state=open]');
    await expect(row).toBeVisible();
    const command = await p.evaluate(async id => {
        const data = (await window.coop.snapshot()).logs[id].find(e => e.kind === 'approval.requested')!.data;
        return String(data.rawCommand ?? data.title);
    }, id);
    const inboxText = await row.locator('.request-content').innerText();
    expect(command.trim().length).toBeGreaterThan(0);
    expect(inboxText).toContain(command);
    expect(await frames()).toBe(stopped);
    await nativeMain(d, 'hide');
    const content = f.getByTestId('float-card').locator('.request-content');
    await expect(content).toBeVisible();
    expect(await content.innerText()).toBe(inboxText);
    await expect.poll(frames).toBeGreaterThan(stopped);
});

test('moving the native window persists DIP coordinates across an application restart', async ({
    desktop: d,
}) => {
    const dir = root(),
        p = await d.open(dir, 'plain');
    await enable(p, true);
    await floating(d);
    const point = await d.application().evaluate(({ BrowserWindow, screen }) => {
        const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#float'))!;
        const { x, y } = screen.getPrimaryDisplay().workArea;
        w.setPosition(x + 33, y + 41);
        return w.getPosition();
    });
    await expect
        .poll(() =>
            p.evaluate(async () => {
                const { x, y } = (await window.coop.snapshot()).settings.float;
                return [x, y];
            }),
        )
        .toEqual(point);
    await d.close();
    await d.open(dir, 'plain');
    await floating(d);
    expect(
        await d.application().evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()
                .find(w => w.webContents.getURL().endsWith('#float'))!
                .getPosition(),
        ),
    ).toEqual(point);
});

// Director fix 2026-12-07: with a real mouse the CSS drag region never caught the press on Windows.
test('holding the grip moves the native window with the cursor, inside the work area, and persists it', async ({
    desktop: d,
}) => {
    const p = await d.open(root(), 'plain');
    await enable(p, true);
    const f = await floating(d);
    const ignores = () =>
        d.application().evaluate(() => (globalThis as any).coopTest().floatIgnoresMouse as boolean);
    const saved = () =>
        p.evaluate(async () => {
            const { x, y } = (await window.coop.snapshot()).settings.float;
            return [x, y];
        });
    const box = (await f.locator('.float-grip').boundingBox())!,
        gx = box.x + box.width / 2,
        gy = box.y + box.height / 2;
    const [x0, y0] = await floatPosition(d);
    // At 125% display scaling a window position goes through physical pixels and can come back 1px off.
    const near = (a: number[], b: number[]) => Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;
    // A real mouse over the float sends its own mousemove (no button held) and mouseleave, which ended the drag or
    // made the float click-through mid-test. Let through only the points this test moves to.
    await f.evaluate(
        points => {
            const block = (e: MouseEvent) => {
                if (
                    e.type === 'mouseleave' ||
                    !points.some(([x, y]) => Math.abs(e.clientX - x) < 1 && Math.abs(e.clientY - y) < 1)
                )
                    e.stopImmediatePropagation();
            };
            window.addEventListener('mousemove', block, true);
            window.addEventListener('mouseleave', block, true);
        },
        [
            [gx, gy],
            [3, 3],
        ],
    );
    await cursor(d, 700, 500);
    await f.mouse.move(gx, gy);
    await expect.poll(ignores).toBe(false);
    await f.mouse.down();
    await cursor(d, 640, 470);
    await expect
        .poll(async () => {
            const at = await floatPosition(d);
            return near(at, [x0 - 60, y0 - 30]) ? 'near' : at;
        })
        .toBe('near');
    await cursor(d, -5000, -5000);
    const corner = await d.application().evaluate(({ screen }) => {
        const a = screen.getDisplayNearestPoint({ x: -5000, y: -5000 }).workArea;
        return [a.x, a.y];
    });
    await expect.poll(() => floatPosition(d)).toEqual(corner);
    await cursor(d, 640, 470);
    await expect
        .poll(async () => {
            const at = await floatPosition(d);
            return near(at, [x0 - 60, y0 - 30]) ? 'near' : at;
        })
        .toBe('near');
    const moved = await floatPosition(d);
    await f.mouse.up();
    await new Promise(r => setTimeout(r, 300));
    await cursor(d, 300, 300);
    await new Promise(r => setTimeout(r, 400));
    expect(await floatPosition(d)).toEqual(moved);
    await expect.poll(saved).toEqual(moved);
    await f.mouse.move(3, 3);
    await expect.poll(ignores).toBe(true);
    await expect(f.evaluate(() => window.coop.floatDrag(true))).resolves.toBeUndefined();
    await cursor(d, 900, 900);
    await new Promise(r => setTimeout(r, 300));
    expect(await floatPosition(d)).toEqual(moved);
    await expect(p.evaluate(() => window.coop.floatDrag(true))).rejects.toThrow(
        t('zh-TW', 'app.unauthorizedSource'),
    );
});

test('settings and floating window follow all five languages', async ({ desktop: d }) => {
    const p = await d.open(root(), 'plain', true);
    await enable(p, true);
    const f = await floating(d);
    for (const lang of languages) {
        await p.getByTestId('settings-tab-general').click();
        await p.locator('.settings select').first().selectOption(lang);
        await p.getByTestId('settings-tab-notify').click();
        await expect(f.locator('html')).toHaveAttribute('lang', htmlLanguage(lang));
        await expect(f.locator('.float-grip')).toHaveAccessibleName(t(lang, 'float.grip'));
        const group = p.getByTestId('float-settings');
        await group.scrollIntoViewIfNeeded();
        await expect(group.locator('h2')).toHaveText(t(lang, 'float.title'));
        await expect(group.locator('option')).toHaveText([t(lang, 'float.hidden'), t(lang, 'float.always')]);
        await shot(p, 'settings-' + lang);
    }
});

test('compact mode persists across restart, docks flush to screen top, and flips request card below', async ({
    desktop: d,
}) => {
    const dir = root(),
        p = await d.open(dir, 'plain');
    await enable(p, true);
    const f = await floating(d);
    const floatSize = () =>
        d.application().evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()
                .find(w => w.webContents.getURL().endsWith('#float'))!
                .getSize(),
        );
    const fullSize = await floatSize();
    await f.getByTestId('float-compact-toggle').click();
    await expect(f.getByTestId('float-compact-bar')).toBeVisible();
    await expect(f.locator('.float-surface')).toHaveAttribute('data-compact', 'true');
    await expect.poll(async () => (await floatSize())[1]).toBeLessThan(fullSize[1]);
    await expect.poll(async () => (await floatSize())[0]).toBeLessThan(fullSize[0]);
    await shot(f, 'compact');

    // Move compact bar flush to the top edge of the work area and persist.
    const topPos = await d.application().evaluate(({ BrowserWindow, screen }) => {
        const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#float'))!;
        const a = screen.getPrimaryDisplay().workArea;
        w.setPosition(a.x + 80, a.y);
        return w.getPosition();
    });
    await expect
        .poll(() =>
            p.evaluate(async () => {
                const { x, y } = (await window.coop.snapshot()).settings.float;
                return [x, y];
            }),
        )
        .toEqual(topPos);

    // Trigger an approval while docked at top: request card opens below the compact bar.
    await p.evaluate(async () => {
        const a = window.coop,
            s = await a.snapshot(),
            id = await a.create((await a.project())!, s.settings.islands[0].id);
        await a.rename(id, 'Top compact approval');
        await a.send(id, '[[fake:approval]]', { permission: 'ask', model: '', effort: 'low' });
    });
    await expect(f.getByTestId('float-card')).toBeVisible();
    await expect(f.locator('.float-surface')).toHaveAttribute('data-card-side', 'below');
    await shot(f, 'compact-top-card');

    // Restart: compact mode and top position are both remembered.
    await d.close();
    await d.open(dir, 'plain');
    await expect
        .poll(
            () =>
                d
                    .application()
                    .windows()
                    .find(w => w.url().endsWith('#float')) != null,
        )
        .toBe(true);
    const f2 = d
        .application()
        .windows()
        .find(w => w.url().endsWith('#float'))!;
    await expect(f2.getByTestId('float-compact-bar')).toBeVisible();
    await expect(f2.locator('.float-surface')).toHaveAttribute('data-compact', 'true');
    expect((await floatPosition(d))[1]).toBe(topPos[1]);

    // Expand back to full mode.
    await f2.getByTestId('float-compact-toggle').click();
    await expect(f2.locator('.float-tag').first()).toBeVisible();
    await expect(f2.locator('.float-surface')).toHaveAttribute('data-compact', 'false');
});
