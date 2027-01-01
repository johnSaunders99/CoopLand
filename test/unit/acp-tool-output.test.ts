import fs from 'node:fs';
import { expect, test } from 'vitest';
import { AcpTurn } from '../../src/main/providers/acp-turn';
import { Normalizer } from '../../src/main/providers/normalize';
import { view } from '../../src/renderer/view';
import type { Event } from '../../src/shared/types';

function start(events: Event[], turnId: string, dsh = false) {
    const n = new Normalizer((kind, data) => {
        events.push({ kind, data, turnId, threadId: 'test', seq: events.length + 1, at: Date.now() });
    }, 'acp');
    n.start('test');
    return new AcpTurn(n, dsh, { turnId });
}

// The four recordings use sequential prompts; dsh-acp-plain runs tools only in the second turn.
function replay(name: string) {
    const events: Event[] = [];
    let turn: AcpTurn | undefined;
    const lines = fs.readFileSync(`test/fixtures/cli-samples/${name}.jsonl`, 'utf8').trim().split(/\r?\n/);
    for (const line of lines) {
        const { dir, msg } = JSON.parse(line);
        if (dir === 'out' && msg.method === 'session/prompt')
            turn = start(events, String(msg.id), name.startsWith('dsh-'));
        if (dir !== 'in') continue;
        if (msg.method === 'session/update') turn?.update(msg.params.update);
        if (msg.result?.stopReason) {
            turn!.finish(msg.result);
            turn = undefined;
        }
    }
    return events;
}

const done = (events: Event[]) => events.filter(e => e.kind === 'tool.done').map(e => e.data);

test('dsh: the pwsh error and glob result reach the two tool cards', () => {
    const events = replay('dsh-acp-plain');
    const tools = view(events).cards.filter(c => c.kind === 'tool');
    expect(done(events)).toMatchObject([
        { target: 'pwsh', output: expect.stringContaining('UnauthorizedAccessException') },
        { target: 'glob', output: 'README.md' },
    ]);
    expect(tools.map(c => c.d.output)).toEqual(done(events).map(d => d.output));
    expect(tools[0].d.output).toMatch(/^\[stderr\][\s\S]*\[exit code: 1\]$/);
});

test('dsh: subagent start and wait preserve their own text', () => {
    expect(done(replay('dsh-acp-subagent'))).toMatchObject([
        { target: 'subagent', output: 'started subagent readme-reader' },
        { target: 'wait_agent', output: '{"timedOut":false}' },
    ]);
});

test('agy: keep the file diff and one copy of the approved command result', () => {
    const events = replay('agy-acp-approval');
    const [edit, command] = done(events);
    expect(edit).toMatchObject({ type: 'fileChange', output: '', preview: { files: [{ kind: 'add' }] } });
    expect(command).toMatchObject({ type: 'command', target: 'dir', status: 'completed', exitCode: 0 });
    expect(command.output.match(/hello\.txt/g)).toEqual(['hello.txt']);
    expect(command.output).toContain('README.md');
    expect(events.some(e => e.kind === 'tool.updated' && e.data.id === command.id)).toBe(false);
});

test('agy: cancelling at approval does not invent output or an exit code', () => {
    const events = replay('agy-acp-cancel-pending');
    expect(done(events)).toMatchObject([{ type: 'command', status: 'failed', output: '' }]);
    expect(done(events)[0].exitCode).toBeUndefined();
    expect(events.find(e => e.kind === 'turn.ended')?.data.status).toBe('interrupted');
});

test('live tool snapshots replace text, skip terminal references and survive a status-only finish', () => {
    const events: Event[] = [];
    const turn = start(events, 'live');
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'a' };
    turn.update({ ...update, sessionUpdate: 'tool_call', kind: 'execute', status: 'in_progress' });
    const terminal = { type: 'terminal', terminalId: 'hidden' };
    turn.update({ ...update, content: [terminal] });
    expect(events.some(e => e.kind === 'tool.updated')).toBe(false);
    turn.update({ ...update, rawOutput: { output: 'first' }, content: [{ type: 'text', text: 'ignored' }] });
    turn.update({
        ...update,
        rawOutput: { output: '' },
        content: [
            { type: 'content', content: { type: 'text', text: 'second' } },
            terminal,
            { type: 'text', text: 'line' },
        ],
    });
    expect(events.filter(e => e.kind === 'tool.updated').map(e => e.data.output)).toEqual([
        'first',
        'second\nline',
    ]);
    expect(view(events).cards.find(c => c.kind === 'tool')?.d.output).toBe('second\nline');
    turn.update({ ...update, status: 'completed' });
    expect(done(events)[0].output).toBe('second\nline');
});
