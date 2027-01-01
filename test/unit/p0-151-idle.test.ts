import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { preview } from '../../src/main/preview';
import { ChangesPreview } from '../../src/renderer/flow';
import { ToolCard } from '../../src/renderer/tool-card';
import type { Preview } from '../../src/shared/flow';

function tool(value: Preview, running = false) {
    return createElement(ToolCard, {
        card: {
            key: 'edit',
            kind: 'tool',
            toolState: running ? 'running' : 'completed',
            d: { type: 'fileChange', title: 'Edit notes', preview: value },
        },
        thread: 'chat',
        lang: 'zh-TW',
    });
}

test('a long edit history keeps searchable text without a DOM node per diff line', () => {
    const edits = Array.from({ length: 100 }, (_, i) => {
        const lines = (label: string) =>
            Array.from({ length: 20 }, (_, j) => label + ' ' + i + ':' + j).join('\n');
        const value = preview(
            'Edit',
            { file_path: 'notes.txt', old_string: lines('alpha'), new_string: lines('beta') },
            '',
        )!;
        return createElement('section', { key: i }, tool(value), createElement(ChangesPreview, { value }));
    });
    const html = renderToStaticMarkup(createElement('main', {}, edits));
    expect(html.match(/class="tool tool-step"/g)).toHaveLength(100);
    expect(html.match(/class="(?:add diff-add|del diff-del)"/g)).toHaveLength(400);
    expect(html.match(/[+-](?:alpha|beta) \d+:\d+\n/g)).toHaveLength(8000);
    expect(html).toContain('-alpha 0:0\n-alpha 0:1\n');
    expect(html).toContain('+beta 99:19\n');
});

test('a closed edit keeps the native summary, reveal button and complete line markers on updates', () => {
    const edit = (diff: string) =>
        preview('fileChange', { changes: [{ path: 'notes.txt', kind: { type: 'update' }, diff }] }, '')!;
    const hunk = '@@ here\n common\n-<old>\n-\n+new\n++prefix\n';
    const active = renderToStaticMarkup(tool(edit(hunk), true));
    expect(active).toContain('<details class="tool tool-step" data-tool-type="fileChange"><summary>');
    expect(active).toContain('data-tool-state="running"');
    expect(active).toContain('class="reveal-file"');
    expect(active).toContain('<span class="del diff-del">-&lt;old&gt;\n-\n</span>');
    expect(active).toContain('<span class="add diff-add">+new\n++prefix\n</span>');
    const done = renderToStaticMarkup(tool(edit(hunk + ' tail\n-last\n+final\n')));
    expect(done).toContain('data-tool-state="completed"');
    const text = done.match(/<pre>([\s\S]*?)<\/pre>/)![1].replace(/<[^>]+>/g, '');
    expect(text).toBe(hunk.replace('<old>', '&lt;old&gt;') + ' tail\n-last\n+final\n');
});
