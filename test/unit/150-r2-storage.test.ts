import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { atomic, Store, uuid } from '../../src/main/store';
import { tempDir } from '../fixtures/temp-dir';

const dir = () => tempDir(path.resolve('.cache/test/150-r2-save-'));
const read = (file: string) => fs.readFileSync(file, 'utf8');
const fault = (code: string) => Object.assign(Error('injected ' + code), { code });
const temps = (file: string) =>
    fs
        .readdirSync(path.dirname(file))
        .filter(name => name.startsWith(path.basename(file) + '.') && name.endsWith('.tmp'))
        .map(name => path.join(path.dirname(file), name));

afterEach(() => {
    vi.restoreAllMocks();
});

function fixture() {
    const db = new Store(dir());
    const id = uuid();
    db.state.threads.push({
        id,
        project: uuid(),
        island: db.settings.islands[0].id,
        title: 'committed',
        options: { model: '', permission: 'ask', effort: 'low' },
    });
    db.save();
    return { db, id, file: path.join(db.root, 'state.json'), log: db.file('threads', id) };
}

function lock(file: string, code = 'EIO') {
    const rename = fs.renameSync;
    return vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === file) throw fault(code);
        rename(from, to);
    });
}

test('repeated denials keep the original and the latest complete candidate, never a fragment or a foreign sibling', async () => {
    const { db, file } = fixture();
    const prior = read(file);
    const foreign = file + '.' + uuid() + '.tmp';
    fs.writeFileSync(foreign, 'pre-existing', { flag: 'wx' });
    const ours = () => temps(file).filter(f => f !== foreign);
    const gate = lock(file, 'EPERM');
    const thread = db.state.threads[0];
    for (let n = 1; n <= 5; n++) {
        thread.title = 'draft ' + n;
        expect(() => db.save()).toThrow('injected EPERM');
        expect(thread.title).toBe('committed');
        expect(read(file)).toBe(prior);
        expect((await Store.open(db.root)).state.threads[0].title).toBe('committed');
    }
    gate.mockRestore();
    expect(ours()).toHaveLength(1);
    const copy = ours()[0];
    const saved = read(copy);
    expect(JSON.parse(saved).threads[0].title).toBe('draft 5');
    // Prove the candidate opens independently; normal startup must not promote it.
    const recovery = dir();
    fs.copyFileSync(copy, path.join(recovery, 'state.json'), fs.constants.COPYFILE_EXCL);
    expect(new Store(recovery).state.threads[0].title).toBe('draft 5');
    const write = fs.writeFileSync;
    for (let i = 0; i < 4; i++) {
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(fd => {
            write(fd, '{"threads":[');
            throw fault('ENOSPC');
        });
        expect(() => db.save()).toThrow('injected ENOSPC');
        vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
            throw fault('EIO');
        });
        expect(() => db.save()).toThrow('injected EIO');
        expect(ours()).toEqual([copy]);
        expect(read(copy)).toBe(saved);
        expect(read(file)).toBe(prior);
    }
    thread.title = 'unlocked';
    db.save();
    expect(new Store(db.root).state.threads[0].title).toBe('unlocked');
    expect(read(copy)).toBe(saved);
    expect(read(foreign)).toBe('pre-existing');
});

test('a second lock on cleanup cannot grow the spill or consume another target', () => {
    const root = dir();
    const file = path.join(root, 'index.json');
    const other = path.join(root, 'other.json');
    atomic(file, { n: 0 });
    const gate = lock(file);
    const unlink = fs.unlinkSync;
    const held = vi.spyOn(fs, 'unlinkSync').mockImplementation(name => {
        if (String(name).startsWith(file + '.')) throw fault('EBUSY');
        unlink(name);
    });
    for (let n = 1; n <= 12; n++) expect(() => atomic(file, { n })).toThrow(/injected/);
    expect(temps(file).length).toBeLessThanOrEqual(2);
    expect(temps(file).length).toBeGreaterThan(0);
    expect(JSON.parse(read(file))).toEqual({ n: 0 });
    atomic(other, { n: 5 });
    expect(JSON.parse(read(other))).toEqual({ n: 5 });
    held.mockRestore();
    gate.mockRestore();
    atomic(file, { n: 13 });
    expect(JSON.parse(read(file))).toEqual({ n: 13 });
    expect(temps(file).length).toBeLessThanOrEqual(1);
});

test('a damaged sibling at rename cannot displace the last readable recovery copy', () => {
    const file = path.join(dir(), 'index.json');
    atomic(file, { n: 0 });
    const first = lock(file);
    expect(() => atomic(file, { n: 1 })).toThrow('injected EIO');
    first.mockRestore();
    const [good] = temps(file);
    vi.spyOn(fs, 'renameSync').mockImplementation(from => {
        fs.truncateSync(from, 2);
        throw fault('EIO');
    });
    expect(() => atomic(file, { n: 2 })).toThrow('injected EIO');
    expect(temps(file)).toEqual([good]);
    expect(JSON.parse(read(good))).toEqual({ n: 1 });
    expect(JSON.parse(read(file))).toEqual({ n: 0 });
});

test('a replaced recovery path no longer belongs to this writer', () => {
    const file = path.join(dir(), 'index.json');
    atomic(file, {});
    lock(file);
    expect(() => atomic(file, { n: 1 })).toThrow('injected EIO');
    const [copy] = temps(file);
    fs.renameSync(copy, copy + '.moved');
    fs.writeFileSync(copy, 'foreign', { flag: 'wx' });
    for (let n = 2; n <= 5; n++) expect(() => atomic(file, { n })).toThrow('injected EIO');
    expect(read(copy)).toBe('foreign');
    expect(temps(file)).toHaveLength(2);
});

type Cut = 'none' | 'partial' | 'missing LF' | 'full';
function cutAppend(cut: Cut) {
    const append = fs.appendFileSync;
    vi.spyOn(fs, 'appendFileSync').mockImplementationOnce((target, data) => {
        const body = Buffer.from(String(data));
        const end = cut === 'partial' ? body.indexOf('碼') + 1 : body.length - Number(cut === 'missing LF');
        if (cut !== 'none') append(target, body.subarray(0, end));
        throw fault('ENOSPC');
    });
}

for (const kind of ['message.delta', 'message.done'] as const) {
    test.each(['none', 'partial', 'missing LF', 'full'] as const)(
        kind + ' after %s: preserve every complete event, even identical same-tick payloads',
        async cut => {
            const { db, id, log } = fixture();
            vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
            const add = () => db.add(id, 'u', kind, { text: '碼嶼🌊' });
            add();
            const before = fs.readFileSync(log);
            cutAppend(cut);
            expect(add).toThrow('injected ENOSPC');
            const complete = cut === 'missing LF' || cut === 'full';
            if (cut === 'none') expect(fs.readFileSync(log)).toEqual(before);
            const next = add();
            db.flushLogs();
            expect(next.seq).toBe(complete ? 3 : 2);
            expect(fs.readFileSync(log).subarray(0, before.length)).toEqual(before);
            expect(read(log)).not.toContain('\n\n');
            const expected = complete ? [1, 2, 3] : [1, 2];
            expect(db.logs[id].map(e => e.seq)).toEqual(expected);
            let stable: Buffer | undefined;
            for (let n = 0; n < 3; n++) {
                const again = await Store.open(db.root);
                const rows = again.logs[id];
                expect(rows.filter(e => e.kind === kind)).toEqual(db.logs[id]);
                expect(rows.filter(e => e.data.code === 'unreadable-log-lines')).toHaveLength(
                    cut === 'partial' ? 1 : 0,
                );
                expect(rows.map(e => e.seq)).toEqual(rows.map((_, i) => i + 1));
                stable ??= fs.readFileSync(log);
                expect(fs.readFileSync(log)).toEqual(stable);
                again.flushLogs();
            }
        },
    );
}

test('consecutive failures preserve the last intact event and isolate fragments across both append paths', async () => {
    const { db, id, log } = fixture();
    db.add(id, 'u', 'turn.started', {});
    const before = fs.readFileSync(log);
    for (const cut of ['partial', 'none', 'missing LF', 'none', 'partial', 'full'] as const) {
        cutAppend(cut);
        const kind = cut === 'missing LF' ? 'message.delta' : 'message.done';
        expect(() => db.add(id, 'u', kind, { text: '碼嶼 ' + cut })).toThrow('injected ENOSPC');
    }
    expect(db.add(id, 'u', 'turn.ended', { status: 'completed' }).seq).toBe(4);
    const raw = fs.readFileSync(log);
    expect(raw.subarray(0, before.length)).toEqual(before);
    for (let launch = 0; launch < 3; launch++) {
        const next = await Store.open(db.root);
        expect(next.logs[id]).toMatchObject([
            { seq: 1, kind: 'turn.started' },
            { seq: 2, data: { text: '碼嶼 missing LF' } },
            { seq: 3, data: { text: '碼嶼 full' } },
            { seq: 4, kind: 'turn.ended', data: { status: 'completed' } },
            { seq: 5, data: { code: 'unreadable-log-lines' } },
        ]);
        expect(fs.readFileSync(log).subarray(0, raw.length)).toEqual(raw);
    }
});

test('an unreadable tail keeps its place until inspection succeeds; no second append can pass it', () => {
    const { db, id, log } = fixture();
    db.add(id, 'u', 'turn.started', {});
    const open = fs.openSync;
    const blocked = vi.spyOn(fs, 'openSync').mockImplementation((name, flags, mode) => {
        if (name === log && flags === 'r') throw fault('EACCES');
        return open(name, flags, mode);
    });
    cutAppend('missing LF');
    expect(() => db.add(id, 'u', 'message.done', { text: 'saved' })).toThrow('injected ENOSPC');
    expect(() => db.add(id, 'u', 'message.done', { text: 'blocked' })).toThrow('injected EACCES');
    blocked.mockRestore();
    expect(db.add(id, 'u', 'turn.ended', { status: 'completed' }).seq).toBe(3);
    expect(new Store(db.root).logs[id]).toEqual(db.logs[id]);
    expect(db.logs[id][1].data.text).toBe('saved');
});

test('restart directly after a missing final LF preserves a completed turn without repair events', async () => {
    const { db, id, log } = fixture();
    db.add(id, 'u', 'turn.started', {});
    cutAppend('missing LF');
    expect(() => db.add(id, 'u', 'turn.ended', { status: 'completed' })).toThrow('injected ENOSPC');
    const raw = read(log);
    for (let i = 0; i < 3; i++) {
        const next = await Store.open(db.root);
        expect(next.logs[id]).toMatchObject([
            { seq: 1, kind: 'turn.started' },
            { seq: 2, kind: 'turn.ended', data: { status: 'completed' } },
        ]);
        expect(read(log)).toBe(raw + '\n');
    }
});
