import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import {
    councilEstimate,
    councilPrompt,
    parseProposal,
    parseReview,
    parseSynthesis,
    reviewEffort,
    reviewLabels,
    type Council,
    type Entry,
} from '../../src/shared/council';
import type { TurnRow } from '../../src/shared/history';
import type { Snapshot } from '../../src/shared/types';

const fence = (tag: string, v: unknown) => ['```coopland-' + tag, JSON.stringify(v), '```'].join('\n');
const proposal = { summary: 'Approach', steps: ['First', 'Second'], risks: [], effort: 'Two days' };
const score = {
    proposal: 'A',
    correctness: 5,
    risk: 1,
    effort: 2,
    fit: 4,
    strengths: ['Simple'],
    risks: ['Race'],
    objection: 'No restart test',
};
const review = { reviews: [score], recommend: 'A', why: 'Fewer changes' };
const draft = (seat: number, text: string): Entry => ({
    seat,
    text,
    thread: 'thread-' + seat,
    round: 1,
    step: 'draft',
    status: 'completed',
    tokens: 800,
});
function fixture() {
    const settings = defaults(),
        [first, second] = settings.islands;
    const s: Snapshot = {
        settings,
        state: { projects: [], threads: [], tasks: [] },
        logs: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
        models: {
            [first.id]: [
                { model: 'secret-one', default: true, efforts: ['high', 'low', 'minimal'] },
                { model: 'other', default: false, efforts: [] },
            ],
            [second.id]: [{ model: 'secret-two', default: true, efforts: ['medium', 'low'] }],
        },
    };
    first.effort = 'high';
    const c: Council = {
        origin: 'thread-parent',
        id: 'council-id',
        createdAt: 1,
        phase: 'reviewing',
        round: 1,
        rounds: 2,
        question: 'How should we handle interruptions?',
        base: 'local snapshot',
        seats: [
            { island: first.id, model: 'secret-one', effort: '' },
            { island: second.id, model: 'secret-two', effort: 'medium' },
        ],
        entries: [draft(0, 'Initial outline'), draft(1, 'Alternate outline')],
    };
    return { s, c, first, second };
}

test('independent drafts and single-peer review never attach identities or the reviewer’s own proposal', () => {
    const { s, c, second } = fixture();
    const blind = councilPrompt(c, 'draft', 0, [], 'zh-TW', s.settings.islands);
    expect(blind).toContain('繁體中文');
    expect(blind).toContain(c.question);
    expect(blind).toContain(c.base);
    expect(blind).toContain('read-only');
    expect(blind).not.toMatch(/outline|secret-|thread-/);
    c.entries[1].text +=
        '\n' + second.name + ' secret-two ' + second.id + ' thread-1\n' + fence('proposal', proposal);
    const labels = reviewLabels(c, 0);
    expect(labels).toEqual([1]);
    const prompt = councilPrompt(c, 'review', 0, labels, 'en', s.settings.islands);
    expect(prompt).toContain('Proposal A:');
    expect(prompt).toContain('Alternate outline');
    expect(prompt).not.toMatch(/Proposal B:|Initial outline|secret-|thread-|```coopland-proposal/);
    for (const i of s.settings.islands) {
        expect(prompt).not.toContain(i.name);
        expect(prompt).not.toContain(i.id);
    }
    expect(parseReview(prompt, labels)?.recommend).toBe(1);
    expect(() => councilPrompt(c, 'review', 0, [0], 'en', s.settings.islands)).toThrow();
});

test('local letters follow the saved order and only reveal global authors for optional synthesis', () => {
    const { c, s, first } = fixture();
    c.seats.push({ ...c.seats[0] });
    c.entries.push(draft(2, 'Third outline'));
    expect(reviewLabels(c, 1)).toEqual([2, 0]);
    c.entries.push({ ...draft(2, 'Do not include a failed retry'), status: 'failed' });
    const labels = [2, 1];
    const prompt = councilPrompt(c, 'review', 0, labels, 'fr', s.settings.islands);
    expect(prompt).toContain('Français');
    expect(prompt).toContain('Proposal A: "Third outline"');
    expect(prompt).toContain('Proposal B: "Alternate outline"');
    expect(prompt).not.toMatch(/Initial outline|failed retry/);
    const text = fence('review', { ...review, reviews: [{ ...score, proposal: 'B' }, score] });
    const parsed = parseReview(text, labels);
    expect(parsed?.recommend).toBe(2);
    expect(parsed?.scores.map(r => r.seat)).toEqual([1, 2]);
    c.entries.push({ ...draft(0, text), step: 'review', labels });
    const synthesis = councilPrompt(c, 'synthesis', -1, [], 'en', s.settings.islands);
    expect(synthesis).toContain(first.name);
    expect(synthesis).toContain('secret-one');
    expect(synthesis).toContain('"localToGlobal":{"A":"C","B":"B"}');
    expect(synthesis).toContain(score.objection);
    expect(parseSynthesis(synthesis)).toBeDefined();
});

test('a revision receives only its own previous proposal, user feedback and anonymous critiques of it', () => {
    const { c, s } = fixture();
    c.seats.push({ ...c.seats[0] });
    c.entries.push(draft(2, 'Third outline'), {
        ...draft(
            1,
            fence('review', {
                ...review,
                reviews: [
                    { ...score, objection: 'Not for this seat' },
                    { ...score, proposal: 'B' },
                ],
            }),
        ),
        step: 'review',
        labels: [2, 0],
    });
    c.round = 2;
    c.feedback = 'Add coverage';
    const revision = councilPrompt(c, 'draft', 0, [], 'en', s.settings.islands);
    expect(revision).toContain(c.feedback);
    expect(revision).toContain('Initial outline');
    expect(revision).toContain(score.objection);
    expect(revision).not.toMatch(
        /Alternate outline|Third outline|Not for this seat|secret-|thread-|Fewer changes/,
    );
    c.entries.push({ ...draft(1, 'Revised answer'), round: 2 }, { ...draft(2, 'Revised third'), round: 2 });
    const next = councilPrompt(c, 'review', 0, [1, 2], 'en', s.settings.islands);
    expect(next).toContain('Revised answer');
    expect(next).not.toContain('outline');
});

test('only the last matching JSON block counts; invalid structured data yields no parsed value', () => {
    const good = fence('proposal', proposal);
    const synthesis = { summary: 'Together', steps: ['Step A'], disagreements: [] };
    const both = [fence('proposal', {}), good, fence('synthesis', synthesis)]
        .join('\n')
        .replaceAll('\n', '\r\n');
    expect(parseProposal(both)).toEqual(proposal);
    expect(parseSynthesis(both)).toEqual(synthesis);
    expect(parseProposal(good + '\n' + fence('proposal', null))).toBeUndefined();
    expect(parseProposal(good + '\n```coopland-proposal\n{')).toBeUndefined();
    for (const change of [{ summary: ' ' }, { effort: 3 }, { steps: [] }, { steps: [1] }, { risks: 'bad' }])
        expect(parseProposal(fence('proposal', { ...proposal, ...change }))).toBeUndefined();
    expect(parseSynthesis(fence('synthesis', { ...synthesis, disagreements: [null] }))).toBeUndefined();
    expect(parseSynthesis('raw response')).toBeUndefined();
});

test('each review must score every distinct peer on all four integer scales and pick a peer', () => {
    const read = (v: unknown, labels = [0]) => parseReview(fence('review', v), labels);
    expect(read(review)).toMatchObject({ recommend: 0, scores: [{ seat: 0, correctness: 5, risk: 1 }] });
    for (const bad of [
        { correctness: 6 },
        { risk: 0 },
        { fit: 2.5 },
        { effort: '2' },
        { strengths: [' '] },
        { risks: [{}] },
        { objection: '' },
        { proposal: 'C' },
    ])
        expect(read({ ...review, reviews: [{ ...score, ...bad }] })).toBeUndefined();
    expect(read({ ...review, why: '' })).toBeUndefined();
    expect(read({ ...review, recommend: 'B' })).toBeUndefined();
    expect(read(review, [1, 2])).toBeUndefined();
    expect(read({ ...review, reviews: [score, score] }, [0, 2])).toBeUndefined();
    expect(read({ ...review, reviews: [score, { ...score, proposal: 'B' }] }, [1, 1])).toBeUndefined();
});

function samples(island: string, effort: string, values: number[]): TurnRow[] {
    return values.map((input, n) => ({
        thread: island,
        turn: effort + n,
        island,
        provider: 'codex',
        model: '',
        effort,
        kind: 'chat',
        project: 'project',
        status: 'completed',
        unreported: false,
        startedAt: n,
        endedAt: n + 1,
        counts: { input },
    }));
}
test('unsupported, stale and missing routes cannot use historical low or blank medians', () => {
    const { s, c, first, second } = fixture();
    const seat = { island: first.id, model: 'shared', effort: 'low' };
    c.seats = [seat, { ...seat, island: second.id }];
    s.removedUsage = [
        ...samples(first.id, 'low', [5, 5, 5]),
        ...samples(first.id, '', [99, 99, 99]),
        ...samples(second.id, 'low', [10, 10, 10]),
    ];
    const row = { model: 'shared', default: false, efforts: ['low'] };
    s.models[second.id] = [row];
    const partial = { turns: 4, tokens: 20, unknown: true };
    expect(councilEstimate(c, s)).toEqual(partial);
    s.models[first.id] = [{ ...row, efforts: [] }];
    expect(councilEstimate(c, s)).toEqual(partial);
    s.models[first.id] = [row];
    expect(reviewEffort({ ...seat, model: '' }, s)).toBe('');
    expect(councilEstimate(c, s)).toEqual({ ...partial, tokens: 30, unknown: false });
    for (const status of [{ at: 1 }, { failed: true }]) {
        s.modelStatus = { [first.id]: status };
        expect(reviewEffort(seat, s)).toBe('');
        expect(councilEstimate(c, s)).toEqual(partial);
    }
});

test('estimate one round from per-island medians, including optional synthesis and lowest supported review effort', () => {
    const { s, c, first, second } = fixture();
    expect(reviewEffort(c.seats[0], s)).toBe('minimal');
    expect(reviewEffort({ ...c.seats[0], model: 'other' }, s)).toBe('');
    expect(councilEstimate(c, s)).toEqual({ turns: 4, tokens: 0, unknown: true });
    s.removedUsage = [
        ...samples(first.id, 'high', [60, 100, 5000]),
        ...samples(first.id, 'minimal', [20, 15, 25]),
        ...samples(second.id, 'medium', [45, 50, 55]),
        ...samples(second.id, 'low', [11, 10]),
    ];
    expect(councilEstimate(c, s)).toEqual({ turns: 4, tokens: 170, unknown: true });
    s.removedUsage.push({ ...samples(second.id, 'low', [9])[0], turn: 'another' });
    expect(councilEstimate(c, s)).toEqual({ turns: 4, tokens: 180, unknown: false });
    c.synthesis = { ...c.seats[0] };
    expect(councilEstimate(c, s)).toEqual({ turns: 5, tokens: 280, unknown: false });
    expect(reviewEffort(c.seats[1], s)).toBe('low');
    delete s.models[second.id];
    expect(reviewEffort(c.seats[1], s)).toBe('');
    expect(councilEstimate(c, s)).toEqual({ turns: 5, tokens: 220, unknown: true });
});
