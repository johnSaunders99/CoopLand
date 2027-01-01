import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { defaults } from '../../src/main/store';
import { workflowTargets } from '../../src/renderer/collaboration';
import { TeaPanel, TeaReplies, teaDestinations, teaExcerpt } from '../../src/renderer/tea';
import { tr } from '../../src/shared/i18n';
import { teaChoices, type TeaRound, type TeaSpeech } from '../../src/shared/tea';
import type { Snapshot, Thread } from '../../src/shared/types';

function setup(): Snapshot {
    const settings = defaults();
    const [codex] = settings.islands;
    settings.islands.push({
        ...codex,
        provider: 'acp',
        name: 'Harbor',
        id: 'acp',
        preset: 'custom-acp',
        args: ['stdio'],
    });
    const thread = (id: string): Thread => ({
        id,
        title: 'Unshared title',
        island: codex.id,
        project: 'project',
        options: { permission: 'ask', model: '', effort: '' },
    });
    return {
        settings,
        state: { projects: [], tasks: [], threads: [thread('original'), thread('other')] },
        models: {},
        logs: {},
        waits: {},
        inbox: [],
        minuteMs: 60000,
    };
}

function discussion(s: Snapshot): TeaRound {
    const options = teaChoices(s);
    const [a, b, c] = s.settings.islands.map(i => options.find(x => x.island === i.id)!);
    return {
        id: 'round',
        source: 'original',
        topic: 'Topic',
        background: 'Share only by choice',
        directive: 'Discuss',
        seats: [
            { ...a, status: 'done', text: 'First\n\nSecond <tag>' },
            { ...b, status: 'failed', text: 'Not a completed answer' },
            { ...c, status: 'done', text: 'Third' },
        ],
    };
}

test('inviting ACP speakers does not authorize project review, start a speech or attach thread content', () => {
    const s = setup();
    const api = { preview: vi.fn(), start: vi.fn(), stop: vi.fn(), read: vi.fn(), on: vi.fn() };
    const append = vi.fn();
    const html = renderToStaticMarkup(
        createElement(TeaPanel, { api, s, source: 'original', onClose: vi.fn(), append }),
    );
    expect(html).toContain(tr('tea.notice'));
    expect(html).toContain('Harbor');
    expect(html).not.toContain('Unshared title');
    expect(html).not.toContain('tea-consent');
    expect(html).not.toContain('tea-start');
    expect(html).toMatch(/data-testid="tea-preview"[^>]*disabled/);
    expect(html).not.toContain('checked=""');
    expect(api.start).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(workflowTargets(s.settings.islands, 'opinion', 'ask', 'acp').blocked).toBe('collab.pickReviewer');
});

test('unavailable model, ACP configuration and quota show the exact reason instead of replacing a seat', () => {
    const s = setup();
    const [a, b, c] = s.settings.islands;
    a.model = 'old';
    s.models[a.id] = [{ model: 'new', default: true, efforts: [] }];
    s.quotaHolds = [b.id];
    c.args = ['--project=hidden'];
    const api = { preview: vi.fn(), start: vi.fn(), stop: vi.fn(), read: vi.fn(), on: vi.fn() };
    const html = renderToStaticMarkup(createElement(TeaPanel, { api, s, onClose: vi.fn(), append: vi.fn() }));
    for (const key of ['model', 'setup', 'quota']) expect(html).toContain(tr('tea.' + key));
    expect(html).not.toContain('--project=hidden');
    expect(html.match(/data-testid="tea-seat"[^>]*disabled/g)).toHaveLength(
        teaChoices(s).filter(c => c.unavailable).length,
    );
});

test('only completed, checked passages reach an excerpt, in seat order and with source labels', () => {
    const s = setup(),
        round = discussion(s);
    expect(teaExcerpt(s, round, new Set())).toBe('');
    const text = teaExcerpt(s, round, new Set(['2:0', '1:0', '0:1', '9:0']));
    expect(text).toContain('Second <tag>');
    expect(text).toContain(round.seats[0].name);
    expect(text).toContain('Harbor');
    expect(text.indexOf('Second')).toBeLessThan(text.indexOf('Third'));
    expect(text).not.toContain('First');
    expect(text).not.toContain('Not a completed answer');
    expect(text).not.toContain(round.background);
    expect(text).not.toContain(round.directive);
});

test('late, failed and stopped seats do not hide an earlier reply or copy partial output', () => {
    const s = setup(),
        round = discussion(s);
    const append = vi.fn(),
        follow = vi.fn();
    const status: TeaSpeech['status'][] = [
        'speaking',
        'tool',
        'setup',
        'quota',
        'model',
        'stopped',
        'failed',
    ];
    for (const state of status) {
        round.seats[1].status = state;
        const html = renderToStaticMarkup(
            createElement(TeaReplies, {
                s,
                round,
                append,
                follow,
                newTopic: vi.fn(),
                disabled: false,
            }),
        );
        expect(html).toContain('data-status="' + state + '"');
        expect(html).toContain('Second &lt;tag&gt;');
        expect(html).not.toContain('Not a completed answer');
        expect(html.match(/data-testid="tea-quote"/g)).toHaveLength(3);
        expect(html).toMatch(/data-testid="tea-append"[^>]*disabled/);
        expect(html).toMatch(/data-testid="tea-follow"[^>]*disabled/);
    }
    expect(append).not.toHaveBeenCalled();
    expect(follow).not.toHaveBeenCalled();
});

test('a missing or newly restricted source cannot fall back to another draft', () => {
    const s = setup(),
        [origin, other] = s.state.threads;
    expect(teaDestinations(s)).toEqual([origin, other]);
    expect(teaDestinations(s, origin.id)).toEqual([origin]);
    expect(teaDestinations(s, 'removed')).toEqual([]);
    origin.options.permission = 'read';
    expect(teaDestinations(s, origin.id)).toEqual([]);
    expect(teaDestinations(s)).toEqual([other]);
    s.state.pendingRemoval = other.id;
    expect(teaDestinations(s)).toEqual([]);
    const html = renderToStaticMarkup(
        createElement(TeaReplies, {
            s,
            round: { ...discussion(s), source: undefined },
            append: vi.fn(),
            follow: vi.fn(),
            newTopic: vi.fn(),
            disabled: false,
        }),
    );
    expect(html).not.toContain('tea-append');
    expect(html).toContain('tea-copy');
});
