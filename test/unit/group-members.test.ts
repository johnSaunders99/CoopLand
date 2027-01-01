import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { tempDir } from '../fixtures/temp-dir';
import { defaults, uuid } from '../../src/main/store';
import { GroupChat, groupChatFile, readGroups } from '../../src/main/group-chat';
import {
    availableMembers,
    cleanGroups,
    groupMembers,
    isMemberKey,
    memberKey,
    memberLimit,
    resolvePickedMembers,
    type Group,
    type GroupView,
} from '../../src/shared/group-chat';
import { lounge, selectGroup } from '../../src/renderer/group-chat';
import type { Island, Snapshot } from '../../src/shared/types';

afterEach(() => {
    vi.unstubAllEnvs();
    selectGroup('');
});

const folder = () => tempDir(path.resolve('.cache/test/group-members-'));

function makeSetup(root = folder()) {
    vi.stubEnv('COOPLAND_DATA', root);
    const d = defaults('en'),
        [codex, claude] = d.islands;
    const opus: Island = { ...claude, id: uuid(), name: 'Opus Island', character: 'opus' };
    const glm: Island = { ...claude, id: uuid(), name: 'GLM Endpoint', preset: 'glm', character: '' };
    const codexModels = [
        { model: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', default: false, efforts: [] },
        { model: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', default: true, efforts: [] },
        { model: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', default: false, efforts: [] },
        { model: 'gpt-6-luna', name: 'GPT-6-Luna', default: false, efforts: [] },
    ];
    const claudeModels = [
        { model: 'claude-fable-5-2', name: 'Fable', default: true, efforts: [] },
        { model: 'claude-opus-5-5', name: 'Opus', default: false, efforts: [] },
        { model: 'claude-sonnet-5-5', name: 'Sonnet', default: false, efforts: [] },
        { model: 'claude-haiku-5-5', name: 'Haiku', default: false, efforts: [] },
    ];
    const snap: Snapshot = {
        settings: { ...d, islands: [codex, claude, opus, glm] },
        quota: {},
        removedUsage: [],
        state: { projects: [], threads: [], tasks: [] },
        logs: {},
        inbox: [],
        waits: {},
        minuteMs: 60000,
        models: { [codex.id]: codexModels, [claude.id]: claudeModels, [opus.id]: claudeModels },
    };
    const chat = new GroupChat(root, { snapshot: () => snap });
    const calls = () => {
        const f = path.join(root, 'fixture-chat-calls.jsonl');
        return fs.existsSync(f)
            ? fs
                  .readFileSync(f, 'utf8')
                  .trim()
                  .split('\n')
                  .map(l => JSON.parse(l))
            : [];
    };
    return { root, chat, snap, codex, claude, opus, glm, calls };
}

test('new groups start empty with no default members, zero model calls until someone is added', async () => {
    const { chat, snap, calls } = makeSetup();
    const id = chat.create({ title: 'Empty start', members: [] });
    const g = chat.group(id);
    expect(g.members).toEqual([]);
    expect(groupMembers(snap.settings.islands, 'en', g, chat.data, snap.models)).toEqual([]);
    expect(resolvePickedMembers(snap.settings.islands, 'en', [], snap.models)).toEqual([]);

    chat.send(id, 'hello anyone?');
    await chat.round;
    expect(calls()).toEqual([]);
    expect(chat.group(id).messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'noMembers' });

    chat.chatter(id);
    await chat.round;
    expect(calls()).toEqual([]);
    expect(chat.group(id).messages.at(-1)).toMatchObject({ kind: 'notice', notice: 'noMembers' });
});

test('user picks any island and character to add, and can manually remove any member', async () => {
    const { chat, snap, claude, codex, glm, calls } = makeSetup();
    const allChoices = availableMembers(snap.settings.islands, 'en', snap.models);
    // Claude has 4 sisters, Codex has 4 sisters, Opus Island has 4 sisters; GLM endpoint is not a chat member.
    expect(allChoices.some(m => m.island.id === glm.id)).toBe(false);
    expect(allChoices.filter(m => m.island.id === claude.id).map(m => m.character)).toEqual([
        'fable',
        'opus',
        'sonnet',
        'haiku',
    ]);
    expect(allChoices.filter(m => m.island.id === codex.id).map(m => m.character)).toEqual([
        'astra',
        'sol',
        'terra',
        'luna',
    ]);

    const id = chat.create({ title: 'Pick Haiku only', members: [] });
    const haikuKey = memberKey(claude.id, 'haiku');
    chat.config({ groupMembers: { [id]: [haikuKey] } });
    const list = groupMembers(snap.settings.islands, 'en', chat.group(id), chat.data, snap.models);
    expect(list.map(m => [m.id, m.character, m.model])).toEqual([[haikuKey, 'haiku', 'claude-haiku-5-5']]);

    // Only Haiku is in the group; Fable (the island's default character) is NOT auto-added and does not reply.
    chat.send(id, 'good morning');
    await chat.round;
    expect(calls()).toHaveLength(1);
    expect(calls()[0].args[calls()[0].args.indexOf('--model') + 1]).toBe('claude-haiku-5-5');
    expect(chat.group(id).messages.at(-1)).toMatchObject({
        kind: 'member',
        island: haikuKey,
        character: 'haiku',
    });

    // Changing the island's default model/character (used for exterior & float) does NOT change explicit group member Haiku.
    snap.settings = {
        ...snap.settings,
        islands: snap.settings.islands.map(i =>
            i.id === claude.id ? { ...i, model: 'claude-opus-5-5', character: 'opus' } : i,
        ),
    };
    const afterDefaultChange = groupMembers(
        snap.settings.islands,
        'en',
        chat.group(id),
        chat.data,
        snap.models,
    );
    expect(afterDefaultChange.map(m => [m.id, m.character, m.model])).toEqual([
        [haikuKey, 'haiku', 'claude-haiku-5-5'],
    ]);

    // Manually remove Haiku -> group is empty again.
    chat.config({ groupMembers: { [id]: [] } });
    expect(groupMembers(snap.settings.islands, 'en', chat.group(id), chat.data, snap.models)).toEqual([]);
    expect(() => chat.send(id, '@Haiku still there?')).toThrow();
    expect(calls()).toHaveLength(1);
    expect(chat.group(id).messages.at(-1)).toMatchObject({ kind: 'member', island: haikuKey });
});

test('legacy groups keep their original members alongside new empty groups, until edited', async () => {
    const { root, snap, codex, claude, opus, calls } = makeSetup();
    const legacyId = uuid();
    const legacyData = {
        noticeSeen: true,
        sleepyPct: 70,
        personas: { haiku: 'Short and bright.' },
        family: { [claude.id]: ['haiku'] },
        groups: [
            {
                id: legacyId,
                title: 'Old Chat',
                createdAt: 1000,
                seq: 1,
                pins: [],
                messages: [{ id: 'm1', seq: 0, at: 1000, kind: 'user', text: 'remember me' }],
                sessions: {},
            },
        ],
    };
    fs.writeFileSync(groupChatFile(root), JSON.stringify(legacyData));

    const chat = new GroupChat(root, { snapshot: () => snap });
    const oldGroup = chat.group(legacyId);
    // Legacy group has no `members` array, so it preserves all original default + family members.
    expect(oldGroup.members).toBeUndefined();
    const preserved = groupMembers(snap.settings.islands, 'en', oldGroup, chat.data, snap.models);
    expect(preserved.map(m => m.id)).toEqual([codex.id, claude.id, claude.id + '/haiku', opus.id]);

    // Saving a new group must not convert either kind of group into the other.
    const newId = chat.create({ title: 'New Chat' });
    const reopened = new GroupChat(root, { snapshot: () => snap });
    expect(reopened.group(legacyId)).not.toHaveProperty('members');
    expect(reopened.group(newId).members).toEqual([]);
    expect(() => reopened.send(newId, '@Haiku hello')).toThrow();
    expect(reopened.group(newId).messages).toEqual([]);
    expect(calls()).toHaveLength(0);
    reopened.send(legacyId, '@Haiku hello');
    await reopened.round;
    expect(calls()).toHaveLength(1);
    expect(reopened.group(legacyId).messages.at(-1)).toMatchObject({
        kind: 'member',
        island: memberKey(claude.id, 'haiku'),
    });

    // Removing defaults from a legacy group materializes explicit members.
    reopened.config({ groupMembers: { [legacyId]: [claude.id + '/haiku', opus.id] } });
    const afterRemove = groupMembers(
        snap.settings.islands,
        'en',
        reopened.group(legacyId),
        reopened.data,
        snap.models,
    );
    expect(afterRemove.map(m => m.id)).toEqual([claude.id + '/haiku', opus.id]);

    // Round-trip through disk preserves explicit members AND older-version-style stripping keeps all chat records intact.
    const reloaded = readGroups(root);
    expect(reloaded.groups[0].members).toEqual([claude.id + '/haiku', opus.id]);
    const strippedForOldVersion = {
        ...reloaded,
        groups: reloaded.groups.map(({ members: _ignored, ...rest }) => rest),
    };
    expect(reloaded.groups[0].messages[0]).toEqual(legacyData.groups[0].messages[0]);
    expect(cleanGroups(strippedForOldVersion).groups[0].messages).toEqual(reloaded.groups[0].messages);

    reopened.config({ groupMembers: { [legacyId]: [] } });
    const cleared = readGroups(root);
    expect(cleared.groups[0].members).toEqual([]);
    expect(groupMembers(snap.settings.islands, 'en', cleared.groups[0], cleared, snap.models)).toEqual([]);
});

test('cleanGroups safely degrades malformed members fields without crashing or losing messages', () => {
    const cleaned = cleanGroups({
        groups: [
            {
                id: 'g-bad-type',
                title: 'Bad Type',
                createdAt: 1,
                messages: [{ id: 'm1', seq: 0, at: 1, kind: 'user', text: 'safe' }],
                members: 'not-an-array',
            },
            {
                id: 'g-mixed',
                title: 'Mixed',
                createdAt: 2,
                messages: [],
                members: ['island-a/haiku', 'island-a/haiku', 123, 'bad\0id', 'island-b/UPPER', 'island-c'],
            },
        ],
    });
    expect(cleaned.groups[0].members).toBeUndefined();
    expect(cleaned.groups[0].messages).toHaveLength(1);
    expect(cleaned.groups[1].members).toEqual(['island-a/haiku', 'island-c']);
    expect(isMemberKey('island-1/haiku')).toBe(true);
    expect(isMemberKey('island-1')).toBe(true);
    expect(isMemberKey('island-1/BAD')).toBe(false);
    expect(isMemberKey('island-1/a/b')).toBe(false);
    expect(isMemberKey('')).toBe(false);
});

test('config and create reject invalid member payloads', () => {
    const { chat } = makeSetup();
    const id = chat.create({ title: 'Valid', members: [] });
    for (const bad of [
        'title only',
        { members: [] },
        { title: 'x', extra: true },
        { title: 'x', members: null },
        { title: 'x', members: 'haiku' },
        { title: 'x', members: ['a/BAD'] },
        { title: 'x', members: Array.from({ length: memberLimit + 1 }, (_, i) => `i${i}/haiku`) },
    ])
        expect(() => chat.create(bad)).toThrow();
    expect(chat.data.groups.map(g => g.id)).toEqual([id]);
    for (const bad of [
        { groupMembers: [] },
        { groupMembers: { [id]: 'bad' } },
        { groupMembers: { [id]: ['x/BAD'] } },
        { groupMembers: { [id]: Array.from({ length: memberLimit + 1 }, (_, i) => `i${i}/haiku`) } },
    ])
        expect(() => chat.config(bad)).toThrow();
});

test('lounge has no default members when empty and follows the selected group members', () => {
    const { snap, claude, codex } = makeSetup();
    const emptyView: GroupView = {
        noticeSeen: true,
        sleepyPct: 75,
        personas: {},
        family: {},
        groups: [],
        typing: {},
    };
    // No groups -> lounge is empty (no default members).
    expect(lounge(snap, emptyView).seats).toEqual([]);

    // New empty group -> lounge is still empty.
    const emptyGroup: Group = {
        id: 'g-empty',
        title: 'Empty',
        createdAt: 1,
        seq: 0,
        pins: [],
        messages: [],
        sessions: {},
        members: [],
    };
    const legacyGroup: Group = {
        id: 'g-legacy',
        title: 'Legacy',
        createdAt: 2,
        seq: 0,
        pins: [],
        messages: [],
        sessions: {},
    };
    const pickedGroup: Group = {
        id: 'g-picked',
        title: 'Picked',
        createdAt: 3,
        seq: 0,
        pins: [],
        messages: [],
        sessions: {},
        members: [memberKey(claude.id, 'haiku'), memberKey(codex.id, 'luna')],
    };
    const view: GroupView = { ...emptyView, groups: [emptyGroup, legacyGroup, pickedGroup] };

    selectGroup('g-empty');
    expect(lounge(snap, view).seats).toEqual([]);

    selectGroup('g-picked');
    expect(lounge(snap, view).seats.map(x => [x.id, x.character])).toEqual([
        [memberKey(claude.id, 'haiku'), 'haiku'],
        [memberKey(codex.id, 'luna'), 'luna'],
    ]);

    selectGroup('g-legacy');
    expect(lounge(snap, view).seats.length).toBeGreaterThanOrEqual(3);
});
