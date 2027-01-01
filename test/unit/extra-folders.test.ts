import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { Store, uuid } from '../../src/main/store';
import { Service } from '../../src/main/service';
import { classify } from '../../src/shared/approval-class';
import { extraNotice } from '../../src/shared/extra';
import { tr } from '../../src/shared/i18n';
import type { Provider, Thread } from '../../src/shared/types';

// Extra folders: chosen in Settings › Projects, given to each CLI the way it understands, never written by an agent.
let root: string, s: Service, folder: string, project: string, extra: string, other: string;
beforeEach(() => {
    root = tempDir(path.resolve('.cache/test/extra-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_SCENARIO', 'plain');
    s = new Service(new Store(root), () => {});
    const cfg = structuredClone(s.db.settings);
    cfg.checkpoints.enabled = false;
    cfg.islands.push({ ...cfg.islands[0], id: uuid(), provider: 'acp', args: ['acp'], name: 'ACP' });
    s.settings(cfg);
    for (const d of ['work', 'notes', 'other']) fs.mkdirSync(path.join(root, d));
    folder = fs.realpathSync.native(path.join(root, 'work'));
    extra = fs.realpathSync.native(path.join(root, 'notes'));
    other = fs.realpathSync.native(path.join(root, 'other'));
    project = s.project(folder);
});
afterEach(() => {
    s.close();
    vi.unstubAllEnvs();
});
const island = (provider: Provider) => s.db.settings.islands.find(i => i.provider === provider)!.id;
const raw = (t: Thread) =>
    fs
        .readFileSync(s.db.file('raw', t.id), 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l))
        .filter(r => r.dir === 'out')
        .map(r => r.msg);
async function turn(t: Thread) {
    await s.interactive(t.id, 'fixture', t.options);
    await vi.waitFor(() => expect(s.active.has(t.id)).toBe(false), { timeout: 8000, interval: 25 });
}

test('only real folders are kept, as their real paths, without duplicates or the project folder itself', () => {
    const p = () => s.db.state.projects[0];
    // The same folder twice, the second time in other letter case where the system ignores case.
    s.setExtraFolders(project, [extra, process.platform === 'win32' ? extra.toUpperCase() : extra, other]);
    expect(p().extra).toEqual([extra, other]);
    expect(() => s.setExtraFolders(project, ['notes'])).toThrow(tr('extra.invalid'));
    expect(() => s.setExtraFolders(project, [path.join(root, 'missing')])).toThrow(tr('extra.invalid'));
    fs.writeFileSync(path.join(root, 'file.txt'), 'x');
    expect(() => s.setExtraFolders(project, [path.join(root, 'file.txt')])).toThrow(tr('extra.invalid'));
    expect(() => s.setExtraFolders(project, [folder])).toThrow(tr('extra.same'));
    expect(() => s.setExtraFolders(project, Array(11).fill(extra))).toThrow(tr('extra.invalid'));
    // A failed change keeps the previous list.
    expect(p().extra).toEqual([extra, other]);
    s.setExtraFolders(project, []);
    expect(p().extra).toBeUndefined();
    // A damaged stored list is dropped on the next start, not used.
    s.setExtraFolders(project, [extra]);
    (p() as { extra: unknown }).extra = ['relative/path'];
    s.db.save();
    s.close();
    s = new Service(new Store(root), () => {});
    expect(s.db.state.projects[0].extra).toBeUndefined();
});

test('the extra folders count as inside the project for CoopLand’s own command rules', () => {
    const write = (to: string) => `Copy-Item a.txt "${path.join(to, 'b.txt')}"`;
    expect(classify(write(extra), folder, folder)).toBe('outside');
    expect(classify(write(extra), folder, [folder, extra])).toBe('other');
    expect(classify(write(other), folder, [folder, extra])).toBe('outside');
    expect(classify('dir', extra, [folder, extra])).toBe('other');
    expect(classify('dir', other, [folder, extra])).toBe('outside');
});

test('a conversation is told the list once, and again only when it changes', () => {
    const first = extraNotice([extra], undefined)!;
    expect(first.text).toContain(extra);
    expect(extraNotice([extra], first.signature)).toBeUndefined();
    expect(extraNotice([], undefined)).toBeUndefined();
    const emptied = extraNotice([], first.signature)!;
    expect(emptied.signature).toBe('');
    expect(emptied.text).toMatch(/no longer/);
});

test('Codex gets them as writable roots and is told once; a changed list is told again', async () => {
    s.setExtraFolders(project, [extra]);
    const t = s.thread(s.create(project, island('codex')));
    await turn(t);
    await turn(t);
    let starts = raw(t).filter(m => m.method === 'turn/start');
    expect(starts[0].params.sandboxPolicy.writableRoots).toEqual([folder, extra]);
    expect(starts[0].params.input).toHaveLength(2);
    expect(starts[0].params.input[0].text).toContain(extra);
    expect(starts[1].params.input).toHaveLength(1);
    s.setExtraFolders(project, [extra, other]);
    await turn(t);
    starts = raw(t).filter(m => m.method === 'turn/start');
    expect(starts[2].params.sandboxPolicy.writableRoots).toEqual([folder, extra, other]);
    expect(starts[2].params.input[0].text).toContain(other);
    // The note is not shown as the user's message.
    expect(
        (s.db.logs[t.id] ?? [])
            .filter(e => e.kind === 'message.done' && e.data.role === 'user')
            .map(e => e.data.text),
    ).toEqual(['fixture', 'fixture', 'fixture']);
});

test('an ACP island is told in its first prompt; nothing else changes for it', async () => {
    s.setExtraFolders(project, [extra]);
    const t = s.thread(s.create(project, island('acp')));
    await turn(t);
    await turn(t);
    const prompts = raw(t).filter(m => m.method === 'session/prompt');
    expect(prompts[0].params.prompt).toHaveLength(2);
    expect(prompts[0].params.prompt[0].text).toContain(extra);
    expect(prompts[1].params.prompt).toEqual([{ type: 'text', text: 'fixture' }]);
});

test('Claude Code gets --add-dir, and a changed list restarts it on the same session', async () => {
    const trace = path.join(root, 'fixture-claude-starts.jsonl');
    fs.writeFileSync(trace, '');
    s.setExtraFolders(project, [extra]);
    const t = s.thread(s.create(project, island('claude')));
    await turn(t);
    await turn(t);
    s.setExtraFolders(project, [extra, other]);
    await turn(t);
    const starts = fs
        .readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l).args);
    expect(starts).toEqual([
        ['--add-dir', extra],
        ['--resume', t.remote, '--add-dir', extra, '--add-dir', other],
    ]);
});
