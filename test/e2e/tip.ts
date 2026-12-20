import { expect, type Locator } from '@playwright/test';

export async function expectTip(trigger: Locator, text: string) {
    const page = trigger.page();
    // A click closes Tip even if the pointer is still on the trigger. Re-enter to start its 400 ms timer.
    await page.mouse.move(0, 0);
    await trigger.hover();
    const tip = page.getByRole('tooltip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText(text);
    const id = await tip.getAttribute('id');
    expect(id).toBeTruthy();
    expect((await trigger.getAttribute('aria-describedby'))?.split(/\s+/)).toContain(id);
}
