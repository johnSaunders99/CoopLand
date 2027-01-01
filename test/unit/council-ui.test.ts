import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { CouncilCard, CouncilDialog } from '../../src/renderer/council';
import type { Council, Entry } from '../../src/shared/council';
import { tr } from '../../src/shared/i18n';
import type { Snapshot } from '../../src/shared/types';

function snapshot(): Snapshot {
    const settings = defaults();
    const [codex] = settings.islands;
    settings.islands.push({ ...codex, provider: 'acp', name: 'ACP', id: 'acp', preset: 'custom-acp' });
    return {
        settings,
        state: { projects: [], threads: [], tasks: [] },
        work: {},
        logs: {},
        models: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
    };
}
const dialog = (s: Snapshot, initialQuestion: string) =>
    renderToStaticMarkup(
        React.createElement(CouncilDialog, { s, origin: 'o', initialQuestion, close: vi.fn() }),
    );
const entry = (seat: number, step: Entry['step'], text: string): Entry => ({
    seat,
    step,
    thread: step + seat,
    text,
    tokens: 500,
    status: 'completed',
    round: 1,
});
const block = (name: string, value: unknown) =>
    '```coopland-' + name + '\n' + JSON.stringify(value) + '\n```';
const setup = (s: Snapshot): Council => ({
    seats: s.settings.islands.slice(0, 2).map(i => ({ island: i.id, model: '', effort: '' })),
    question: 'Question',
    origin: 'o',
    id: 'c',
    round: 1,
    rounds: 2,
    createdAt: 1,
    phase: 'deciding',
    entries: [
        entry(
            0,
            'draft',
            block('proposal', { summary: 'Draft A', steps: ['Next step'], risks: ['Caveat'], effort: 'low' }),
        ),
        entry(1, 'draft', 'Draft B'),
    ],
});
function card(s: Snapshot, c: Council) {
    const fill = vi.fn(),
        promote = vi.fn();
    const html = renderToStaticMarkup(
        React.createElement(CouncilCard, { s, c, open: vi.fn(), fill, promote }),
    );
    expect(fill).not.toHaveBeenCalled();
    expect(promote).not.toHaveBeenCalled();
    return html;
}
const disabled = (id: string) => new RegExp('data-testid="council-' + id + '"[^>]*disabled');

test('dialog previews the current draft with two read-only seats, even on one island', () => {
    const s = snapshot();
    s.settings.islands.splice(1, 1);
    const html = dialog(s, 'Draft <text>');
    expect(html).toContain('Draft &lt;text&gt;');
    expect(html.match(/data-testid="council-island"/g)).toHaveLength(2);
    expect(html).toContain(tr('council.estimate', { n: 4, cost: tr('task.notEnoughHistoryYet') }));
    expect(html).toContain(tr('council.notice'));
    expect(html).not.toMatch(disabled('start'));
    expect(dialog(s, ' ')).toMatch(disabled('start'));
    s.settings.islands.shift();
    expect(dialog(s, 'Draft')).toMatch(disabled('start'));
});

test('dialog identifies the known subtotal instead of pricing unknown seats', () => {
    const s = snapshot();
    const [i] = s.settings.islands;
    i.effort = 'high';
    s.models[i.id] = [{ model: 'known', default: true, efforts: ['high'] }];
    s.removedUsage = [1, 2, 3].map(n => ({
        thread: i.id,
        turn: String(n),
        island: i.id,
        provider: i.provider,
        model: 'known',
        effort: 'high',
        kind: 'chat',
        project: 'p',
        status: 'completed',
        unreported: false,
        startedAt: n,
        endedAt: n + 1,
        counts: { input: 25 },
    }));
    expect(dialog(s, 'Draft')).toContain('≈ 50');
    s.modelStatus = { [i.id]: { failed: true } };
    expect(dialog(s, 'Draft')).not.toContain('≈ 50');
});

test('blind scores use the real proposal label; invalid scores stay readable but do not count', () => {
    const s = snapshot(),
        c = setup(s);
    c.entries.push(
        {
            ...entry(
                0,
                'review',
                block('review', {
                    reviews: [
                        {
                            proposal: 'A',
                            correctness: 4,
                            risk: 2,
                            effort: 3,
                            fit: 5,
                            strengths: [],
                            risks: [],
                            objection: 'Main objection',
                        },
                    ],
                    recommend: 'A',
                    why: 'Reason',
                }),
            ),
            labels: [1],
        },
        entry(1, 'review', '<invalid>'),
    );
    const html = card(s, c);
    expect(html).toContain(tr('council.recommend', { from: 'A', to: tr('council.proposal', { id: 'B' }) }));
    expect(html).toContain('>B</th><td>4</td><td>2</td><td>3</td><td>5</td>');
    expect(html).toContain('>A</th><td>—</td>');
    expect(html).toContain('Main objection');
    expect(html).toContain(tr('council.unscored'));
    expect(html).toContain('&lt;invalid&gt;');
    expect(html).toContain('<li>Next step</li>');
    expect(html).toContain('<li>Caveat</li>');
    expect(html).toContain(tr('council.adoptNote'));
    for (const id of ['adopt', 'promote', 'revise']) {
        expect(html).toContain('data-testid="council-' + id + '"');
        expect(html).not.toMatch(disabled(id));
        expect(card({ ...s, busyThreads: [c.origin] }, c)).toMatch(disabled(id));
    }
});

test('a budget pause retains progress and blocks actions until the limit changes', () => {
    const s = snapshot(),
        c = setup(s);
    const paused = card(s, { ...c, phase: 'paused', pausedFor: 'budget', cap: 1000 });
    expect(paused).toContain('Draft A');
    expect(paused).toMatch(disabled('retry'));
    expect(paused).toContain('data-testid="council-stop"');
    expect(paused).not.toContain('data-testid="council-adopt"');
    expect(paused).not.toContain('data-testid="council-promote"');
    c.entries.unshift({ ...entry(0, 'draft', 'Superseded'), status: 'failed', thread: 'old' });
    const retried = card(s, { ...c, phase: 'reviewing' });
    expect(retried).toContain('Draft A');
    expect(retried).not.toContain(s.settings.islands[0].name);
    expect(retried).not.toContain('Superseded');
    expect(retried).not.toContain('data-testid="council-promote"');
});

test('a deferred decision remains available, but a new active roundtable blocks changes', () => {
    const s = snapshot(),
        c = setup(s);
    c.phase = 'set-aside';
    const deferred = card(s, c);
    expect(deferred).toContain(tr('council.defer'));
    expect(deferred).not.toContain('data-testid="council-defer"');
    expect(deferred).not.toMatch(disabled('adopt'));
    s.councils = [c, { ...c, id: 'another', phase: 'drafting' }];
    const locked = card(s, c);
    expect(locked).toContain(tr('council.active'));
    expect(locked).toMatch(disabled('adopt'));
    expect(locked).toMatch(disabled('revise'));
    expect(locked).toMatch(disabled('promote'));
});

test('the last round preserves the first, and adopting the synthesis displays its disagreements', () => {
    const s = snapshot(),
        c = setup(s);
    c.round = 2;
    c.synthesis = c.seats[1];
    c.entries.push({
        ...entry(
            -1,
            'synthesis',
            block('synthesis', {
                summary: 'Final version',
                steps: ['Proceed'],
                disagreements: ['Unresolved issue'],
            }),
        ),
        round: 2,
    });
    expect(card(s, c)).toMatch(disabled('revise'));
    const html = card(s, { ...c, phase: 'adopted', decision: { seat: -1, at: 1 } });
    expect(html).toContain('Draft A');
    expect(html).toContain('<li>Unresolved issue</li>');
    expect(html).toContain(tr('council.adopted', { proposal: tr('council.synthesis') }));
    expect(html).not.toContain('data-testid="council-adopt"');
    expect(html).not.toContain('data-testid="council-stop"');
});

import { councilLines, selectedLines } from '../../src/renderer/council';
test('edited selections keep their own source and exclude unpicked text, reviews and old rounds', () => {
    const s = snapshot(),
        c = setup(s);
    c.entries.push(entry(1, 'review', 'private review'));
    const text = selectedLines(councilLines(s, c), { 'draft0:1': 'Edited step', 'draft1:0': 'Draft B' });
    expect(text).toContain('Edited step');
    expect(text).toContain('Draft B');
    expect(text).toContain(tr('council.proposal', { id: 'A' }));
    expect(text).toContain(tr('council.proposal', { id: 'B' }));
    expect(text).not.toMatch(/private review|Next step|Draft A|Caveat/);
    expect(c.decision).toBeUndefined();
    expect(card(s, c)).toContain('picks-task');
    c.round = 2;
    expect(councilLines(s, c)).toEqual([]);
});
