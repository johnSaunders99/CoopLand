import { expect, test, vi } from 'vitest';
import { quotaNotice } from '../../src/renderer/quota-notice';

test('only an acknowledged island is quiet across sends, until the next startup', async () => {
    const permit = quotaNotice();
    const ask = vi.fn(async () => true);
    expect(await permit('first', ask)).toBe(true);
    expect(await permit('first', ask)).toBe(true);
    expect(await permit('second', ask)).toBe(true);
    expect(await permit('first', ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(await quotaNotice()('first', ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(3);
});

test('cancel, escape and dialog failure never grant consent or leave the island locked', async () => {
    const permit = quotaNotice();
    for (const answer of [null, false]) expect(await permit('a', async () => answer)).toBe(false);
    await expect(
        permit('a', async () => {
            throw Error('closed');
        }),
    ).rejects.toThrow('closed');
    const ask = vi.fn(async () => true);
    expect(await permit('a', ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
});

test('a second simultaneous send cannot borrow the first pending acknowledgement', async () => {
    const permit = quotaNotice();
    const ask = vi.fn(async () => true);
    expect(await Promise.all([permit('a', ask), permit('a', ask)])).toEqual([true, false]);
    expect(ask).toHaveBeenCalledTimes(1);
});
