import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { ToolCard } from '../../src/renderer/tool-card';
import { createViewSelector, toolRows, view, type Card } from '../../src/renderer/view';
import { t, tr } from '../../src/shared/i18n';
import type { Event } from '../../src/shared/types';

const render = (card: Card) =>
    renderToStaticMarkup(createElement(ToolCard, { card, lang: 'zh-TW', thread: 't' }));
function stream() {
    const select = createViewSelector();
    let events: Event[] = [];
    return (kind: Event['kind'], data: Event['data'] = {}, turnId = 'one') => {
        events = [...events, { threadId: 't', seq: events.length + 1, at: 1, turnId, kind, data }];
        const { cards } = select(events);
        expect(cards).toEqual(view(events).cards);
        return toolRows(cards);
    };
}
test('streamed output stays active until done, mixed runs show failures even while collapsed and running', () => {
    const send = stream();
    send('turn.started');
    send('tool.started', { type: 'command', id: 'one', title: 'run' });
    send('tool.output', { id: 'one', text: 'line' });
    const [live] = send('tool.output', { id: 'one', text: ' two' });
    expect(render(live)).toContain('class="spin"');
    expect(render(live)).toContain('line two');
    send('tool.done', { id: 'one', status: 'completed', exitCode: 1 });
    const run = send('tool.started', { id: 'two', type: 'read', title: 'inspect' });
    expect(run).toHaveLength(1);
    const html = render(run[0]);
    expect(html).toContain('tool-run');
    expect(html).toContain('data-tool-state="failed"');
    expect(html).toContain('data-tool-state="running"');
    expect(html).not.toMatch(/<details open|line two/);
    const [final] = send('tool.done', { id: 'two' });
    expect(final.key).toBe(run[0].key);
    expect(render(final)).not.toMatch(/class="spin"|data-tool-state="completed"/);
    expect(final.children?.map(c => c.toolState)).toEqual(['failed', 'completed']);
    expect(final.children?.[0].d.output).toBe('line two');
});

test('an output-free image tool has no empty disclosure; a path is useful even with no stdout', () => {
    const send = stream();
    send('turn.started');
    send('tool.started', { type: 'other', title: 'view_image', id: 'one' });
    const [image] = send('tool.done', { id: 'one', output: ' \r\n' });
    const html = render(image);
    expect(html).toContain('view_image');
    expect(html).toContain('data-tool-state="completed"');
    expect(html).not.toMatch(/<details|<pre/);
    const [run] = send('tool.done', { type: 'read', title: 'view_image', id: 'two', fullPaths: ['pic.png'] });
    expect(render(run)).toContain('×1');
    expect(render(run)).toContain('data-tool-state="completed"');
    const path = render(run.children![1]);
    expect(path).toContain('reveal-file');
    expect(path).not.toContain(tr('chat.noOutputYet'));
    expect(path).not.toContain('<pre');
});

test('a missing final tool frame never leaves a spinner or manufactures a success', () => {
    for (const status of ['interrupted', 'failed', 'completed']) {
        const send = stream();
        send('turn.started');
        send('tool.started', { id: 'one', type: 'command' });
        const [tool] = send('turn.ended', { status });
        expect(tool.toolState).toBe(status === 'completed' ? 'unknown' : 'stopped');
        expect(render(tool)).not.toContain('class="spin"');
    }
});

test('automatic grants stay in order without splitting a run or contributing to counts and status', () => {
    const send = stream();
    send('turn.started');
    send('tool.started', { id: 'a', type: 'command' });
    send('permission.auto', { id: 'audit-a', title: 'first', params: 'args', detail: 'raw' });
    expect(send('tool.done', { id: 'a' }).map(c => c.kind)).toEqual(['tool', 'turbo']);
    send('tool.started', { id: 'b', type: 'command' });
    const [live] = send('permission.auto', { id: 'audit-b', by: 'worker', title: 'second', detail: 'cmd' });
    expect(render(live)).toContain('class="spin"');
    const rows = send('tool.done', { id: 'b' });
    expect(rows).toHaveLength(1);
    const [group] = rows;
    expect(group.kind).toBe('tool-run');
    expect(group.key).toBe(live.key);
    const html = render(group);
    expect(html).toContain(t('zh-TW', 'tool.command', { target: '×2' }));
    expect(html).toContain('data-tool-state="completed"');
    expect(html).not.toMatch(/undefined|×1|class="spin"/);
    const steps = group.children!;
    expect(steps.map(c => c.d.id)).toEqual(['a', 'audit-a', 'b', 'audit-b']);
    expect(render(steps[1])).toContain(t('zh-TW', 'models.auto', { title: 'first' }));
    expect(render(steps[1])).toContain('<pre>args</pre>');
    expect(render(steps[3])).toContain(t('zh-TW', 'allow.workerAuto', { title: 'second' }));
    expect(render(steps[3])).toContain('<pre>cmd</pre>');
});

test('standalone grants remain individually accessible and cannot bridge requests or turns', () => {
    const send = stream();
    send('turn.started');
    send('permission.auto', { id: 'x' });
    const audits = send('permission.auto', { id: 'y' });
    expect(audits.map(c => c.kind)).toEqual(['turbo', 'turbo']);
    send('tool.done', { id: 'a', type: 'command' });
    send('permission.auto', { id: 'auto' });
    send('approval.requested', { id: 'wait' });
    send('tool.done', { id: 'b', type: 'command' });
    send('permission.auto', { id: 'grant' });
    send('turn.started', {}, 'two');
    const rows = send('tool.done', { id: 'c', type: 'command' }, 'two');
    expect(rows.map(c => c.kind)).toEqual([
        'turbo',
        'turbo',
        'tool',
        'turbo',
        'approval',
        'tool',
        'turbo',
        'tool',
    ]);
});

test('do not absorb requests, user input, previews, tasks, replies or another turn', () => {
    const send = stream();
    send('turn.started');
    send('tool.done', { id: 'a', type: 'command' });
    send('tool.done', { id: 'b', type: 'command' });
    send('approval.requested', { id: 'approval' });
    send('tool.done', { id: 'c', type: 'read' });
    send('input.requested', { id: 'ask' });
    send('tool.done', { id: 'd', type: 'read' });
    send('tool.done', { id: 'e', type: 'other', preview: { files: [] } });
    send('tool.done', { id: 'f', type: 'other', todos: [] });
    send('message.done', { id: 'msg', text: 'reply', role: 'assistant' });
    send('tool.done', { id: 'g', type: 'web' });
    send('turn.started', {}, 'two');
    const rows = send('tool.done', { id: 'h', type: 'search' }, 'two');
    expect(rows.map(c => c.kind)).toEqual([
        'tool-run',
        'approval',
        'tool',
        'input',
        'tool',
        'tool',
        'tool',
        'message',
        'tool',
        'tool',
    ]);
    expect(render(rows[0])).toContain('×2');
});
