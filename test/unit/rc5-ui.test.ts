import React from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { audience, type Recipient } from '../../src/shared/attachments';
import type { Council } from '../../src/shared/council';
import { fields, msg, t, tr } from '../../src/shared/i18n';
import type { Snapshot, Event } from '../../src/shared/types';
import { CouncilCard, CouncilDialog, deliveryPlan } from '../../src/renderer/council';
import { RequestCard } from '../../src/renderer/islands/FloatBar';
import { Arrivals, newestResults } from '../../src/renderer/media/arrivals';
import type { Original } from '../../src/renderer/media/source';

const original: Original = {
    source: { identity: 'source', thread: 'source', path: 'local/version.png' },
    version: 'a'.repeat(64),
    image: { name: 'version.png', mime: 'image/png', data: 'YQ==' },
};
const recipient = (key: string, images?: boolean): Recipient => ({ key, name: key, model: 'model', images });
function fixture(): Snapshot {
    const settings = defaults();
    const [native] = settings.islands;
    settings.islands.push({ ...native, provider: 'acp', id: 'guest', name: 'Guest', preset: 'custom-acp' });
    return {
        settings,
        logs: {},
        work: {},
        models: {},
        inbox: [],
        minuteMs: 60000,
        waits: {},
        state: {
            projects: [{ id: 'project', path: 'D:/workspace', name: 'Project' }],
            tasks: [],
            threads: [
                {
                    id: 'source',
                    title: 'Source',
                    island: native.id,
                    project: 'project',
                    options: { model: '', effort: '', permission: 'ask' },
                },
            ],
        },
    };
}
const reply = (seq: number, text: string, role = 'assistant'): Event => ({
    seq,
    threadId: 'source',
    turnId: 'turn',
    kind: 'message.done',
    at: seq,
    data: { role, text, id: String(seq) },
});

test('island results stay passive, keep their originating thread and skip unsafe or closed sources', () => {
    const s = fixture(),
        open = vi.fn();
    s.logs.source = [
        reply(1, '![old](a.png)'),
        reply(2, '![v2](<art/a b.png>)'),
        reply(3, '![x](https://example.invalid/a.png)'),
        reply(4, '![x](../file.jpg)'),
        reply(5, '![x](user.jpg)', 'user'),
        reply(6, '`![x](code.jpg)`'),
        reply(7, '\\![x](escaped.jpg)'),
    ];
    expect(newestResults(s).map(x => x.source)).toEqual([
        {
            thread: 'source',
            path: 'art/a b.png',
            identity: JSON.stringify(['source', 'turn:2', 'D:/workspace', 'art/a b.png']),
        },
    ]);
    const html = render(React.createElement(Arrivals, { s, open }));
    expect(html).toContain(tr('media.arrival'));
    expect(html).not.toMatch(/autofocus|<img|<dialog|D:\/workspace|aria-live/i);
    expect(open).not.toHaveBeenCalled();
    s.state.threads[0].archivedAt = 8;
    expect(newestResults(s)).toEqual([]);
});

test('a streamed result uses the same anonymous key as chat and updates without moving the preview', () => {
    const s = fixture();
    const delta = {
        ...reply(1, 'partial'),
        kind: 'message.delta' as const,
        data: { role: 'assistant', text: 'partial' },
    };
    const done = { ...reply(2, ''), data: { role: 'assistant', text: '![A](old.png) ![B](new file.png)' } };
    s.logs.source = [delta];
    expect(newestResults(s)).toHaveLength(0);
    s.logs.source = [delta, done];
    const [first] = newestResults(s);
    expect(first.sources).toHaveLength(2);
    expect(first.source.identity).toBe(
        JSON.stringify(['source', 'turn:undefined:1', 'D:/workspace', 'new file.png']),
    );
    s.logs.source = [{ ...done, folded: [delta.seq, delta.at] }];
    expect(newestResults(s)[0].source).toEqual(first.source);
    expect(newestResults(s)[0].message).toBe('turn:undefined:1');
    s.logs.source = [...s.logs.source, reply(3, '~~~md\n![ignored](blocked.jpg)\n~~~')];
    expect(newestResults(s)[0].source).toEqual(first.source);
    s.logs.source = [...s.logs.source, reply(4, '![latest](fresh.png "revision")')];
    expect(newestResults(s)[0].source).toMatchObject({ path: 'fresh.png' });
    expect(first.source).toMatchObject({ path: 'new file.png' });
    s.state.pendingRemoval = 'source';
    expect(newestResults(s)).toHaveLength(0);
});

test('image routing binds every seat, model, capability and selected version without sharing source paths', () => {
    const rows = [recipient('A', true), recipient('B', false), recipient('Σ')];
    const other = {
        images: [{ ...original.image, name: 'existing.png' }],
        files: [{ name: 'note', text: 'existing' }],
    };
    const plan = deliveryPlan([original], other, rows, false);
    expect(plan.attachments).toEqual({
        files: other.files,
        images: [...other.images, original.image],
        confirm: audience(rows, true),
    });
    expect(JSON.stringify(plan.attachments)).not.toContain('local/');
    for (const next of [
        [...rows].reverse(),
        rows.slice(0, 2),
        [...rows.slice(0, 2), recipient('Σ', false)],
        [{ ...rows[0], model: 'other' }, ...rows.slice(1)],
    ]) {
        expect(deliveryPlan([original], other, next, false).signature).not.toBe(plan.signature);
    }
    expect(deliveryPlan([{ ...original, version: 'b'.repeat(64) }], other, rows, false).signature).not.toBe(
        plan.signature,
    );
    expect(deliveryPlan([original], other, rows, true)).toMatchObject({
        attachments: undefined,
        reason: tr('council.acpFiles'),
    });
    expect(other.images).toHaveLength(1);
    expect(other.files).toHaveLength(1);
});
test('no seat, all text, and combined attachment overflow block instead of dropping images', () => {
    expect(deliveryPlan([original], undefined, [], false).reason).toBe(tr('share.noSeat'));
    expect(deliveryPlan([original], undefined, [recipient('A', false)], false).reason).toBe(
        tr('attach.unsupported'),
    );
    expect(
        deliveryPlan(
            [original],
            { images: Array(4).fill(original.image), files: [] },
            [recipient('A', true)],
            false,
        ),
    ).toMatchObject({ attachments: undefined, reason: tr('attach.limit') });
});
test('mixed ACP refuses an image even if cached support looks positive; exit keeps the draft', () => {
    const s = fixture();
    s.state.threads[0].island = 'guest';
    s.acp = { guest: { cached: true, images: true, defaults: {}, modes: [], models: [] } };
    const changeOriginals = vi.fn();
    const html = render(
        React.createElement(CouncilDialog, {
            s,
            origin: 'source',
            initialQuestion: 'Compare',
            originals: [original],
            changeOriginals,
            close: vi.fn(),
        }),
    );
    expect(html).toContain(tr('council.acpFiles'));
    expect(html).toContain(tr('media.keep'));
    expect(html).toContain(tr('co.textOnly'));
    expect(html).toContain(original.version.slice(0, 12));
    expect(html).toMatch(/data-testid="council-start"[^>]*disabled/);
    expect(html).not.toContain('delivery-consent');
    expect(changeOriginals).not.toHaveBeenCalled();
});
test('unknown support remains conditional and confirmation starts unchecked', () => {
    const s = fixture();
    const html = render(
        React.createElement(CouncilDialog, {
            s,
            origin: 'source',
            initialQuestion: 'Compare',
            originals: [original],
            changeOriginals: vi.fn(),
            close: vi.fn(),
        }),
    );
    expect(html).toContain(tr('share.checkImage'));
    expect(html).toContain('data-testid="delivery-consent"');
    expect(html).not.toMatch(/data-testid="delivery-consent"[^>]*checked/);
    expect(html).toMatch(/data-testid="council-start"[^>]*disabled/);
    expect(html).not.toContain('local/version.png');
});

test('a decision requires an explicit successful proposal; receipts reflect the archived audience', () => {
    const s = fixture();
    const c: Council = {
        id: 'decision',
        origin: 'source',
        mode: 'compare',
        question: 'Pick',
        seats: s.settings.islands.slice(0, 2).map(i => ({ island: i.id, effort: '', model: '' })),
        round: 1,
        rounds: 1,
        phase: 'deciding',
        createdAt: 1,
        attachments: { files: [], images: ['version.png'], receive: [true, false], models: ['', ''] },
        entries: [0, 1].map(seat => ({
            thread: 't' + seat,
            seat,
            step: 'draft',
            status: seat ? 'failed' : 'completed',
            text: seat ? 'retry me' : 'A',
            round: 1,
            tokens: 1,
        })),
    };
    const html = render(
        React.createElement(CouncilCard, { s, c, fill: vi.fn(), open: vi.fn(), promote: vi.fn() }),
    );
    expect(html.match(/class="primary"/g)).toHaveLength(1);
    expect(html).toContain(tr('council.pickFirst'));
    expect(html).toContain(tr('share.noImage'));
    expect(html).toMatch(/<fieldset[^>]*disabled[^>]*>\s*<button[^>]*council-adopt/);
    expect(html).toContain('council-select-0');
    expect(html).not.toContain('council-select-1');
    expect(html).toContain('retry me');
});
test('the final review and synthesis keep their own routing without disclosing it during blind review', () => {
    const s = fixture();
    const seats = s.settings.islands.slice(0, 2).map(i => ({ island: i.id, model: '', effort: '' }));
    const c: Council = {
        id: 'synthesis',
        origin: 'source',
        question: 'Compare',
        seats,
        synthesis: seats[0],
        round: 1,
        rounds: 1,
        phase: 'synthesizing',
        createdAt: 1,
        attachments: {
            files: [],
            images: ['a.png', 'b.png'],
            receive: [false, true, true],
            models: ['', '', ''],
        },
        entries: [
            {
                thread: 't0',
                seat: 0,
                round: 1,
                step: 'review',
                status: 'completed',
                text: 'Review',
                tokens: 1,
            },
            { thread: 'ts', seat: -1, round: 1, step: 'synthesis', status: 'running', text: '', tokens: 0 },
        ],
    };
    const card = () =>
        render(React.createElement(CouncilCard, { s, c, fill: vi.fn(), open: vi.fn(), promote: vi.fn() }));
    expect(card()).not.toContain('seat-media');
    c.phase = 'deciding';
    c.entries[1] = { ...c.entries[1], status: 'completed', text: 'Summary' };
    const html = card();
    expect(html.split('class="council-review"')[1].split('</div>')[0]).toContain(tr('share.noImage'));
    expect(html.split('class="council-options"')[1]).toContain(tr('media.count', { n: 2 }));
});
test('float uses structured delegation fields and offers no lasting grant', () => {
    const s = fixture();
    const data = {
        id: 'approval',
        collabTarget: 'target',
        session: true,
        ...fields(
            'reason',
            msg('collab.request', {
                title: 'Check layout',
                prompt: 'long private prompt',
                access: 'read',
                model: 'model',
                effort: 'normal',
            }),
        ),
    };
    s.logs.source = [{ ...reply(1, ''), kind: 'approval.requested', data }];
    const item = {
        id: 'i',
        key: 'i',
        thread: 'source',
        request: 'approval',
        turn: 'turn',
        kind: 'approval' as const,
        state: 'open' as const,
        at: 0,
        title: 'A → B',
        detail: 'long private prompt',
    };
    const html = render(
        React.createElement(RequestCard, {
            s,
            card: { action: 'decide', item, more: 0 },
            open: vi.fn(),
            left: 0,
            width: 320,
        }),
    );
    for (const value of ['Check layout', 'A → B', tr('inbox.allow'), tr('inbox.deny'), tr('float.open')])
        expect(html).toContain(value);
    expect(html).not.toContain('long private prompt');
    expect(html).not.toContain(tr('collab.always'));
});
test.each(['zh-TW', 'zh-CN', 'en', 'fr', 'de', 'es', 'ja', 'ko'] as const)(
    '%s has consistent settings and no glyph controls',
    lang => {
        expect(t(lang, 'chat.islandSettings')).toBe(t(lang, 'settings.islandSettings'));
        for (const key of [
            'chat.send',
            'chat.stop',
            'chat.islandSettings',
            'settings.addIsland',
            'media.keep',
            'media.handoff',
            'group.places',
            'council.adoptPicked',
            'council.pickFirst',
        ]) {
            expect(t(lang, key)).not.toBe(key);
            expect(t(lang, key)).not.toMatch(/[↑■⚙＋+]/);
        }
    },
);
