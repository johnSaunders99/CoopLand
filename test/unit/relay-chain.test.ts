import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { chain, earlier, head, superseded } from '../../src/shared/relay-chain';
import { RelaySegment, Tear, handoffNote, turnModels } from '../../src/renderer/relay-view';
import { islandCharacter, turnCharacter } from '../../src/renderer/chat-chrome';
import { setLanguage } from '../../src/shared/i18n';
import type { Event, Snapshot, State, Thread } from '../../src/shared/types';

const thread = (id: string, island: string, x: Partial<Thread> = {}): Thread => ({
    id,
    project: 'p',
    island,
    title: id,
    options: { model: '', effort: '', permission: 'ask' },
    ...x,
});
const state = (threads: Thread[], x: Partial<State> = {}): State => ({
    projects: [],
    threads,
    tasks: [],
    receipts: [],
    ...x,
});
const ids = (list: Thread[]) => list.map(t => t.id);

test('a relay chain follows links both ways; a missing, one-sided or removed link ends it; a loop stops', () => {
    const a = thread('a', 'i1', { relayTo: 'b' }),
        b = thread('b', 'i2', { relayFrom: { thread: 'a', turn: '1' }, relayTo: 'c' }),
        c = thread('c', 'i1', { relayFrom: { thread: 'b', turn: '2' } });
    const s = state([a, b, c]);
    for (const t of [a, b, c]) expect(ids(chain(s, t.id))).toEqual(['a', 'b', 'c']);
    expect(head(s, 'a')?.id).toBe('c');
    expect([a, b, c].map(t => superseded(s, t))).toEqual([true, true, false]);
    expect([ids(earlier(s, 'c')), ids(earlier(s, 'b')), ids(earlier(s, 'a'))]).toEqual([
        ['a', 'b'],
        ['a'],
        [],
    ]);
    // Removing the middle unlinks both neighbours (Service.remove): two chains of one.
    const split = state([
        { ...a, relayTo: undefined },
        { ...c, relayFrom: undefined },
    ]);
    expect([ids(chain(split, 'a')), ids(chain(split, 'c'))]).toEqual([['a'], ['c']]);
    // A link to a thread that is gone, or not linked back, is not followed.
    expect(ids(chain(state([a, c]), 'a'))).toEqual(['a']);
    expect(ids(chain(state([thread('a', 'i1'), b, c]), 'c'))).toEqual(['b', 'c']);
    // Pending removal counts as gone; a loop stops at the repeat.
    expect(ids(chain(state([a, b, c], { pendingRemoval: 'b' }), 'c'))).toEqual(['c']);
    expect(superseded(state([a, b, c], { pendingRemoval: 'b' }), b)).toBe(false);
    const x = thread('x', 'i1', { relayTo: 'y', relayFrom: { thread: 'y', turn: '' } }),
        y = thread('y', 'i2', { relayTo: 'x', relayFrom: { thread: 'x', turn: '' } });
    expect(ids(chain(state([x, y]), 'x'))).toEqual(['y', 'x']);
    expect(chain(state([]), 'none')).toEqual([]);
});

test('earlier segments read-only with per-turn figures; the tear names both islands and folds the handoff note', () => {
    setLanguage('zh-TW');
    const settings = defaults('zh-TW'),
        claude = settings.islands.find(i => i.provider === 'claude')!,
        codex = settings.islands.find(i => i.provider === 'codex')!;
    const ev = (seq: number, turnId: string, kind: Event['kind'], data: any): Event =>
        ({ seq, at: seq, turnId, kind, data }) as Event;
    const a = thread('a', claude.id, { relayTo: 'b' }),
        b = thread('b', codex.id, { relayFrom: { thread: 'a', turn: 't2' }, relayTo: 'c' }),
        c = thread('c', claude.id, { relayFrom: { thread: 'b', turn: 't3' } });
    const logs: Record<string, Event[]> = {
        a: [
            ev(1, 't1', 'turn.started', {}),
            ev(2, 't1', 'message.done', { role: 'user', id: 'u1', text: '做登入頁' }),
            ev(3, 't1', 'model', { name: 'claude-haiku-5-5' }),
            ev(4, 't1', 'message.done', { role: 'assistant', id: 'm1', text: '登入頁做好了' }),
            ev(5, 't1', 'turn.ended', { status: 'completed' }),
        ],
        b: [
            ev(1, 't2', 'turn.started', {}),
            ev(2, 't2', 'message.delta', { role: 'user', id: 'u2', text: '' }),
            ev(3, 't2', 'message.done', {
                role: 'user',
                id: 'u2',
                auto: 'relay',
                text: '# 接手\n登入頁已完成，接著做註冊',
            }),
            ev(4, 't2', 'message.done', { role: 'assistant', id: 'm2', text: '註冊頁做好了' }),
            ev(5, 't2', 'turn.ended', { status: 'completed' }),
        ],
        c: [ev(1, 't3', 'message.done', { role: 'user', id: 'u3', auto: 'relay', text: '接手：做忘記密碼' })],
    };
    const s = { settings, state: state([a, b, c]), logs, models: {}, inbox: [] } as unknown as Snapshot;
    expect(handoffNote(logs.b)).toContain('登入頁已完成');
    expect(turnModels(logs.a).get('t1')).toBe('claude-haiku-5-5');
    // A turn on another model draws that model's figure, unless the island's figure was picked by hand.
    expect(turnCharacter(s, claude.id, 'claude-haiku-5-5')?.key).toBe('haiku');
    expect(turnCharacter(s, claude.id, undefined)).toBe(islandCharacter(s, claude.id));
    const picked = {
        ...s,
        settings: {
            ...settings,
            islands: settings.islands.map(i => (i.id === claude.id ? { ...i, character: 'opus' } : i)),
        },
    } as Snapshot;
    expect(turnCharacter(picked, claude.id, 'claude-haiku-5-5')?.key).toBe('opus');
    const tool = () => null;
    const first = renderToStaticMarkup(createElement(RelaySegment, { s, t: a, first: true, tool }));
    expect(first).toContain('較早的一段');
    expect(first).toContain('登入頁做好了');
    expect(first).toContain('做登入頁');
    expect(first).toContain('data-turn="seg:a"');
    // A middle segment leaves its handoff note to the tear above it.
    const middle = renderToStaticMarkup(createElement(RelaySegment, { s, t: b, first: false, tool }));
    expect(middle).toContain('註冊頁做好了');
    expect(middle).not.toContain('登入頁已完成');
    const tear = renderToStaticMarkup(createElement(Tear, { s, from: a, to: b }));
    expect(tear).toContain(claude.name + ' → ' + codex.name);
    expect(tear).toContain('coopland_read_source');
    expect(tear).toMatch(/<details><summary>接手說明<\/summary>[\s\S]*登入頁已完成/);
});
