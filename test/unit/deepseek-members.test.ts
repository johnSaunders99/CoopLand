import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults } from '../../src/main/store';
import { GroupChat, readGroups } from '../../src/main/group-chat';
import { availableMembers, groupMembers, mentions, memberKey } from '../../src/shared/group-chat';
import {
    delegatedFigure,
    family,
    helperFigure,
    outfits,
    residentsOf,
    turnFigure,
} from '../../src/shared/island-art';
import { editResidents } from '../../src/shared/residents';
import { newRoom, roomScene } from '../../src/renderer/islands/room-scene';
import type { Island, Snapshot } from '../../src/shared/types';

const pro = '["deepseek-account","deepseek-v4-pro"]',
    flash = '["deepseek-account","deepseek-flash"]',
    official = '["deepseek-official","deepseek-v4-flash"]';
const island = (changes: Partial<Island> = {}): Island => ({
    ...defaults('en').islands[0],
    id: 'reef',
    name: 'Reef',
    provider: 'acp',
    preset: 'dsh',
    args: ['--profile', 'acp'],
    model: pro,
    workerModel: flash,
    character: '',
    ...changes,
});
const catalog = [
    { model: official, default: true, efforts: [], group: 'deepseek-official' },
    { model: flash, default: false, efforts: [], group: 'deepseek-account' },
    { model: pro, default: false, efforts: [], group: 'deepseek-account' },
];
const snapshot = (i: Island): Snapshot => ({
    settings: { ...defaults('en'), islands: [i] },
    state: { projects: [], threads: [], tasks: [] },
    inbox: [],
    minuteMs: 60000,
    waits: {},
    logs: {},
    models: { [i.id]: catalog },
});
afterEach(() => {
    vi.unstubAllEnvs();
});

test('only configured DSH roles live on the reef; account defaults, manual figures and endpoints stay separate', () => {
    const i = island();
    expect(residentsOf(i).map(c => c.key)).toEqual(['deepseek_pro', 'deepseek']);
    expect(family(island({ workerModel: undefined })).map(c => c.key)).toEqual(['deepseek_pro']);
    expect(family(island({ workerModel: pro })).map(c => c.key)).toEqual(['deepseek_pro']);
    for (const model of [pro, flash]) {
        const same = island({ model, workerModel: model });
        const [lead] = family(same);
        expect(delegatedFigure(same, model)).toBe(lead);
        expect(helperFigure(lead, model).key).toBe('deepseek_s');
    }
    expect(family(island({ model: flash, workerModel: pro })).map(c => c.key)).toEqual([
        'deepseek',
        'deepseek_pro',
    ]);
    const auto = island({ model: '', workerModel: undefined });
    const preferred = { reef: [catalog[0], catalog[2], catalog[1]] };
    expect(outfits([auto], preferred)[0].character.key).toBe('deepseek_pro');
    expect(availableMembers([auto], 'en', preferred).map(m => m.character)).toEqual(['deepseek_pro']);
    expect(turnFigure(i, 'opaque', [{ model: 'opaque', name: 'DeepSeek Pro' }])?.key).toBe('deepseek_pro');
    expect(turnFigure(i, '["pro-provider","deepseek-flash"]')?.key).toBe('deepseek');
    const pinned = island({ character: 'deepseek_s' });
    expect(residentsOf(pinned).map(c => c.key)).toEqual(['deepseek_s', 'deepseek_pro', 'deepseek']);
    expect(turnFigure(pinned, flash)).toBeUndefined();
    expect(availableMembers([pinned], 'en').map(m => m.character)).toEqual([
        'deepseek_pro',
        'deepseek',
        'deepseek_s',
    ]);
    const endpoint = island({ provider: 'claude', preset: 'deepseek' });
    expect(family(endpoint).map(c => c.key)).toEqual(['deepseek']);
    expect(availableMembers([endpoint], 'en')).toEqual([]);
});

test('an active Flash worker occupies its own desk, not another copy of Pro or an idle resident', () => {
    const i = island(),
        s = snapshot(i);
    s.state.threads = [
        {
            id: 'host',
            island: i.id,
            title: 'Host',
            project: 'project',
            options: { model: pro, effort: '', permission: 'ask' },
        },
    ];
    s.work = {
        host: [
            {
                id: 'worker',
                origin: 'worker',
                island: i.id,
                worker: 'worker',
                type: 'subagent',
                turnId: 'one',
                background: true,
                title: 'Review',
                status: 'running',
                startedAt: 1,
                model: flash,
            },
        ],
    };
    const scene = roomScene(s, i.id, 100, newRoom(i.id, 0));
    expect(scene.figures.find(f => f.kind === 'main')?.skin).toBe('deepseek_pro');
    expect(scene.figures.filter(f => f.skin === 'deepseek').map(f => f.kind)).toEqual(['sub']);
});

test('legacy speaker and island-only keys stay on the main route and do not duplicate a new pick', () => {
    const i = island({ character: 'deepseek' });
    const keys = availableMembers([i], 'en').map(m => m.id);
    for (const old of [i.id, memberKey(i.id, 'deepseek')]) {
        const active = groupMembers([i], 'en', { members: [old, ...keys] });
        expect(active.map(m => [m.id, m.character, m.model])).toEqual([
            [old, 'deepseek_pro', pro],
            [keys[1], 'deepseek', flash],
        ]);
        expect(mentions('@DeepSeek Flash @DeepSeek', active)).toEqual([keys[1], old]);
    }
    const reversed = island({ model: flash, workerModel: pro });
    expect(groupMembers([reversed], 'en', { members: keys }).map(m => m.model)).toEqual([pro, flash]);
    expect(groupMembers([i], 'en', {}, { family: {} }).map(m => m.model)).toEqual([pro]);
});

function setup() {
    const root = tempDir(path.resolve('.cache/test/deepseek-members-'));
    vi.stubEnv('COOPLAND_DATA', root);
    vi.stubEnv('COOPLAND_FAKE', '1');
    const i = island(),
        s = snapshot(i);
    const chat = new GroupChat(root, { snapshot: () => s });
    const members = availableMembers([i], 'en', s.models).map(m => m.id);
    const id = chat.create({ title: 'Reef', members });
    const calls = () => {
        const file = path.join(root, 'fixture-chat-calls.jsonl');
        return fs.existsSync(file)
            ? fs
                  .readFileSync(file, 'utf8')
                  .trim()
                  .split('\n')
                  .map(l => JSON.parse(l))
            : [];
    };
    return { root, chat, i, s, id, members, calls };
}

test('Flash and Pro are separately addressed, dispatched on exact ACP routes and resumed independently', async () => {
    const {
        root,
        chat,
        id,
        members: [p, f],
        calls,
    } = setup();
    chat.send(id, '@DeepSeek Flash @DeepSeek Pro hello');
    await chat.round;
    const sessions = readGroups(root).groups[0].sessions;
    expect(sessions[f]).toMatchObject({ model: flash, character: 'deepseek', turns: 1 });
    expect(sessions[p]).toMatchObject({ model: pro, character: 'deepseek_pro', turns: 1 });
    expect(sessions[f].session).not.toBe(sessions[p].session);
    chat.send(id, '@DeepSeek Pro again');
    await chat.round;
    expect(calls().map(c => [c.start, c.model, c.sessionId])).toEqual([
        ['session/new', flash, sessions[f].session],
        ['session/new', pro, sessions[p].session],
        ['session/resume', pro, sessions[p].session],
    ]);
});

test('clearing a role or losing the exact provider route never sends its prompt to a fallback model', async () => {
    const {
        root,
        chat,
        id,
        i,
        s,
        members: [, f],
        calls,
    } = setup();
    i.workerModel = undefined;
    chat.send(id, '@DeepSeek Flash missing');
    await chat.round;
    expect(chat.group(id).messages.at(-1)).toMatchObject({ notice: 'modelUnavailable', island: f });
    expect(calls()).toEqual([]);
    chat.send(id, 'anyone?');
    await chat.round;
    expect(calls().map(c => c.model)).toEqual([pro]);

    // The cache says this Flash route exists, but the live fake ACP only offers other providers.
    i.workerModel = '["removed-route","deepseek-flash"]';
    s.models[i.id] = [...catalog, { model: i.workerModel, default: false, efforts: [] }];
    chat.send(id, '@DeepSeek Flash try again');
    await chat.round;
    expect(readGroups(root).groups[0].messages.at(-1)).toMatchObject({
        notice: 'modelUnavailable',
        island: f,
    });
    expect(calls().map(c => c.model)).toEqual([pro]);
    chat.send(id, 'next?');
    await chat.round;
    expect(calls().map(c => c.model)).toEqual([pro, pro]);
});

test('a pinned Pro does not silently follow an account default that changed to Flash', async () => {
    const {
        chat,
        id,
        i,
        s,
        members: [p],
        calls,
    } = setup();
    i.model = '';
    s.models[i.id] = [catalog[0], catalog[2], catalog[1]];
    chat.send(id, '@DeepSeek Pro hello');
    await chat.round;
    expect(chat.group(id).messages.at(-1)).toMatchObject({ notice: 'modelUnavailable', island: p });
    expect(calls()).toEqual([]);
});

test('editing the Flash-only roster pins two sessions independently of worker selection, clothes and removal', async () => {
    const { root, chat, id, i, s, calls } = setup();
    i.model = flash;
    i.workerModel = undefined;
    Object.assign(i, editResidents(i, catalog, { kind: 'add', model: pro }));
    const members = availableMembers([i], 'en', s.models).map(m => m.id);
    const [f, p] = members;
    chat.config({ groupMembers: { [id]: members } });
    chat.send(id, '@DeepSeek Pro @DeepSeek Flash hello');
    await chat.round;
    expect(calls().map(c => c.model)).toEqual([pro, flash]);
    const sessions = readGroups(root).groups[0].sessions;
    expect(sessions[f].session).not.toBe(sessions[p].session);
    Object.assign(i, editResidents(i, catalog, { kind: 'owner', role: 'deepseek_pro' }));
    Object.assign(i, editResidents(i, catalog, { kind: 'worker', model: flash }));
    const again = new GroupChat(root, { snapshot: () => s });
    again.send(id, '@DeepSeek Flash @DeepSeek Pro continue');
    await again.round;
    expect(
        calls()
            .slice(-2)
            .map(c => [c.model, c.sessionId]),
    ).toEqual([
        [flash, sessions[f].session],
        [pro, sessions[p].session],
    ]);
    Object.assign(
        i,
        editResidents(i, catalog, { kind: 'character', role: 'deepseek_pro', character: 'luna' }),
    );
    again.send(id, '@Luna hello');
    await again.round;
    expect(calls().at(-1)).toMatchObject({ start: 'session/new', model: pro });
    expect(again.group(id).messages.at(-1)).toMatchObject({ island: p, character: 'luna' });
    const dressed = structuredClone(i);
    Object.assign(i, editResidents(i, catalog, { kind: 'remove', role: 'deepseek_flash' }));
    again.send(id, '@DeepSeek Flash removed');
    await again.round;
    const saved = readGroups(root).groups[0];
    expect(saved.messages.at(-1)).toMatchObject({ island: f, notice: 'modelUnavailable' });
    expect(saved.messages.some(m => m.kind === 'member' && m.island === f)).toBe(true);
    expect(calls()).toHaveLength(5);
    expect(availableMembers([i], 'en', s.models).map(m => m.id)).toEqual([p]);
    Object.assign(i, dressed, editResidents(dressed, catalog, { kind: 'owner', role: 'deepseek_flash' }));
    Object.assign(i, editResidents(i, catalog, { kind: 'remove', role: 'deepseek_pro' }));
    again.send(id, '@Luna removed');
    await again.round;
    expect(again.group(id).messages.at(-1)).toMatchObject({ island: p, notice: 'modelUnavailable' });
    expect(calls()).toHaveLength(5);
});
