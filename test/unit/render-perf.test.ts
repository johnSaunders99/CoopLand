import fs from 'node:fs';
import { expect, test } from 'vitest';
import { Normalizer } from '../../src/main/providers/normalize';
import { defaults } from '../../src/main/store';
import { createDrafts } from '../../src/renderer/perf/drafts';
import { advance, initialFrame, threadCosts } from '../../src/renderer/perf/history';
import { createViewSelector, rateAt, view } from '../../src/renderer/view';
import { aggregate, forecast, history, turnCost } from '../../src/shared/history';
import { language, setLanguage } from '../../src/shared/i18n';
import { appendLog } from '../../src/shared/log-memory';
import type { Event, Snapshot, Thread } from '../../src/shared/types';

const event = (seq: number, kind: Event['kind'], data: Event['data'] = {}, turnId = 'one'): Event => ({
    threadId: 'chat',
    seq,
    at: seq * 1000,
    turnId,
    kind,
    data,
});
const estimate = (output: number) => ({ scope: 'live', estimated: true, output });
const final = (output: number) => ({ scope: 'final', estimated: false, output });

test('a stopped clock never reprojects cards; finished turns age out strictly after 60 seconds', () => {
    const rows = [
        event(1, 'turn.started'),
        event(2, 'usage', estimate(3)),
        event(3, 'usage', final(9)),
        event(4, 'turn.ended'),
        event(5, 'turn.started', {}, 'two'),
        event(6, 'usage', estimate(4), 'two'),
    ];
    const select = createViewSelector();
    const v = select(rows);
    for (const [now, expected] of [
        [62000, 13],
        [62001, 10],
        [63001, 4],
        [66001, 0],
        [62000, 13],
    ]) {
        expect(select(rows)).toBe(v);
        expect(rateAt(v.output, now)).toBe(expected);
    }
    const hidden = [...rows, event(7, 'usage', { unreported: true }, 'two')];
    expect(select(hidden).unreportedTurns).toBe(1);
    expect(rateAt(select(hidden).output, 64000)).toBe(0);
    const corrected = [...hidden, event(8, 'usage', final(8), 'two')];
    expect(rateAt(select(corrected).output, 67000)).toBe(4);
    expect(rateAt(v.output, 62000)).toBe(13);
});

test('every fake provider update agrees with a cold projection, including folding and delayed usage', () => {
    const select = createViewSelector();
    let rows: Event[] = [];
    let seq = 0;
    function push(kind: Event['kind'], data: Event['data']) {
        const next = rows.slice();
        appendLog(next, event(++seq, kind, data));
        const { output, ...v } = select(next);
        for (const now of [seq * 1000, seq * 1000 + 58001])
            expect({ ...v, rate: rateAt(output, now) }).toEqual(view(next, now));
        rows = next;
    }
    const n = new Normalizer(push, 'fixture');
    n.start('ping');
    const tape = fs
        .readFileSync('test/fixtures/cli-samples/codex-appserver-plain.jsonl', 'utf8')
        .trim()
        .split(/\r?\n/)
        .map(line => JSON.parse(line));
    for (const { dir, msg } of tape.slice(tape.findIndex(row => row.msg?.method === 'turn/started')))
        if (dir === 'in') n.codex(msg);
    expect(rows.some(e => e.kind === 'turn.ended')).toBe(true);
    expect(select(rows).cards.some(c => c.d.text === 'pong')).toBe(true);
    push('usage', final(25));
    expect(select(rows).cards.at(-1)?.d.usage.output).toBe(25);
});

test('only append to an unchanged visible tail; never mutate a previously rendered snapshot', () => {
    const select = createViewSelector();
    let rows: Event[] = [];
    let seq = 0;
    const push = (kind: Event['kind'], data: Event['data'] = {}) => {
        rows = rows.slice();
        appendLog(rows, event(++seq, kind, data));
        const v = select(rows);
        const { output, ...rest } = v;
        expect({ ...rest, rate: rateAt(output, 62001) }).toEqual(view(rows, 62001));
        return v;
    };
    push('turn.started');
    push('message.done', { id: 'u', role: 'user', text: 'question' });
    push('tool.started', { id: 'c', type: 'command' });
    const tool = push('tool.output', { id: 'c', text: 'ok' });
    expect(push('tool.output', { id: 'c', text: '!' }).cards[0]).toBe(tool.cards[0]);
    expect(tool.cards[1].d.output).toBe('ok');
    push('tool.done', { id: 'c', output: 'ok!' });
    const msg = { id: 'm', role: 'assistant' };
    const initial = push('message.delta', { ...msg, text: 'start' });
    const live = push('usage', estimate(2));
    expect(live.cards).toBe(initial.cards);
    expect(push('activity', { label: '...' }).cards).toBe(live.cards);
    const more = push('message.delta', { ...msg, text: ' end' });
    expect(more.cards[0]).toBe(initial.cards[0]);
    expect(initial.cards.at(-1)?.d.text).toBe('start');
    push('usage', { ...estimate(5), reported: { output: 3 } });
    expect(rateAt(live.output, 10000)).toBe(2);
    push('message.done', { ...msg, text: 'start end' });
    push('work.updated', { id: 'sub', type: 'subagent', origin: 'c' });
    push('message.delta', { ...msg, id: 'child', parent: 'c', text: 'nested' });
    push('message.delta', { ...msg, id: 'child', parent: 'c', text: '!' });
    push('tool.output', { id: 'sub', workOutput: true, text: 'last' });
    push('turn.ended', { status: 'completed' });
    const rebased = rows.map(e =>
        e.kind === 'message.done' ? { ...e, data: { ...e.data, text: 'changed' } } : e,
    );
    expect(select([...rebased, event(++seq, 'context')]).cards[0].d.text).toBe('changed');
});

test('projection invalidates on language change, including the same log reference', () => {
    const lang = language();
    try {
        const select = createViewSelector(),
            rows = [event(1, 'turn.started')];
        setLanguage('en');
        const earlier = select(rows);
        setLanguage('de');
        expect(select(rows).activity).not.toBe(earlier.activity);
        expect(select(rows).activity).toBe(view(rows).activity);
    } finally {
        setLanguage(lang);
    }
});

function fixture(): Snapshot {
    const settings = defaults();
    const make = (id: string): Thread => ({
        id,
        title: id,
        island: settings.islands[0].id,
        project: 'project',
        options: { model: '', effort: 'low', permission: 'ask' },
    });
    return {
        state: { projects: [], threads: [make('chat'), make('other')], tasks: [] },
        settings,
        logs: {},
        inbox: [],
        models: {},
        waits: {},
        minuteMs: 60000,
    };
}
test('billing stays scoped, preserves removed rows and de-duplicates a live turn', () => {
    const s = fixture(),
        thread = s.state.threads[0];
    s.logs.chat = [
        event(1, 'turn.started'),
        event(2, 'model', { name: 'test' }),
        event(3, 'usage', final(12)),
        event(4, 'turn.ended', { status: 'completed' }),
    ];
    const live = history(s)[0];
    s.removedUsage = [live, { ...live, turn: 'removed' }, { ...live, thread: 'other' }];
    s.settings.prices = [
        { id: 'test', model: 'test', provider: 'any', input: 0, output: 100, cacheRead: 0, cacheWrite: 0 },
    ];
    const rows = history(s).filter(r => r.thread === thread.id);
    Object.defineProperty(s.logs, 'other', {
        get() {
            throw Error('unrelated log was read');
        },
    });
    const billing = threadCosts(s, thread);
    expect(billing.money).toEqual(aggregate(rows));
    expect(billing.money.n).toBe(2);
    expect(billing.money.cli).toBeUndefined();
    expect([...billing.costs.values()]).toEqual(['', '']);
    expect(billing.costs).toEqual(new Map(rows.map(r => [r.turn, turnCost(r)])));
});

test('batched updates preserve history invalidation, including reported estimates and late corrections', () => {
    const s = fixture(),
        island = s.settings.islands[0].id;
    let frame = initialFrame(s);
    const prediction = () => forecast(frame.snapshot, island, 'low', 'chat');
    const feed = (e: Event) => {
        frame = advance(frame, { event: e });
    };
    let seq = 0;
    for (const turn of ['a', 'b', 'c']) {
        feed(event(++seq, 'turn.started', { effort: 'low' }, turn));
        const keys = frame.historyKeys,
            revision = frame.forecastRevision;
        feed(event(++seq, 'message.delta', { id: 'm', role: 'assistant', text: 'x' }, turn));
        feed(event(++seq, 'usage', estimate(10), turn));
        expect(frame.historyKeys).toBe(keys);
        feed(event(++seq, 'usage', { ...estimate(12), reported: { output: 10 } }, turn));
        expect(frame.historyKeys.chat).toBe(seq);
        expect(frame.forecastRevision).toBe(revision);
        feed(event(++seq, 'turn.ended', { status: 'completed' }, turn));
        expect(frame.forecastRevision).toBe(revision + 1);
    }
    const original = prediction(),
        previous = frame;
    feed(event(++seq, 'usage', final(100), 'a'));
    expect(frame.forecastRevision).toBe(previous.forecastRevision + 1);
    expect(prediction()).not.toBe(original);
    const corrected = frame;
    feed(event(seq, 'usage', final(101), 'a'));
    expect(frame).toBe(corrected);
    feed({ ...event(1, 'turn.started'), threadId: 'other' });
    expect(frame.historyKeys.chat).toBe(corrected.historyKeys.chat);
    const { logs, ...index } = s;
    frame = advance(frame, { index });
    expect(frame.forecastRevision).toBeGreaterThan(corrected.forecastRevision);
});

test('unchanged live reports keep receipt keys stable without hiding estimates, prices or late corrections', () => {
    const s = fixture();
    const sample = (seq: number, input = 7, turn = 'one') =>
        event(seq, 'usage', { ...estimate(seq), reported: { input, output: 1 } }, turn);
    const first = advance(initialFrame(s), { event: event(1, 'turn.started') });
    const frame = advance(first, { event: sample(2) });
    const stream = [sample(2), sample(3), sample(4), sample(5)];
    const live = advance(frame, { stream });
    expect(live).toEqual(stream.reduce((f, e) => advance(f, { event: e }), frame));
    expect(live.historyKeys).toBe(frame.historyKeys);
    expect(live.snapshot.logs.chat.at(-1)?.data.output).toBe(5);
    expect(threadCosts(live.snapshot, s.state.threads[0])).toEqual(
        threadCosts(frame.snapshot, s.state.threads[0]),
    );
    const revised = advance(live, { event: sample(6, 8) });
    expect(revised.historyKeys.chat).toBe(6);
    const priced = sample(7, 8);
    priced.data.costUsd = 0.1;
    const price = advance(revised, { event: priced });
    expect(price.historyKeys.chat).toBe(7);
    expect(threadCosts(price.snapshot, s.state.threads[0]).money.cli).toBe(0.1);
    const done = advance(price, { event: event(8, 'turn.ended', { status: 'completed' }) });
    const later = advance(done, { event: event(9, 'turn.started', {}, 'two') });
    const active = advance(later, { event: sample(10, 8, 'two') });
    const corrected = advance(active, { stream: [sample(11, 8), sample(12, 9), sample(13, 9)] });
    expect(corrected.forecastRevision).toBe(active.forecastRevision + 2);
    expect(corrected.historyKeys.chat).toBe(12);
    expect(threadCosts(corrected.snapshot, s.state.threads[0]).money.counts.input).toBe(17);
    const closed = advance(corrected, { event: event(14, 'usage', final(20)) });
    expect(closed.historyKeys.chat).toBe(14);
    expect(closed.forecastRevision).toBe(corrected.forecastRevision + 1);
});

test('draft subscriptions preserve edits across delayed create/send and thread changes', () => {
    const drafts = createDrafts();
    const seen: string[] = [];
    const off = drafts.subscribe(() => seen.push(drafts.read('chat')));
    drafts.write('new', 'pending');
    drafts.move('new', 'chat', true);
    drafts.write('other', 'second');
    drafts.write('chat', 'new text');
    drafts.remove('chat', 'pending');
    expect(drafts.read('chat')).toBe('new text');
    drafts.write('new', 'separate');
    drafts.move('new', 'chat', true);
    expect(drafts.read('new')).toBe('separate');
    drafts.move('new', 'other');
    expect(drafts.read('other')).toBe('second');
    expect(drafts.read('new')).toBe('');
    drafts.remove('chat', 'new text');
    expect(seen.at(-1)).toBe('');
    drafts.write('chat', 'Unsent notes');
    drafts.append('chat', 'Chosen proposal');
    expect(seen.at(-1)).toBe('Unsent notes\n\nChosen proposal');
    expect(drafts.read('other')).toBe('second');
    drafts.remove('chat');
    off();
    drafts.write('chat', 'later');
    expect(seen.at(-1)).toBe('');
});
