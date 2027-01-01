import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults, uuid } from '../../src/main/store';
import { TeaRoom } from '../../src/main/tea';
import { canStartTea, teaChoices, type TeaRound } from '../../src/shared/tea';
import { t } from '../../src/shared/i18n';
import { agents } from '../../src/shared/agents';
import type { Island, Snapshot, Thread } from '../../src/shared/types';

const pro = '["deepseek-account","deepseek-v4-pro"]',
    flash = '["deepseek-account","deepseek-flash"]';
const rooms: TeaRoom[] = [];
afterEach(() => {
    for (const room of rooms.splice(0)) room.close();
    vi.unstubAllEnvs();
});
function setup() {
    const root = tempDir(path.resolve('.cache/test/tea-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const settings = defaults('en');
    const [codex, claude] = settings.islands;
    const acp = (preset: string, model: string): Island => ({
        ...codex,
        provider: 'acp',
        id: uuid(),
        name: preset,
        args: ['acp'],
        preset,
        model,
    });
    const agy = acp('antigravity', 'gemini-4-carbon'),
        other = acp('opencode', 'gemini-4-neon');
    const dsh = { ...acp('dsh', pro), workerModel: flash, args: ['--profile', 'acp'] };
    settings.islands.push(agy, other, dsh);
    const project = {
        id: uuid(),
        name: 'private-title',
        path: path.join(root, 'private-project'),
        extra: [path.join(root, 'private-extra')],
    };
    const thread: Thread = {
        id: uuid(),
        project: project.id,
        title: 'private-thread',
        island: codex.id,
        options: { model: '', effort: '', permission: 'ask' },
    };
    const rows = (...models: string[]) =>
        models.map((model, n) => ({ model, default: n === 0, efforts: ['low'] }));
    const s: Pick<Snapshot, 'settings' | 'state' | 'models' | 'quota' | 'quotaHolds'> = {
        settings,
        quota: {},
        quotaHolds: [],
        state: { projects: [project], threads: [thread], tasks: [] },
        models: {
            [dsh.id]: rows(pro, flash),
            [codex.id]: rows('gpt-6.2-sol'),
            [claude.id]: rows('sonnet'),
            [agy.id]: rows(agy.model),
            [other.id]: rows(other.model),
        },
    };
    const updates: TeaRound[] = [];
    const room = new TeaRoom(root, { snapshot: () => s, push: v => updates.push(v) });
    rooms.push(room);
    const keys = (...islands: Island[]) =>
        teaChoices(s)
            .filter(c => islands.some(i => i.id === c.island))
            .map(c => c.key);
    const input = {
        topic: 'Choose a garden',
        background: 'Two options only',
        seats: keys(claude, agy),
        source: thread.id,
    };
    const calls = (): any[] => {
        const p = path.join(root, 'fixture-chat-calls.jsonl');
        return fs.existsSync(p)
            ? fs
                  .readFileSync(p, 'utf8')
                  .trim()
                  .split('\n')
                  .map(l => JSON.parse(l))
            : [];
    };
    return { s, root, codex, claude, agy, other, dsh, keys, thread, project, updates, room, input, calls };
}
async function until(check: () => boolean) {
    await vi.waitFor(() => expect(check()).toBe(true), { timeout: 12000, interval: 25 });
}
async function complete(room: TeaRoom) {
    await until(() => !!room.read()?.seats.every(s => s.status !== 'speaking'));
    return room.read()!;
}
test('a single-use preview binds the recipients, language, source and explicitly shared text', () => {
    const { room, input, s, agy, calls } = setup();
    expect(room.read()).toBeNull();
    for (const bad of [
        { ...input, cwd: 'hidden' },
        { ...input, topic: ' ' },
        { ...input, background: 'a'.repeat(12001) },
        { ...input, seats: ['unknown', input.seats[0]] },
        { ...input, seats: input.seats.slice(0, 1) },
        { ...input, seats: input.seats.map(() => input.seats[0]) },
        { ...input, seats: Array.from({ length: 7 }, (_, i) => String(i)) },
        { ...input, previous: 'guess' },
        { ...input, source: 'absent' },
    ])
        expect(() => room.preview(bad)).toThrow();
    const { id } = room.preview(input);
    expect(() => room.start({ id, consent: 'true' })).toThrow();
    expect(() => room.start({ id, consent: true, topic: 'substitute' })).toThrow();
    const next = room.preview({ ...input, background: 'different' });
    expect(() => room.start({ id, consent: true })).toThrow();
    s.settings.language = 'de';
    expect(() => room.start({ id: next.id, consent: true })).toThrow();
    const routed = room.preview(input);
    agy.proxyMode = 'off';
    expect(() => room.start({ id: routed.id, consent: true })).toThrow();
    agy.proxyMode = { fixed: 'localhost:7890' };
    const fixed = room.preview(input);
    expect(JSON.stringify(fixed)).not.toContain('localhost:7890');
    agy.proxyMode = { fixed: 'localhost:7891' };
    expect(() => room.start({ id: fixed.id, consent: true })).toThrow();
    const last = room.preview(input);
    agy.args.push('--resume');
    expect(() => room.start({ id: last.id, consent: true })).toThrow();
    expect(calls()).toHaveLength(0);
});

test('workers, read-only sources, plan and stale permissions cannot move a review into discussion', () => {
    const { thread, room, input, calls } = setup();
    for (const delta of [
        { workerAccess: 'read' as const },
        { task: 'assignment' },
        { relayTo: 'next' },
        { archivedAt: 10 },
        { council: { id: 'round', origin: 'origin' } },
        { delegatedFrom: { thread: 't', turn: 'turn', depth: 1 } },
        { options: { ...thread.options, mode: 'plan' } },
    ])
        expect(canStartTea({ ...thread, ...delta })).toBe(false);
    const { id } = room.preview(input);
    thread.options.permission = 'read';
    expect(() => room.start({ id, consent: true })).toThrow();
    expect(() => room.preview(input)).toThrow();
    expect(calls()).toHaveLength(0);
});

test('six speakers use new sessions, exact routes and disjoint folders, no work, diary or group context', async () => {
    const { room, root, input, s, updates, calls } = setup();
    fs.writeFileSync(path.join(root, 'group-chat.json'), JSON.stringify({ notes: 'private-group' }));
    fs.writeFileSync(path.join(root, 'town.json'), JSON.stringify({ notes: 'private-diary' }));
    const seats = teaChoices(s).map(c => c.key);
    expect(seats).toHaveLength(6);
    const preview = room.preview({ ...input, seats });
    expect(preview.directive).toBe(t('en', 'tea.directive'));
    expect(calls()).toHaveLength(0);
    preview.topic = 'unconfirmed-edit';
    const { id } = preview;
    expect(room.start({ id, consent: true }).seats.every(x => x.status === 'speaking')).toBe(true);
    expect(() => room.start({ id, consent: true })).toThrow();
    const result = await complete(room);
    expect(result.seats.map(s => s.status)).toEqual(Array(6).fill('done'));
    expect(updates.map(v => v.seats.filter(c => c.status === 'done').length)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(() => room.start({ id, consent: true })).toThrow();
    const sent = calls();
    expect(sent).toHaveLength(6);
    expect(new Set(sent.map(c => c.cwd)).size).toBe(6);
    for (const c of sent) {
        expect(path.dirname(c.cwd)).toBe(fs.realpathSync.native(root));
        expect(c.text).toContain(input.topic + '\n\n' + input.background);
        expect(JSON.stringify(c)).toContain(preview.directive);
        expect(JSON.stringify(c)).not.toMatch(/private-|unconfirmed-edit|coopland_start_worker|--resume/);
        expect(JSON.stringify(c.args)).not.toContain(input.topic);
    }
    const codex = sent.find(c => c.provider === 'codex');
    expect(codex.start).toMatchObject({
        method: 'thread/start',
        params: {
            ephemeral: true,
            approvalPolicy: 'never',
            sandbox: 'read-only',
            model: 'gpt-6.2-sol',
            config: { 'features.shell_tool': false, 'mcp_servers.fake_tools.enabled': false },
        },
    });
    const claude = sent.find(c => c.memoryOff);
    expect(claude.args).toEqual(
        expect.arrayContaining(['--tools', '', '--safe-mode', '--no-session-persistence', 'sonnet']),
    );
    expect(sent.filter(c => c.provider === 'acp').every(c => c.start === 'session/new')).toBe(true);
    expect(
        sent
            .filter(c => c.dsh)
            .map(c => c.model)
            .sort(),
    ).toEqual([pro, flash].sort());
    expect(
        sent
            .find(c => c.dsh)
            .patch.slice(1)
            .every((p: any) => p.disabled),
    ).toBe(true);
    expect(sent.some(c => c.model === 'gemini-4-carbon')).toBe(true);
    const follow = room.preview({
        ...input,
        topic: 'Why?',
        background: 'only one quote',
        previous: id,
        seats: [input.seats[0]],
    });
    room.start({ id: follow.id, consent: true });
    await complete(room);
    expect(calls()).toHaveLength(7);
    expect(calls().at(-1).text).not.toContain(input.topic);
    expect(calls().at(-1).text).toContain('only one quote');
});

// The existing fake providers put their scenario markers in this block. Here it is just text typed
// into the shared excerpt; the discussion implementation never fetches the group transcript.
const marker = (kind: string) => '\n## New since you last spoke\n[User] [[fake:' + kind + ']]\n---\n';
test.each(['tool', 'perm'])(
    'ACP %s cancels and rejects any request without dropping another reply',
    async kind => {
        const { room, input, calls } = setup();
        const { id } = room.preview({ ...input, background: marker(kind) });
        room.start({ id, consent: true });
        const result = await complete(room);
        expect(result.seats.map(c => c.status)).toEqual(['done', 'tool']);
        await until(() => calls().length === 2);
        const acp = calls().find(c => c.provider === 'acp');
        expect(acp.cancelled).toBe(true);
        if (kind === 'perm') expect(acp.permission.outcome.optionId).toBe('no');
        expect(room.read()).toEqual(result);
    },
);

test('Codex approval is denied even if the server sends a late answer', async () => {
    const { room, input, keys, codex, claude } = setup();
    const { id } = room.preview({ ...input, seats: keys(codex, claude), background: marker('tool') });
    room.start({ id, consent: true });
    expect((await complete(room)).seats.map(c => c.status)).toEqual(['tool', 'done']);
});

test.each([
    ['limit', 'quota'],
    ['crash', 'failed'],
])('one %s is terminal without retry', async (kind, status) => {
    const { room, input, claude, s, calls } = setup();
    s.quotaHolds = [claude.id];
    const { id } = room.preview({ ...input, background: marker(kind) });
    room.start({ id, consent: true });
    expect((await complete(room)).seats.map(c => c.status)).toEqual(['quota', status]);
    expect(calls()).toHaveLength(1);
});

test('all standard ACP transports are supported but arguments carrying other context are not', () => {
    const { s, other } = setup();
    const setupBlocked = () => teaChoices(s).some(c => c.island === other.id && c.unavailable === 'setup');
    for (const agent of agents.filter(a => a.kind === 'acp')) {
        other.preset = agent.id;
        other.args = agent.args;
        expect(setupBlocked()).toBe(false);
        other.args = [...agent.args, '--load-something'];
        expect(setupBlocked()).toBe(true);
    }
});

test('custom ACP work overrides and a data folder nested in a project cannot start a CLI', async () => {
    const { room, input, agy, root, project, calls } = setup();
    agy.args.push('--resume=other');
    project.extra = [root];
    const { id } = room.preview(input);
    room.start({ id, consent: true });
    expect((await complete(room)).seats.map(c => c.status)).toEqual(['failed', 'setup']);
    expect(calls()).toHaveLength(0);
});

test('an unavailable ACP route cannot be replaced by its live default', async () => {
    const { room, input, agy, s, calls } = setup();
    agy.model = s.models[agy.id][0].model = 'missing-route';
    const { id } = room.preview({
        ...input,
        seats: teaChoices(s)
            .filter(c => c.island === agy.id || c.island === s.settings.islands[1].id)
            .map(c => c.key),
    });
    room.start({ id, consent: true });
    expect((await complete(room)).seats.map(c => c.status)).toEqual(['done', 'model']);
    expect(calls()).toHaveLength(1);
});

test('cancel during setup preserves completed replies and late events cannot resume or overwrite them', async () => {
    const { room, input, keys, codex, claude, updates, calls, root, s } = setup();
    const { id } = room.preview({ ...input, seats: keys(codex, claude) });
    room.start({ id, consent: true });
    await until(() => updates.some(v => v.seats[1].status === 'done'));
    expect(() => room.stop('other')).toThrow();
    const last = room.stop(id);
    expect(last.seats.map(c => c.status)).toEqual(['stopped', 'done']);
    room.close();
    await new Promise(r => setTimeout(r, 1250));
    expect(room.read()).toEqual(last);
    expect(calls()).toHaveLength(1);
    expect(new TeaRoom(root, { snapshot: () => s, push: vi.fn() }).read()).toBeNull();
});

import { islandPng } from '../../src/main/island-png';
test('tea previews exact routes and refuses paths, stale image consent and unadvertised ACP images', async () => {
    const { room, input, s, agy, claude, calls } = setup();
    const image = { name: 'tile.png', mime: 'image/png', data: islandPng(16).toString('base64') } as const;
    const attachments = { files: [{ name: 'tile.md', text: 'shared note' }], images: [image] };
    expect(() =>
        room.preview({ ...input, attachments: { files: [{ name: 'x', path: 'secret' }], images: [] } }),
    ).toThrow();
    const p = room.preview({ ...input, attachments });
    expect(JSON.stringify(p)).not.toContain(image.data);
    s.models[claude.id][0].images = false;
    expect(() => room.start({ id: p.id, consent: true })).toThrow();
    const preview = room.preview({ ...input, attachments });
    expect(preview.recipients?.find(r => r.model === 'sonnet')?.images).toBe(false);
    expect(calls()).toHaveLength(0);
    room.start({ id: preview.id, consent: true });
    const result = await complete(room);
    expect(result.seats.find(c => c.island === agy.id)?.status).toBe('image');
    expect(result.seats.find(c => c.island === claude.id)?.status).toBe('done');
    expect(calls()).toHaveLength(1);
    expect(calls()[0].text).toContain('shared note');
    expect(calls()[0].text).toContain('Images not supplied');
    expect(JSON.stringify(calls())).not.toMatch(/private-|base64/);
});
