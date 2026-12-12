import { expect, test } from 'vitest';
import { agents } from '../../src/shared/agents';
import { catalogIsland } from '../../src/shared/modes';
import { outfits } from '../../src/shared/island-art';
import { plainModel } from '../../src/shared/model-name';
import { summary } from '../../src/shared/pose';
import type { Event, Island } from '../../src/shared/types';
// 12/11: islands made from the catalog start automatic, so their figure follows the model they run.
test('a new catalog island is automatic whenever automatic gives the catalog character', async () => {
    const made = await Promise.all(
        agents.map(async a => ({
            a,
            i: await catalogIsland(a, 'en', undefined, async () => ({ id: 'ep-' + a.id, home: 'C:\\home' })),
        })),
    );
    for (const { a, i } of made) {
        const drawn = outfits([
            { idleMinutes: 15, turnBudget: {} as never, quietMinutes: {} as never, ...i } as Island,
        ])[0].character.key;
        // A catalog entry with no character of its own (OpenCode) is simply automatic.
        if (a.character) expect([a.id, drawn]).toEqual([a.id, a.character]);
        else expect(i.character).toBe('');
        if (i.character) expect([a.id, i.character]).toEqual([a.id, a.character]);
    }
    expect(
        made.filter(x => ['claude', 'codex', 'antigravity', 'dsh'].includes(x.a.id)).map(x => x.i.character),
    ).toEqual(['', '', '', '']);
});
test('dsh model pairs read as the model; other names stay as they are', () => {
    expect([
        plainModel('["deepseek-account","deepseek-flash"]'),
        plainModel('gpt-6.2-sol'),
        plainModel('["a",1]'),
        plainModel('[]'),
        plainModel(''),
        plainModel(3),
    ]).toEqual(['deepseek-flash', 'gpt-6.2-sol', '["a",1]', '[]', undefined, undefined]);
    const ev = (kind: string, data: object, seq: number): Event =>
        ({ seq, at: seq, threadId: 't', turnId: 'u', kind, data }) as Event;
    expect(
        summary([
            ev('turn.started', {}, 1),
            ev('model', { name: '["deepseek-account","deepseek-v4-pro"]' }, 2),
        ]).model,
    ).toBe('deepseek-v4-pro');
});
