import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { defaults } from '../../src/main/store';
import { LanguageContext } from '../../src/renderer/language';
import { Markdown } from '../../src/renderer/markdown';
import { TaskPage } from '../../src/renderer/task-page';
import type { Task } from '../../src/shared/tasks';
import type { Snapshot } from '../../src/shared/types';

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));
const table = '| Task | State | Time |\n| :--- | :---: | ---: |\n| **U2** | Ready | 30s |';

test('GFM table has a scroll container and keeps header and cell alignment', () => {
    const html = render(table);
    expect(html).toContain('<div class="md-table"><table><thead>');
    for (const tag of ['th', 'td']) {
        const cells = html.match(new RegExp('<' + tag + ' [^>]+>', 'g'));
        expect(cells).toEqual(['left', 'center', 'right'].map(a => `<${tag} style="text-align:${a}">`));
    }
    expect(html).toContain('<strong>U2</strong>');
});

test('task boxes stay read-only in nested lists; deleted items remain readable', () => {
    const html = render('1. Review\n   - [x] Done\n   - [ ] ~~Later~~');
    expect(html).toContain('<ol>');
    expect(html).toContain('<ul class="contains-task-list">');
    const boxes = html.match(/<input[^>]+>/g)!;
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
        expect(box).toContain('type="checkbox"');
        expect(box).toContain('disabled');
    }
    expect(boxes[0]).toContain('checked');
    expect(boxes[1]).not.toContain('checked');
    expect(html).toContain('<del>Later</del>');
});

test('headings, quotes, dividers, mentions and inline code do not create a code toolbar', () => {
    const html = render('## Review\n\n> @Island check `@sample`\n\n---');
    expect(html).toContain('<h2>Review</h2>');
    expect(html).toMatch(/<blockquote>\s*<p>@Island check <code>@sample<\/code>/);
    expect(html).toContain('<hr');
    expect(html).not.toMatch(/<button|hljs/);
});

test('only link labels survive, including GFM autolinks; no local or remote images', () => {
    const html = render(
        '[**report**](file:///private.md) [label](javascript:void) https://example.invalid\n\n' +
            '![remote](https://example.invalid/img.png) ![local](file:///local.png)',
    );
    expect(html).toContain('<strong>report</strong>');
    expect(html).toContain('label');
    expect(html).toContain('https://example.invalid');
    expect(html).not.toMatch(/<a\b|href=|<img\b|src=|file:|javascript:|\.png/);
});

test('file links in a thread keep rich labels and resolve drive, file URI and relative paths for Reveal', () => {
    const text = '[**art**](<E:/demo/family.zip>) [notes](file:///E:/a%20b.md#L2) [source](src/app.ts:8:2)';
    const html = renderToStaticMarkup(createElement(Markdown, { text, thread: 't' }));
    expect(html.match(/class="md-local-file"/g)).toHaveLength(3);
    for (const label of ['<strong>art</strong>', 'E:/demo/family.zip', 'E:/a b.md', 'src/app.ts'])
        expect(html).toContain(label);
    expect(html).not.toMatch(/<a\b|href=|file:|#L2|:8:2/);
    expect(render(text)).not.toContain('md-local-file');
});

test('a thread alone cannot activate unsafe links or load pictures outside a reply', () => {
    const text = [
        '[web](https://example.invalid)',
        '[script](javascript:42)',
        '[share](file://host/report.zip)',
        '[absolute](//host/share)',
        '[escape](%2e%2e/report.md)',
        '[shortcut](x.lnk)',
        '[url](ref.url)',
        '[bad](one%FF)',
        '[fragment](#start)',
        '![preview](pic.png)',
        '[control](bad%00name)',
    ].join(' ');
    const html = renderToStaticMarkup(createElement(Markdown, { text, thread: 't' }));
    expect(html).not.toMatch(/<button|<a\b|href=|<img\b|src=/);
});

const reply = (text: string) =>
    renderToStaticMarkup(
        createElement(Markdown, {
            text,
            thread: 't',
            reply: 'turn:message',
            workspace: 'E:\\project',
        }),
    );

test('a reply renders lazy placeholders, not destination URLs, and preserves ordinary file links', () => {
    const html = reply(
        [
            '![draft](./art/first%20draft.PNG)',
            '![final](<file:///E:/project/art/final draft.jpg>)',
            '![sample](E:\\project\\art\\wide shot.webp)',
            '![reference][pic]',
            '[**reveal**](art/first%20draft.PNG)',
            '[pic]: /E:/project/x.jpeg',
        ].join('\n\n'),
    );
    expect(html.match(/class="reply-image"/g)).toHaveLength(4);
    expect(html.match(/class="md-local-file"/g)).toHaveLength(1);
    expect(html).toContain('<strong>reveal</strong>');
    expect(html).toContain('art/first draft.PNG');
    expect(html).not.toMatch(/<img\b|src=|href=|file:|E:|base64/);
});

test('linked pictures have separate buttons, and code, escaped examples and raw HTML stay inert', () => {
    const html = reply(
        [
            '[**![preview](ok.png)**](docs/readme.md)',
            '\u0060![literal](not here.png)\u0060',
            '\\![escaped](not here.png)',
            '~~~\n![code](not here.png)\n~~~',
            '<img src="https://example.invalid/x.png" onerror="run()">',
        ].join('\n\n'),
    );
    expect(html.match(/class="reply-image"/g)).toHaveLength(1);
    expect(html).toContain('reveal-file');
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*<button|<img\b|example.invalid|onerror/);
});

test('Windows separators before punctuation cannot turn native paths into a different file', () => {
    const html = reply(
        [
            '![native](E:\\project\\.cache\\_first.png)',
            '![spaces](E:\\project\\.cache\\second draft.png)',
            '![internal](E:\\project\\.git\\hidden.png)',
            '![up](E:\\project\\..\\outside.png)',
            '![share](\\\\host\\share\\a.png)',
        ].join('\n\n'),
    );
    expect(html.match(/class="reply-image"/g)).toHaveLength(2);
    expect(html.match(/reply-image-note/g)).toHaveLength(3);
    expect(html).not.toMatch(/src=|href=|E:|host|\.git/);
});

test('blocked reply images show feedback without a request, shell link or destination in the DOM', () => {
    const urls = [
        'https://example.invalid/x.png',
        'data:image/png;base64,AAAA',
        'file://host/x.png',
        'file:///E:/private/x.png',
        '../x.png',
        '%2e%2e%5cx.png',
        'bad%FF.png',
        '//host/x.png',
        'a.svg',
        'page.html',
    ];
    const html = reply(urls.map(url => '![blocked](' + url + ')').join(' '));
    expect(html.match(/reply-image-note/g)).toHaveLength(urls.length);
    expect(html).not.toMatch(/<button|<img\b|<a\b|src=|href=|file:|https:|base64|\.png/);
});

test('skipHtml removes raw HTML but keeps literal code escaped', () => {
    const html = render('A <em>word</em>\n\n<script>hidden()</script>\n\n`<img>`');
    expect(html).toContain('A word');
    expect(html).not.toMatch(/<em>|<script|hidden\(\)|<img/);
    expect(html).toContain('<code>&lt;img&gt;</code>');
});

test.each([
    ['ts', 'const n: number = 10;'],
    ['js', 'const n = true;'],
    ['tsx', 'const view = <div />;'],
    ['json', '{"n":1}'],
    ['bash', 'echo "done"'],
    ['powershell', 'Write-Output "done"'],
    ['python', 'def read(): pass'],
    ['css', '.chip { color: red; }'],
    ['html', '<em>text</em>'],
    ['md', '# Title'],
    ['diff', '+added'],
    ['yaml', 'name: test'],
    ['rust', 'fn main() {}'],
    ['go', 'package main'],
    ['java', 'class Test {}'],
    ['c', 'int main(void) {}'],
    ['cpp', 'class Test {};'],
    ['csharp', 'class Test {}'],
    ['sql', 'SELECT 1;'],
])('%s fences show a language label, a copy button and highlighted tokens', (lang, body) => {
    const html = render(`\`\`\`${lang} extra\n${body}\n\`\`\``);
    expect(html).toContain(`<span>${lang}</span>`);
    expect(html).toMatch(/<button type="button"[^>]*>複製程式碼<\/button>/);
    expect(html).toContain(`<pre><code class="hljs language-${lang}">`);
    expect(html).toMatch(/<span class="hljs-[^"]+">/);
});

test('unknown and unlabeled blocks keep plain code without guessing a language', () => {
    const html = render('~~~not-a-language\n  const a = 1;\n~~~\n\n~~~\n  <x>\n~~~');
    expect(html).toContain('<span>not-a-language</span>');
    expect(html).toContain('  const a = 1;');
    expect(html).toContain('<span>純文字</span>');
    expect(html).toContain('  &lt;x&gt;');
    expect(html).not.toContain('hljs-');
});

test('the toolbar and GFM footnotes follow the interface language, backlinks stay inert', () => {
    const text = 'See note[^1]\n\n~~~\nabc\n~~~\n\n[^1]: Example';
    const html = renderToStaticMarkup(
        createElement(LanguageContext.Provider, { value: 'en' }, createElement(Markdown, { text })),
    );
    expect(html).toContain('Plain text');
    expect(html).toContain('Copy code');
    expect(html).toContain('Footnotes');
    expect(html).not.toContain('<a ');
});

test('every streamed prefix of a table and an open code fence renders; later deltas complete them', () => {
    const source = table + '\n| U3 | In progress |\n\n```ts\nconst s = "pending';
    for (let end = 0; end <= source.length; end++) {
        expect(() => render(source.slice(0, end))).not.toThrow();
    }
    const html = render(source);
    expect(html).toContain('In progress');
    expect(html).toContain('hljs-keyword');
    expect(html).toContain('pending');
    expect(render(source + '";\n```\n\nNext')).toContain('<p>Next</p>');
});

test('the coordinator summary renders the original table instead of flattening it into a list', () => {
    const settings = defaults();
    const t: Task = {
        id: 't',
        project: 'p',
        title: 'Test',
        goal: 'Report',
        createdAt: 1,
        phase: 'active',
        autoDispatch: false,
        reportToCoordinator: true,
        maxParallel: 1,
        assignments: [],
        coordinator: {
            island: settings.islands[0].id,
            thread: 'plan',
            options: { model: '', effort: '', permission: 'ask' },
        },
        reportTurn: 'summary',
    };
    const s: Snapshot = {
        settings,
        state: { tasks: [t], projects: [], threads: [] },
        inbox: [],
        models: {},
        waits: {},
        minuteMs: 60000,
        logs: {
            plan: [
                {
                    threadId: 'plan',
                    turnId: 'summary',
                    seq: 1,
                    at: 2,
                    kind: 'message.done',
                    data: { role: 'assistant', text: table },
                },
            ],
        },
    };
    const html = renderToStaticMarkup(
        createElement(TaskPage, {
            t,
            s,
            now: 3,
            open: () => {},
            act: async () => {},
            leave: () => {},
            answer: () => {},
        }),
    );
    expect(html).toMatch(/summary-preview[^>]*><div class="md-table"><table><thead>/);
    expect(html).toContain('<th style="text-align:right">Time</th>');
});

import { PlanContext } from '../../src/renderer/task-plan-card';
import { view } from '../../src/renderer/view';
import { fresh } from '../../src/shared/tasks';
import { languages, t as translate } from '../../src/shared/i18n';
import type { Event, Thread } from '../../src/shared/types';

test('cards replace only the addressed code blocks, retaining original JSON, copy and localized review', () => {
    const settings = defaults(),
        i = settings.islands[0];
    const thread: Thread = {
        id: 'chat',
        island: i.id,
        project: 'p',
        title: 'T',
        options: { model: '', effort: '', permission: 'ask' },
    };
    const assignment = { ...fresh(i.id), title: 'Build', brief: 'literal <script>', permission: 'full' };
    const raw = '```json\r\n' + JSON.stringify({ assignments: [assignment] }) + '\r\n```';
    const text = '🌊\r\n\r\n  ' + raw + '\r\n\r\n```json\n{"ordinary":2}\n```\n\n' + raw;
    const base = { threadId: thread.id, turnId: 't', at: 1 };
    const events: Event[] = [
        { ...base, seq: 1, kind: 'message.done', data: { id: 'm', role: 'assistant', text } },
        { ...base, seq: 2, kind: 'turn.ended', data: { status: 'completed' } },
    ];
    const s: Snapshot = {
        settings,
        state: { projects: [], threads: [thread], tasks: [] },
        models: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
        logs: { chat: events },
    };
    const plans = view(events).cards[0].plans;
    expect(render(text)).not.toContain('task-plan-card');
    expect(view(events.slice(0, 1)).cards[0].plans).toBeUndefined();
    for (const lang of languages) {
        settings.language = lang;
        const html = renderToStaticMarkup(
            createElement(
                LanguageContext.Provider,
                { value: lang },
                createElement(
                    PlanContext.Provider,
                    { value: { thread, s, open() {}, async adopt() {} } },
                    createElement(Markdown, { thread: thread.id, text, plans }),
                ),
            ),
        );
        expect(html.match(/data-testid="task-plan-card"/g)).toHaveLength(2);
        expect(html.match(/class="md-code"/g)).toHaveLength(3);
        expect(html).not.toContain('<script>');
        expect(html).toContain(i.name);
        for (const key of [
            'cardPlan.raw',
            'markdown.copy',
            'cardPlan.create',
            'task.batchWarning',
            'chat.fullAccess',
        ])
            expect(html).toContain(translate(lang, key));
    }
});
