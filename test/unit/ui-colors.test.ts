import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parse } from 'postcss';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import {
    accessMode,
    Count,
    StatusBadge,
    toneOfAssignment,
    toneOfInbox,
    toneOfPose,
    toneOfReceipt,
    toneOfTask,
    toneOfThread,
    toneOfVerification,
} from '../../src/renderer/status-badge';
import { cardRows, newestFirst } from '../../src/renderer/islands/long-cards';
import { kindLabels, type Snapshot } from '../../src/shared/types';
import { budgetMessage } from '../../src/shared/quota';
import { tempDir } from '../fixtures/temp-dir';

const base = join(process.cwd(), 'src', 'renderer');
function sources(dir: string, extension: string, root = dir): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const file = join(dir, entry.name);
        // Relative build paths used to land under the renderer root. Do not
        // exempt out/, assets/, nested components or any bundled filename.
        if (entry.isDirectory()) {
            if (dir === root && entry.name === '.cache') return [];
            return sources(file, extension, root);
        }
        return file.endsWith(extension) ? [file] : [];
    });
}
function readStyles(root: string) {
    return sources(root, '.css').map(file => ({
        file: relative(root, file).split(sep).join('/'),
        css: parse(readFileSync(file, 'utf8'), { from: file }),
    }));
}
const styles = readStyles(base);

// Only artwork, illustration, data series and masks (U4 §10), never a whole stylesheet.
const art: Record<string, string[]> = {
    'islands/islands.css:.arch-window': ['#849fbc', '#1f3746'],
    // Life island illustrations: sea behind the map and sky/grass behind the diary sprites.
    'islands/town.css:.town-water': ['#849fbc', '#b7d7de99'],
    'islands/town.css:.town-vignette': ['#b9d9dd', '#adc95e'],
    'islands/islands.css:.arch-spot button:focus-visible': ['#204457'],
    'islands/room.css:.room-scroll': ['#f9efdc', '#c5dad9', '#91b4bd'],
    'islands/room.css:.room-hit:focus-visible, .room-hit:hover': ['#31505c'],
    'life.css:.life-hearts': ['#c0566a'],
    'chat.css:.relay-tear': ['#0000', '#000'],
};
// Opaque or inset "shadows" can be coloured rails in disguise. Only exempt existing dark shadows.
const shadows = new Set([
    '#142d3750',
    '#0000000f',
    '#0007',
    '#0003',
    '#14251b30',
    '#23452b09',
    '#23372a33',
    '#1e342326',
    '#17292130',
    '#20374733',
    'rgb(0 0 0 / 0.2)',
    'rgb(0 0 0 / 0.18)',
]);
const backdrops = new Set([
    'style.css:.m4dialog::backdrop',
    'style.css:.cp-dialog::backdrop',
    'attachment-pictures.css:.picture-full::backdrop',
    'style.css:.thread-scrim',
    'agent-catalog.css:.welcome-dialog::backdrop',
    'flow.css:.delivery-controls dialog::backdrop',
]);
function exempt(file: string, selector: string, prop: string, token: string) {
    const key = file + ':' + selector;
    return (
        art[key]?.includes(token) ||
        // D12: file additions retain a green marker even in neutral themes, not a general status colour.
        (key === 'files.css:.files-panel' &&
            prop === '--file-insert' &&
            ['#14764a', '#77dba0'].includes(token)) ||
        (file === 'tasks.css' && selector === ':root' && /^--(isle-[0-5]|coordinator-series)$/.test(prop)) ||
        (file === 'stats.css' && selector === '.stats-page' && /^--[bh][0-4]$/.test(prop)) ||
        (file === 'timeline-detail.css' &&
            prop === 'fill' &&
            /^\.type-(command|fileChange|read, \.type-search|web|agent)$/.test(selector)) ||
        (prop === 'background' && backdrops.has(key))
    );
}
// Ignore alpha, including transparent fallbacks. A new yellow theme token is also a regression.
function yellow(token: string) {
    let rgb: number[];
    if (token.startsWith('#')) {
        const hex = token.length <= 5 ? token.slice(1).replace(/./g, '$&$&') : token.slice(1);
        rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    } else {
        rgb = (token.match(/[\d.]+%?/g) ?? [])
            .slice(0, 3)
            .map(x => parseFloat(x) / (x.endsWith('%') ? 100 : 255));
    }
    const [r, g, b] = rgb,
        high = Math.max(...rgb),
        low = Math.min(...rgb),
        d = high - low,
        l = (high + low) / 2;
    if (!d || l < 0.2 || l > 0.98 || d / (1 - Math.abs(2 * l - 1)) < 0.4) return false;
    const hue = 60 * (high === r ? (g - b) / d : high === g ? 2 + (b - r) / d : 4 + (r - g) / d);
    return hue >= 30 && hue <= 70;
}
test('detect amber and cream, including short hex, alpha, rgb and percentage syntax', () => {
    for (const token of [
        '#fc4',
        '#fc4a',
        '#fff3d2',
        '#fff5d8aa',
        '#fffdf3',
        '#ffdc9a',
        '#ffe066',
        '#fffbed',
        '#f7edcf',
        '#c39b57',
        '#e8b757',
        '#e5ae44',
        '#7a5200',
        'rgba(255,214,102,0.55)',
        'rgb(100% 84% 40% / 0.5)',
    ])
        expect(yellow(token), token).toBe(true);
    for (const token of ['#fffefa', '#f8f8f3', '#edf0e8', '#a33a2d'])
        expect(yellow(token), token).toBe(false);
});
test('inline SVG in the timeline and other renderer components cannot bring amber back', () => {
    const failures: string[] = [];
    for (const file of sources(base, '.tsx')) {
        for (const token of readFileSync(file, 'utf8').match(/#[a-f0-9]{3,8}\b|\brgba?\([\d.%\s,/]+\)/gi) ??
            []) {
            if (yellow(token)) failures.push(relative(base, file) + ':' + token);
        }
    }
    expect(failures).toEqual([]);
});
function colorFailures(styles: ReturnType<typeof readStyles>) {
    const failures: string[] = [];
    for (const { file, css } of styles)
        css.walkDecls(d => {
            if (d.parent?.type !== 'rule') return;
            const selector = d.parent.selector.replace(/\s+/g, ' ');
            const where = file + ':' + d.source?.start?.line + ' ' + selector + ' ' + d.toString();
            if (/--(?:warnbg|warn|attn)\b/i.test(d.toString())) failures.push(where);
            const theme =
                ((file === 'style.css' && selector === ':root') ||
                    (file === 'chat.css' && /^:root\[data-theme=/.test(selector))) &&
                /^--(paper|card|side|muted|ink|line|accent|active|on|alert)$/.test(d.prop);
            const syntax =
                file === 'markdown.css' &&
                selector.includes('.hljs-') &&
                d.value.startsWith('hsl(from var(--ink)');
            if (!syntax && /\b(?:hsla?|hwb|oklch|lch|lab|oklab|color)\(/i.test(d.value)) failures.push(where);
            for (const token of d.value.match(/#[a-f0-9]{3,8}\b|\brgba?\([^)]*\)/gi) ?? []) {
                if (exempt(file, selector, d.prop, token)) continue;
                const shadow =
                    (d.prop === 'box-shadow' || d.prop === '--shadow') &&
                    !d.value.includes('inset') &&
                    shadows.has(token);
                if (yellow(token) || !(theme || shadow)) failures.push(where);
            }
            const colorProp =
                /^(?:background(?:-color)?|color|fill|stroke|border(?:-\w+)?|outline|accent-color|box-shadow)$/.test(
                    d.prop,
                );
            if (
                (d.prop.startsWith('--') || colorProp) &&
                /(?<![-\w])(?:yellow|gold|orange|red|white|black|gray|grey|khaki|beige|wheat|ivory)\b/i.test(
                    d.value,
                )
            )
                failures.push(where);
            if (colorProp) {
                if (
                    /\.(?:badge|tag|hint|hint-box|count|sdot|tip|arch-(?:bubble|cards?|mail)|float-(?:bubble|dot|mail))\b/.test(
                        selector,
                    ) &&
                    !/var\(|^(none|transparent|currentColor|inherit|0)$/i.test(d.value) &&
                    d.prop !== 'box-shadow' &&
                    !/^(?:border|outline)-(?:radius|width|style|offset)$/.test(d.prop)
                )
                    failures.push(where);
            }
        });
    return failures;
}
test('renderer colors are theme-derived; artwork and chart exceptions are local', () => {
    expect(colorFailures(styles)).toEqual([]);
});
test('renderer scratch output is isolated without exempting nested source CSS or TSX', () => {
    const root = tempDir(join(process.cwd(), '.cache/test/150-r2-colors-'));
    for (const sub of ['.cache/q35/out', 'panels/out']) {
        const dir = join(root, sub);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'index.css'), ':root { --tone-wait: var(--ink) } .panel { color: #fc4 }');
        writeFileSync(join(dir, 'view.tsx'), 'export const color = "#fc4"');
    }
    const found = readStyles(root);
    expect(found.map(s => s.file)).toEqual(['panels/out/index.css']);
    expect(colorFailures(found)).toEqual(['panels/out/index.css:1 .panel color: #fc4']);
    expect(sources(root, '.tsx')).toEqual([join(root, 'panels/out/view.tsx')]);
});
test('one set of shared tones on the root; Chromium must use the themed scrollbar', () => {
    const names: string[] = [];
    for (const { file, css } of styles)
        css.walkDecls(d => {
            if (/^--(?:tone-|scroll-thumb)/.test(d.prop)) {
                expect([file, d.parent?.type, d.parent?.parent?.type]).toEqual(['style.css', 'rule', 'root']);
                if (d.parent?.type === 'rule') expect(d.parent.selector).toBe(':root');
                expect(d.value).toMatch(/var\(--(?:ink|accent|alert)\)/);
                names.push(d.prop);
            }
            if (/^scrollbar-(width|color)$/.test(d.prop) && d.value !== 'none') {
                const parent = d.parent?.parent;
                expect(parent?.type === 'atrule' && parent.name === 'supports' && parent.params).toBe(
                    'not selector(::-webkit-scrollbar)',
                );
            }
        });
    expect(names.sort()).toEqual(
        [
            '--tone-wait',
            '--tone-done',
            '--tone-solid',
            '--tone-soft',
            '--tone-error',
            '--tone-error-soft',
            '--tone-done-soft',
            '--scroll-thumb',
            '--scroll-thumb-hover',
        ].sort(),
    );
    expect(styles.find(x => x.file === 'style.css')?.css.toString()).toMatch(
        /::-webkit-scrollbar-thumb\s*\{[^}]+var\(--scroll-thumb\)/,
    );
});
test('watch states, including real budget message code and quota vs failure', () => {
    const states = [
        'approval',
        'question',
        'stuck',
        'loop',
        'failed',
        'limit',
        'running',
        'thinking',
        'quiet',
        'done',
        'stopped',
        'relayed',
        'idle',
    ];
    expect(states.map(state => toneOfThread({ state }).tone)).toEqual([
        'wait',
        'wait',
        'wait',
        'wait',
        'error',
        'hold',
        'busy',
        'busy',
        'busy',
        'done',
        'quiet',
        'quiet',
        'quiet',
    ]);
    expect(toneOfThread({ state: 'question' }).icon).toBe('ask');
    expect(
        toneOfThread({ state: 'stopped', code: budgetMessage({ scope: 'task', cap: 50, used: 52 }).code }),
    ).toEqual({ tone: 'hold', icon: 'limit' });
    expect(toneOfThread({ state: 'stopped' }).icon).toBe('stop');
});
test('board overrides, verification and receipt states', () => {
    expect(
        [
            'draft',
            'ready',
            'queued',
            'blocked',
            'running',
            'verifying',
            'paused',
            'review',
            'missing',
            'failed',
            'stopped',
            'done',
        ].map(x => toneOfAssignment(x).tone),
    ).toEqual([
        'quiet',
        'quiet',
        'quiet',
        'quiet',
        'busy',
        'busy',
        'hold',
        'wait',
        'wait',
        'error',
        'quiet',
        'done',
    ]);
    expect(toneOfAssignment('ready', 'quota').icon).toBe('clock');
    expect(toneOfAssignment('ready', 'budget').icon).toBe('limit');
    expect(toneOfAssignment('verifying').spin).toBe(true);
    const task = { summarizing: false, waiting: true, ended: true, reported: false };
    expect(toneOfTask(task).tone).toBe('wait');
    expect(toneOfTask({ ...task, halted: true }).icon).toBe('pause');
    expect(toneOfTask({ ...task, summarizing: true }).tone).toBe('busy');
    expect(toneOfTask({ ...task, reported: true }).tone).toBe('done');
    expect(
        ['queued', 'running', 'passed', 'timeout', 'failed', 'error', 'interrupted'].map(
            x => toneOfVerification(x).tone,
        ),
    ).toEqual(['quiet', 'busy', 'done', 'error', 'error', 'error', 'hold']);
    expect(
        ['queued', 'sending', 'accepted', 'dismissed', 'uncertain', 'failed', 'resent'].map(
            x => toneOfReceipt(x).tone,
        ),
    ).toEqual(['quiet', 'busy', 'done', 'done', 'wait', 'error', 'quiet']);
});
test('inbox: only live items are emphasized, closed items keep their icon', () => {
    const expected = {
        approval: 'wait',
        draft: 'wait',
        council: 'wait',
        review: 'wait',
        missing: 'wait',
        budget: 'wait',
        delivery: 'wait',
        merge: 'wait',
        stuck: 'wait',
        loop: 'wait',
        question: 'wait',
        failed: 'error',
        removal: 'error',
        ledgerRecovery: 'error',
        limit: 'hold',
        quota: 'hold',
        interrupted: 'hold',
        done: 'done',
        taskDone: 'done',
    };
    for (const kind of Object.keys(kindLabels) as (keyof typeof kindLabels)[]) {
        const live = toneOfInbox(kind, true);
        expect(live.tone, kind).toBe(expected[kind]);
        expect(toneOfInbox(kind, false)).toEqual({ tone: 'quiet', icon: live.icon });
    }
    expect(renderToStaticMarkup(React.createElement(Count, { n: 0, label: '', tone: 'quiet' }))).toBe('');
});
test('pose: only × at rank 2 is a failure; badges include non-colour cues', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(rank => toneOfPose({ rank }).tone)).toEqual([
        'wait',
        'wait',
        'wait',
        'busy',
        'hold',
        'done',
        'quiet',
    ]);
    expect(toneOfPose({ rank: 2, sign: '×' }).tone).toBe('error');
    for (const tone of ['wait', 'done', 'hold', 'error'] as const) {
        const html = renderToStaticMarkup(
            React.createElement(StatusBadge, { tone, small: true, label: 'sample' }),
        );
        expect(html).toContain('badge ' + tone + ' sm');
        expect(html).toContain('<svg');
        expect(html).not.toMatch(/<button|role="status"|tabindex=/i);
    }
});
test('access means the active mode, not the permission Codex will restore after planning', () => {
    expect(accessMode('codex', { permission: 'full', mode: 'plan' })).toBe('plan');
    expect(accessMode('acp', { permission: 'full' })).toBe('turbo');
    expect(accessMode('claude', { permission: 'full' })).toBe('full');
    expect(accessMode('codex', { permission: 'read' })).toBe('read');
    expect(accessMode('acp', { permission: 'ask' })).toBeUndefined();
});
test('island cards: newest completions across threads, 3 rows and exact overflow count', () => {
    const cards = Array.from({ length: 10 }, (_, i) => ({ key: 'a:' + i, thread: 'a', ms: i }));
    cards[0] = { key: 'b:1', thread: 'b', ms: 20 };
    const logs: Snapshot['logs'] = {
        a: cards.slice(1).map(c => ({ seq: c.ms, at: c.ms, threadId: 'a', kind: 'turn.ended', data: {} })),
        b: [{ seq: 1, at: 30, threadId: 'b', kind: 'turn.ended', data: {} }],
    };
    const ordered = newestFirst(cards, logs);
    expect(ordered.slice(0, 2).map(c => c.key)).toEqual(['b:1', 'a:9']);
    for (const [n, count, more] of [
        [0, 0, 0],
        [1, 1, 0],
        [2, 2, 0],
        [3, 3, 0],
        [4, 2, 2],
        [10, 2, 8],
    ]) {
        expect(cardRows(ordered.slice(0, n))).toEqual({ visible: ordered.slice(0, count), more });
    }
});
