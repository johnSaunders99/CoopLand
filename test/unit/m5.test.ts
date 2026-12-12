import { tempDir } from '../fixtures/temp-dir';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { seed, fingerprint } from '../fixtures/shadow';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { Shadow } from '../../src/main/shadow';
import type { Thread } from '../../src/shared/types';
import type { Point } from '../../src/shared/checkpoints';
import type { Run } from '../../src/main/providers/types';
let template: string,
    root: string,
    cwd: string,
    s: Service,
    t: Thread,
    g: Shadow,
    u: string,
    guard: Map<string, ReturnType<typeof fingerprint>>;
const file = (n: string) => path.join(cwd, n),
    write = (n: string, v: string | Buffer) => fs.writeFileSync(file(n), v),
    read = (n: string) => fs.readFileSync(file(n), 'utf8');
const protect = (dir: string) => guard.set(dir, fingerprint(dir));
beforeAll(() => {
    template = tempDir(path.resolve('.cache/test/m5-template-'), 'suite');
    seed(template, true);
});
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/m5-'));
    cwd = path.join(root, 'project');
    fs.cpSync(template, cwd, { recursive: true });
    guard = new Map();
    protect(file('.git'));
    protect(file('nested/.git'));
    const db = new Store(root);
    db.settings.checkpoints.maxFileMB = 2;
    s = new Service(db, () => {});
    const p = s.project(cwd);
    t = s.thread(s.create(p, db.settings.islands[0].id));
    g = new Shadow(root, p, cwd, db.settings.checkpoints);
    u = uuid();
});
afterEach(() => {
    s.close();
    vi.unstubAllEnvs();
    for (const [dir, old] of guard) expect(fingerprint(dir)).toEqual(old);
});
const point = async (phase: 'before' | 'after') => {
    const p = await g.snapshot(t.id, u, phase);
    expect(p.detail).not.toBe('找不到 git，檢查點停用');
    expect(p.skipped, p.detail).toBeUndefined();
    s.record(t.id, u, 'checkpoint', p);
    return p;
};
const api = () => s.checkpoints,
    plan = () => api().plan(t.id, u),
    apply = (safety: string, paths: string[]) => api().restore(t.id, u, safety, paths),
    last = () => s.db.logs[t.id].filter(e => e.kind === 'restore').at(-1)!;
async function round() {
    await point('before');
    write('README.md', 'new\r\n');
    write('new.txt', 'added');
    fs.unlinkSync(file('old.txt'));
    write('other', 'generated');
    s.record(t.id, u, 'tool.done', {
        type: 'fileChange',
        relativePaths: ['readme.MD', 'new.txt', 'old.txt'],
    });
    await point('after');
}
async function wait(f: () => unknown) {
    const start = Date.now();
    while (!f()) {
        if (Date.now() - start > 30000) throw Error('等待逾時');
        await new Promise(r => setTimeout(r, 25));
    }
}
async function turn(edit: (r: Run) => void = () => {}) {
    s.pool.set(s.key(t), {
        send: async r => {
            expect(
                s.db.logs[t.id].some(
                    e => e.turnId === r.localTurn && e.kind === 'checkpoint' && e.data.phase === 'before',
                ),
            ).toBe(true);
            edit(r);
            r.n.end('completed');
        },
        stop: async () => {},
        close() {},
    });
    u = s.send(t.id, '測試', t.options);
    await wait(() =>
        s.db.logs[t.id]?.some(e => e.turnId === u && e.kind === 'checkpoint' && e.data.phase === 'after'),
    );
    expect(s.db.logs[t.id].find(e => e.turnId === u && e.kind === 'turn.ended')?.data.status).toBe(
        'completed',
    );
    return s.db.logs[t.id].filter(e => e.turnId === u && e.kind === 'checkpoint').map(e => e.data as Point);
}
test('完整回合、分類、還原與復原不動專案索引', async () => {
    await round();
    const d = await api().diff(t.id, u);
    expect(d.rows.find(r => r.path === 'other')?.byTurn).toBe(false);
    expect(await api().patch(t.id, u, 'README.md')).toContain('+new');
    const p = await plan(),
        paths = p.rows.filter(r => r.selected).map(r => r.path);
    expect(fs.existsSync(path.join(g.dir, 'refs', 'coopland', t.id, u, 'safety-1'))).toBe(true);
    expect(paths.sort()).toEqual(['README.md', 'new.txt', 'old.txt', 'other']);
    await apply(p.safety, paths);
    expect(last().turnId).toBeUndefined();
    expect(last().data.failed).toEqual([]);
    expect(read('README.md')).toBe('one\r\ntwo\r\n');
    expect(read('old.txt')).toBe('old\n');
    const bin = path.join(root, 'fake-trash');
    expect(fs.readFileSync(path.join(bin, fs.readdirSync(bin)[0], 'new.txt'), 'utf8')).toBe('added');
    const of = last().seq,
        undo = await api().plan(t.id, u, of);
    await apply(
        undo.safety,
        undo.rows.filter(r => r.selected).map(r => r.path),
    );
    expect(last().data).toMatchObject({ of, source: 'undo', failed: [] });
    expect(read('README.md')).toBe('new\r\n');
    expect(read('new.txt')).toBe('added');
    expect(fs.existsSync(file('old.txt'))).toBe(false);
    await expect(api().plan(t.id, u, of)).rejects.toThrow('已復原');
}, 60000);
test('非 git 資料夾可比對並還原，不建立 .git', async () => {
    cwd = path.join(root, 'plain');
    fs.mkdirSync(cwd);
    write('README.md', 'A');
    const p = s.project(cwd);
    t = s.thread(s.create(p, t.island));
    g = new Shadow(root, p, cwd, s.db.settings.checkpoints);
    await point('before');
    write('README.md', 'B');
    await point('after');
    const v = await plan();
    await apply(v.safety, ['README.md']);
    expect(read('README.md')).toBe('A');
    expect(fs.existsSync(file('.git'))).toBe(false);
}, 60000);
test('CRLF 與屬性規則下的還原逐位元組相同', async () => {
    write('.gitattributes', '*.md text eol=lf\n');
    const old = fs.readFileSync(file('README.md'));
    await round();
    await apply((await plan()).safety, ['README.md']);
    expect(fs.readFileSync(file('README.md'))).toEqual(old);
}, 60000);
test('中文空白改名：重建舊名，新名送進模擬回收筒', async () => {
    await point('before');
    fs.renameSync(file('中文 名稱.txt'), file('新的 名稱.txt'));
    await point('after');
    const p = await plan();
    expect(p.rows.find(r => r.oldPath === '中文 名稱.txt')).toMatchObject({
        status: 'renamed',
        path: '新的 名稱.txt',
    });
    await apply(p.safety, ['新的 名稱.txt']);
    expect(read('中文 名稱.txt')).toContain('改名');
    expect(last().data.done).toContainEqual({ path: '新的 名稱.txt', action: 'trash' });
}, 60000);
test('大檔不入樹，小檔長大不是刪除也不能還原', async () => {
    const a = await point('before');
    write('dirty', Buffer.alloc(3 * 1048576));
    write('untracked', 'another');
    const b = await point('after');
    for (const p of [a, b]) expect((await g.tree(p.commit!)).has('big')).toBe(false);
    expect((await g.tree(b.commit!)).has('dirty')).toBe(false);
    write('untracked', 'another');
    const rows = (await api().diff(t.id, u)).rows;
    expect(rows.find(r => r.path === 'dirty')).toMatchObject({ status: 'tooBig', restorable: false });
    expect((await plan()).rows.find(r => r.path === 'dirty')).toMatchObject({
        restorable: false,
        selected: false,
    });
}, 60000);
test('未變動內嵌 repo 不列出；新增的 gitlink 不可還原', async () => {
    await point('before');
    fs.cpSync(file('nested'), file('nested-new'), { recursive: true });
    write('untracked', 'changed');
    await point('after');
    const p = await plan();
    expect(p.rows.find(r => r.path === 'nested')).toBeUndefined();
    expect(p.rows.find(r => r.path === 'nested-new')).toMatchObject({
        status: 'nested',
        restorable: false,
        selected: false,
    });
    await expect(apply(p.safety, ['nested'])).rejects.toThrow('路徑');
}, 60000);
test.each([
    ['too-many', '檔數'],
    ['too-large', '總量'],
])(
    '超過 %s 上限仍完成回合並顯示實際數字',
    async code => {
        if (code === 'too-many') {
            s.db.settings.checkpoints.maxFiles = 100;
            for (let i = 0; i < 101; i++) write('small-' + i, 'x');
        } else {
            s.db.settings.checkpoints.maxTotalMB = 10;
            for (let i = 0; i < 6; i++) write('medium-' + i, Buffer.alloc(2 * 1048576));
        }
        const points = await turn();
        expect(points.map(x => x.skipped)).toEqual([code, code]);
        expect((await api().diff(t.id, u)).reason).toContain('超過上限');
    },
    60000,
);
test('後續改動預設不勾，確認後仍可復原衝突內容', async () => {
    await round();
    write('README.md', '後來的內容');
    const p = await plan();
    expect(p.rows.find(r => r.path === 'README.md')).toMatchObject({ conflict: true, selected: false });
    await apply(p.safety, ['README.md']);
    const q = await api().plan(t.id, u, last().seq);
    await apply(q.safety, ['README.md']);
    expect(read('README.md')).toBe('後來的內容');
}, 60000);
test('污染 GIT 環境不碰誘餌庫也不轉換 CRLF', async () => {
    const decoy = path.join(root, 'decoy');
    seed(decoy, false);
    protect(path.join(decoy, '.git'));
    for (const [k, v] of Object.entries({
        GIT_DIR: path.join(decoy, '.git'),
        GIT_WORK_TREE: decoy,
        GIT_INDEX_FILE: path.join(decoy, '.git/index'),
        GIT_CONFIG_PARAMETERS: "'core.autocrlf'='true'",
    }))
        vi.stubEnv(k, v);
    const a = await point('before');
    const bytes = await g.blob((await g.tree(a.commit!)).get('README.md')!.sha);
    expect(bytes.toString()).toBe(read('README.md'));
    await point('after');
}, 60000);
test('舊鎖可恢復，新鎖等待逾時且不刪別人的鎖', async () => {
    await point('before');
    const lock = path.join(g.dir, 'index.lock');
    fs.writeFileSync(lock, '');
    const old = new Date(Date.now() - 121000);
    fs.utimesSync(lock, old, old);
    await point('after');
    expect(fs.existsSync(lock)).toBe(false);
    fs.writeFileSync(lock, 'fresh');
    const fast = new Shadow(root, t.project, cwd, s.db.settings.checkpoints, 150);
    const p = await fast.snapshot(t.id, u, 'before');
    expect(p.skipped).toBe('timeout');
    expect(p.ms).toBeGreaterThanOrEqual(145);
    expect(fs.readFileSync(lock, 'utf8')).toBe('fresh');
}, 60000);
test('沒有 git 時回合照常完成且顯示停用原因', async () => {
    s.db.settings.checkpoints.git = path.join(root, 'missing.exe');
    expect((await turn())[0].skipped).toBe('no-git');
    expect((await api().storage()).version).toContain('找不到 git');
    expect((await api().diff(t.id, u)).reason).toContain('找不到 git');
}, 60000);
test('還原拒絕未授權路徑、跳脫、.git 及預覽後變動', async () => {
    await round();
    const p = await plan();
    for (const n of ['untracked', '../outside', '.git/HEAD'])
        await expect(apply(p.safety, [n])).rejects.toThrow('路徑');
    write('README.md', 'preview changed');
    await expect(apply(p.safety, ['README.md'])).rejects.toThrow('預覽後');
    expect(read('README.md')).toBe('preview changed');
}, 60000);
test('停止等待中的 before 不派送；清除後舊點失效，新回合可重建', async () => {
    await round();
    const old = u,
        p = await plan();
    await api().clear(t.project);
    expect((await api().diff(t.id, u)).reason).toBe('檢查點已清除');
    await expect(apply(p.safety, ['README.md'])).rejects.toThrow('已清除');
    await turn(() => write('README.md', 'fresh'));
    expect((await api().diff(t.id, old)).reason).toBe('檢查點已清除');
    expect((await api().diff(t.id, u)).rows.some(r => r.path === 'README.md')).toBe(true);
    let sent = false;
    s.pool.set(s.key(t), {
        send: async () => {
            sent = true;
        },
        stop: async () => {},
        close() {},
    });
    const interrupted = s.send(t.id, '停止測試', t.options);
    await s.stop(t.id);
    await wait(() =>
        s.db.logs[t.id].some(
            e => e.turnId === interrupted && e.kind === 'checkpoint' && e.data.phase === 'after',
        ),
    );
    expect(sent).toBe(false);
    expect(s.db.logs[t.id].find(e => e.turnId === interrupted && e.kind === 'turn.ended')?.data.status).toBe(
        'interrupted',
    );
}, 60000);
test.each(['codex', 'claude', 'acp'])(
    '真實轉接器搭配 %s 假供應者，只歸屬三個工具路徑',
    async provider => {
        vi.stubEnv('COOPLAND_DATA', root);
        vi.stubEnv('COOPLAND_FAKE', '1');
        if (provider === 'acp') {
            const cfg = structuredClone(s.db.settings);
            cfg.islands.push({
                ...cfg.islands[0],
                id: uuid(),
                provider: 'acp',
                args: ['acp'],
                name: 'Antigravity 島',
            });
            s.settings(cfg);
        }
        const island = s.db.settings.islands.find(i => i.provider === provider)!;
        t = s.thread(s.create(t.project, island.id));
        u = s.send(t.id, provider === 'codex' ? '[[fake:edit-slow]]' : '[[fake:edit]]', t.options);
        await expect(plan()).rejects.toThrow('回合在進行');
        await wait(() =>
            s.db.logs[t.id]?.some(e => e.turnId === u && e.kind === 'checkpoint' && e.data.phase === 'after'),
        );
        expect(read('README.md')).toBe('one\r\ntwo\r\nfake edit\r\n');
        const d = await api().diff(t.id, u);
        expect(
            d.rows
                .filter(r => r.restorable)
                .map(r => [r.path, r.byTurn])
                .sort(),
        ).toEqual(
            [
                ['README.md', true],
                ['dist/out.js', false],
                ['old.txt', true],
                ['src/fake-new.ts', true],
            ].sort(),
        );
        expect(d.rows.find(r => r.path === 'README.md')).toMatchObject({ added: 1, removed: 0 });
    },
    60000,
);
test('安全預覽不能經由被換成連結的上層資料夾寫出專案', async () => {
    fs.mkdirSync(file('safe'));
    write('safe/file', 'original');
    await point('before');
    write('safe/file', 'updated');
    await point('after');
    const p = await plan();
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'file'), 'updated');
    fs.renameSync(file('safe'), file('saved'));
    fs.symlinkSync(outside, file('safe'), 'junction');
    await expect(apply(p.safety, ['safe/file'])).rejects.toThrow('連結');
    expect(fs.readFileSync(path.join(outside, 'file'), 'utf8')).toBe('updated');
}, 60000);
test('大差異只給摘要，二進位檔不解碼，額外排除可移出已追蹤檔', async () => {
    write('bytes.bin', Buffer.from([0, 42]));
    await point('before');
    write('bytes.bin', Buffer.from([0, 100]));
    write('patch.txt', 'a\n'.repeat(200000));
    g.cfg.exclude = 'untracked';
    await point('after');
    const diff = await api().diff(t.id, u);
    expect(diff.rows.find(r => r.path === 'bytes.bin')).toMatchObject({ binary: true });
    expect(await api().patch(t.id, u, 'patch.txt')).toBe('差異太大，不顯示內容（+200000 −0）');
    const checkpoint = s.db.logs[t.id].at(-1)!.data.commit,
        tree = await g.tree(checkpoint);
    expect(tree.has('untracked')).toBe(false);
    expect(tree.has('ignored.txt')).toBe(false);
}, 60000);
test('五個小檔快照計時（不設速度門檻）', async () => {
    const dir = tempDir(path.resolve('.cache/test/perf-')),
        cwd = path.join(dir, 'project');
    fs.mkdirSync(cwd);
    for (let j = 0; j < 5; j++) fs.writeFileSync(path.join(cwd, 'f' + j), 'fixture');
    const shadow = new Shadow(dir, uuid(), cwd, g.cfg);
    const times = [];
    for (let j = 0; j < 5; j++) {
        fs.appendFileSync(path.join(cwd, 'f0'), 'x');
        const p = await shadow.snapshot(t.id, uuid(), 'before');
        expect(p.commit).toBeTruthy();
        times.push(p.ms);
    }
    console.log('snapshot ms (first is cold):', times.join(', '));
}, 60000);
test('edit-shell 未重疊：指令改檔沒有工具歸屬，預設全勾', async () => {
    vi.stubEnv('COOPLAND_DATA', root);
    u = s.send(t.id, '[[fake:edit-shell]]', t.options);
    await wait(() =>
        s.db.logs[t.id]?.some(e => e.turnId === u && e.kind === 'checkpoint' && e.data.phase === 'after'),
    );
    const d = await api().diff(t.id, u);
    expect(d.overlap).toEqual([]);
    expect(d.rows).toHaveLength(4);
    expect(d.rows.every(x => !x.byTurn)).toBe(true);
    expect((await plan()).rows.filter(x => x.selected)).toHaveLength(4);
}, 60000);
test('edit-slow 與 edit 重疊：保留工具分組與保守勾選', async () => {
    vi.stubEnv('COOPLAND_DATA', root);
    const other = s.thread(s.create(t.project, t.island));
    u = s.send(t.id, '[[fake:edit-slow]]', t.options);
    await wait(() =>
        s.db.logs[t.id]?.some(e => e.turnId === u && e.kind === 'checkpoint' && e.data.phase === 'before'),
    );
    const v = s.send(other.id, '[[fake:edit]]', other.options);
    await wait(() =>
        [
            [t.id, u],
            [other.id, v],
        ].every(([id, turn]) =>
            s.db.logs[id]?.some(
                e => e.turnId === turn && e.kind === 'checkpoint' && e.data.phase === 'after',
            ),
        ),
    );
    const d = await api().diff(t.id, u);
    expect(d.overlap).toContain(s.island(t.island).name);
    expect(d.rows.find(x => x.path === 'dist/out.js')?.byTurn).toBe(false);
    const p = await plan();
    expect(p.rows.filter(x => x.selected).length).toBeGreaterThan(0);
    expect(p.rows.every(x => x.selected === (x.restorable && x.byTurn && !x.conflict))).toBe(true);
}, 60000);
test('大檔清單：忽略未變、辨識時間變動，舊字串清單保守顯示', async () => {
    const a = await point('before'),
        b = await point('after');
    expect((await g.rows(a.commit!, b.commit!, new Set())).some(r => r.path === 'big')).toBe(false);
    const now = Date.now() / 1000 + 5;
    fs.utimesSync(file('big'), now, now);
    const c = await g.snapshot(t.id, uuid(), 'after');
    expect((await g.rows(b.commit!, c.commit!, new Set())).find(r => r.path === 'big')).toMatchObject({
        restorable: false,
        detail: '超過大小上限，未比對內容（3 MB → 3 MB）',
    });
    fs.writeFileSync(path.join(g.dir, 'info', 'large-' + a.commit), JSON.stringify(['big']));
    expect(
        (await g.rows(a.commit!, b.commit!, new Set())).some(r => r.path === 'big' && r.status === 'tooBig'),
    ).toBe(true);
}, 60000);
