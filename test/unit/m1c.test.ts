import { say } from '../../src/shared/i18n';
import { expect, test } from 'vitest';
import { Normalizer, pathLabel } from '../../src/main/providers/normalize';
import { Claude } from '../../src/main/providers/claude';
import type { Run } from '../../src/main/providers/types';
import { Activity } from '../../src/shared/activity';
import { view } from '../../src/renderer/view';
import { zero, type Event } from '../../src/shared/types';

function turn(cwd = '') {
    const events: Event[] = [];
    const n = new Normalizer(
        (kind, data) =>
            events.push({ kind, data, turnId: 't', threadId: 's', at: 1, seq: events.length + 1 }),
        'i',
        zero(),
        0,
        cwd,
    );
    n.start('測試');
    return { n, events };
}
test('沒有正式快照的整串與 CLI 正式回報的零可區分', () => {
    const { n, events } = turn();
    expect(view([]).hasOfficialUsage).toBe(false);
    n.delta('m', 'abcd');
    expect(view(events).hasOfficialUsage).toBe(false);
    n.end('interrupted');
    expect(view(events)).toMatchObject({ hasOfficialUsage: false, unreportedTurns: 1 });
    const next = turn();
    next.n.claude({ type: 'result', subtype: 'success', usage: { input_tokens: 0, output_tokens: 0 } });
    expect(view([...events, ...next.events.map(e => ({ ...e, turnId: 'next' }))])).toMatchObject({
        hasOfficialUsage: true,
        total: zero(),
        unreportedTurns: 1,
    });
});
test('晚到的非最終快照更新輸入；正式輸出與即時估算不重複相加', () => {
    const { n, events } = turn();
    const stream = (event: any) => n.claude({ type: 'stream_event', event });
    stream({ type: 'message_start', message: { id: 'm', usage: { input_tokens: 4, output_tokens: 2 } } });
    n.delta('m', '12345678');
    const snapshot = (out: number, reason: string | null) =>
        stream({
            type: 'message_delta',
            delta: { stop_reason: reason },
            usage: { input_tokens: 5, cache_read_input_tokens: 11, output_tokens: out },
        });
    snapshot(2, null);
    expect(view(events)).toMatchObject({
        current: { estimated: true, input: 5, cacheRead: 11, output: 4 },
        total: { input: 5, cacheRead: 11, output: 2 },
    });
    snapshot(7, null);
    expect(view(events).current).toMatchObject({ estimated: true, output: 7 });
    n.delta('m', 'abcd');
    snapshot(7, null);
    expect(view(events).current.output).toBe(8);
    snapshot(6, 'end_turn');
    expect(view(events)).toMatchObject({ current: { estimated: false, output: 6 }, total: { output: 6 } });
});
const root = 'C:\\work\\project';
test.each([
    ['C:\\work\\project\\hello2.txt', 'hello2.txt'],
    ['c:\\work\\project\\src\\x.ts', 'src\\x.ts'],
    ['C:\\work\\project-other\\x.ts', 'C:\\work\\project-other\\x.ts'],
    ['D:\\elsewhere\\x.ts', 'D:\\elsewhere\\x.ts'],
    ['..\\outside.txt', 'C:\\work\\outside.txt'],
])('批准標題、工具摘要與活動使用同一個路徑：%s', (file, label) => {
    const { n, events } = turn(root);
    expect(pathLabel(root, file)).toBe(label);
    n.claude({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'w', name: 'Write', input: { file_path: file } }] },
    });
    const tool = events.at(-1)!;
    expect(tool.data).toMatchObject({
        title: '修改 ' + label,
        target: label,
        fullPaths: [file.startsWith('..') ? label : file],
    });
    expect(say('zh-TW', new Activity().apply(tool.kind, tool.data))).toBe('正在改 ' + label);
    expect(n.approvalTarget({ path: file })).toBe(label);
    const claude = new Claude({ raw() {}, save() {}, models() {} });
    claude.run = { cwd: root, n, approvals: new Map() } as Run;
    const input = { file_path: file };
    claude.message({
        type: 'control_request',
        request_id: 'ask',
        request: { subtype: 'can_use_tool', tool_name: 'Write', input },
    });
    const request = events.at(-1)!;
    expect(request.data.title).toBe(label);
    expect(say('zh-TW', new Activity().apply(request.kind, request.data))).toBe('等你批准：' + label);
    expect(input.file_path).toBe(file);
});
