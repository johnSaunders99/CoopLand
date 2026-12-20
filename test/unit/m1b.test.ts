import { tempDir } from '../fixtures/temp-dir';
import { say } from '../../src/shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from 'vitest';
import { Store, uuid } from '../../src/main/store';
import { Normalizer } from '../../src/main/providers/normalize';
import { Activity } from '../../src/shared/activity';
import { zero, type Event } from '../../src/shared/types';
import { view } from '../../src/renderer/view';
const { needsBuild, needsInstall } = require('../../scripts/stale.cjs');
function scratch() {
    const base = path.resolve('.cache/test');
    fs.mkdirSync(base, { recursive: true });
    return tempDir(path.join(base, 'm1b-'));
}
function recorder(log: Event[] = [], turnId = 'a', baseline = zero(), cost = 0) {
    const n = new Normalizer(
        (kind, data) => log.push({ threadId: 't', turnId, seq: log.length + 1, at: 100, kind, data }),
        'i',
        baseline,
        cost,
    );
    n.start('測試');
    return { n, log };
}
test('空白 agentMessage 不建立卡片，也不抹除串流文字（含舊紀錄）', () => {
    const { n, log } = recorder();
    const done = (id: string) =>
        n.codex({ method: 'item/completed', params: { item: { type: 'agentMessage', id, text: '' } } });
    done('empty');
    n.delta('answer', '保留');
    done('answer');
    for (const id of ['empty', 'answer']) n.emit('message.done', { role: 'assistant', id, text: '' });
    expect(
        view(log)
            .cards.filter(c => c.d.role === 'assistant')
            .map(c => c.d.text),
    ).toEqual(['保留']);
});
test('工具、批准與活動優先使用內層指令，展開保留外層指令', () => {
    const { n, log } = recorder();
    const command = 'powershell.exe -Command ...',
        inner = 'echo one、echo two';
    const item = {
        type: 'commandExecution',
        id: 'x',
        command,
        commandActions: [{ command: 'echo one' }, { command: 'echo two' }],
    };
    n.codex({ method: 'item/started', params: { item } });
    const started = log.at(-1)!;
    expect(started.data).toMatchObject({ title: '執行 ' + inner, target: inner, rawCommand: command });
    expect(say('zh-TW', new Activity().apply(started.kind, started.data))).toBe('正在執行 ' + inner);
    expect(n.approvalCommand({ itemId: 'x' })).toBe(command);
    expect(n.approvalCommand({ itemId: 'x', command: 'echo requested' })).toBe('echo requested');
    expect(n.approvalTarget({ itemId: 'x', command })).toBe(inner);
    expect(n.approvalTarget({ itemId: 'x', command, commandActions: [{ command: 'echo ask' }] })).toBe(
        'echo ask',
    );
    n.codex({ method: 'item/completed', params: { item: { type: item.type, id: item.id, command } } });
    expect(view(log).cards.at(-1)?.d).toMatchObject({ title: '執行 ' + inner, rawCommand: command });
    expect(n.approvalTarget({ command })).toBe(command);
});
test('沒有正式增量不計入累計；未回報回合從歷史計數', () => {
    const { n: first, log } = recorder();
    const total = {
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 100,
    };
    const snapshot = { method: 'thread/tokenUsage/updated', params: { tokenUsage: { total } } };
    first.codex(snapshot);
    first.end('completed');
    const { n } = recorder(log, 'b', first.lastTotal);
    n.codex(snapshot);
    n.delta('m', '輸出的文字');
    n.codex(snapshot);
    n.end('interrupted');
    const { n: early } = recorder(log, 'c', zero(), 0.1);
    early.claude({
        type: 'result',
        terminal_reason: 'aborted_streaming',
        total_cost_usd: 0.1,
        usage: { input_tokens: 0 },
    });
    expect(view(log)).toMatchObject({
        current: { unreported: true, costUsd: 0 },
        total: { ...zero(), input: 100 },
        unreportedTurns: 2,
    });
});
test('中止保留訊息與尾段估算；累計只加正式數字；新會話從零起算，續接倒退或基線未知不報費用', () => {
    const { n, log } = recorder([], 'c', zero(), 0.1741914);
    n.claude({
        type: 'stream_event',
        event: {
            type: 'message_start',
            message: { id: 'm', usage: { cache_read_input_tokens: 123, output_tokens: 1 } },
        },
    });
    n.delta('m', 'abcd');
    n.claude({ type: 'result', terminal_reason: 'aborted_streaming', usage: {}, total_cost_usd: 0.1841136 });
    const v = view(log);
    expect(v.current).toMatchObject({ estimated: true, cacheRead: 123, output: 2 });
    expect(v.current.costUsd).toBeCloseTo(0.0099222, 9);
    expect(v.total).toMatchObject({ cacheRead: 123, output: 1 });
    const { n: resumed } = recorder(log, 'next', zero(), 0.1841136);
    resumed.claude({
        type: 'result',
        subtype: 'success',
        total_cost_usd: 0.015,
        usage: { output_tokens: 4 },
    });
    expect(view(log).current.costUsd).toBeUndefined();
    expect(view(log).current.output).toBe(4);
    const { n: reset } = recorder(log, 'fresh');
    reset.claude({ type: 'result', subtype: 'success', total_cost_usd: 0.015, usage: { output_tokens: 4 } });
    expect(view(log).current).toMatchObject({ estimated: false, output: 4, costUsd: 0.015 });
    const { n: legacy } = recorder(log, 'legacy');
    legacy.costBase = null;
    legacy.claude({ type: 'result', subtype: 'success', total_cost_usd: 0.9, usage: { output_tokens: 2 } });
    expect(view(log).current.costUsd).toBeUndefined();
});
function timestamp(root: string, file: string, seconds: number) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, '');
    fs.utimesSync(dest, seconds, seconds);
}
test('啟動器比較最舊產物、巢狀來源與每個建置設定', () => {
    const root = scratch();
    const inputs = ['src/sub/view.tsx', 'package.json', 'electron.vite.config.ts', 'tsconfig.json'];
    for (const f of inputs) timestamp(root, f, 1000);
    timestamp(root, 'out/main/index.js', 3000);
    timestamp(root, 'out/preload/index.js', 2000);
    expect(needsBuild(root)).toBe(true);
    timestamp(root, 'out/renderer/index.html', 3000);
    for (const f of inputs) {
        expect(needsBuild(root)).toBe(false);
        timestamp(root, f, 2500);
        expect(needsBuild(root)).toBe(true);
        timestamp(root, f, 2000);
    }
    expect(needsBuild(root)).toBe(false);
});
test('缺少 Electron 或沒有可比對的安裝紀錄時需要安裝', () => {
    const root = scratch();
    expect(needsInstall(root)).toBe(true);
    timestamp(root, 'node_modules/electron/dist/electron.exe', 3000);
    expect(needsInstall(root)).toBe(true);
});
const pkg = { version: '1.0.0', integrity: 'sha512-aaa', resolved: 'fixture:old' };
test.each([
    ['只有下載網址不同', { ...pkg, resolved: 'fixture:new' }, false],
    ['版本不同', { ...pkg, version: '2.0.0' }, true],
    ['完整性不同', { ...pkg, integrity: 'sha512-bbb' }, true],
    ['缺少必要套件', null, true],
    ['缺少選用平台套件', null, false],
] as const)('鎖檔比對：%s', (label, installed, mismatch) => {
    const root = scratch();
    timestamp(root, 'node_modules/electron/dist/electron.exe', 3000);
    fs.writeFileSync(
        path.join(root, 'package-lock.json'),
        JSON.stringify({
            packages: {
                '': { version: '0.1' },
                'node_modules/lib': { ...pkg, optional: label === '缺少選用平台套件' },
            },
        }),
    );
    const file = path.join(root, 'node_modules/.package-lock.json');
    fs.writeFileSync(file, JSON.stringify({ packages: installed ? { 'node_modules/lib': installed } : {} }));
    fs.utimesSync(file, 1000, 1000);
    expect(needsInstall(root)).toBe(mismatch);
});
test('中間壞行略過、原始位元組保留、警告只附加一次', () => {
    const root = scratch(),
        db = new Store(root),
        id = uuid();
    db.state.threads.push({
        id,
        project: uuid(),
        island: db.settings.islands[0].id,
        title: '測試',
        options: { permission: 'ask', model: '', effort: '' },
    });
    db.save();
    const f = db.file('threads', id);
    db.add(id, 'a', 'message.done', { text: '之前' });
    fs.appendFileSync(f, 'broken\r\n{\nnull\n');
    db.add(id, 'a', 'message.done', { text: '之後' });
    const original = fs.readFileSync(f);
    for (let i = 0; i < 2; i++) {
        const logs = new Store(root).logs[id];
        expect(logs.map(e => e.data.text || e.data.message)).toEqual([
            '之前',
            '之後',
            '有 3 行紀錄無法讀取，已略過',
        ]);
    }
    expect(fs.readFileSync(f).subarray(0, original.length)).toEqual(original);
});
test('state.json 損毀向上回報錯誤且不覆寫', () => {
    const root = scratch(),
        file = path.join(root, 'state.json');
    fs.writeFileSync(file, '{broken');
    expect(() => new Store(root)).toThrow(SyntaxError);
    expect(fs.readFileSync(file, 'utf8')).toBe('{broken');
});
