import { attachmentContext, checkedFiles, forgetGroupImages, readImages, saveImages } from './chat-images';
import {
    audience,
    recipient,
    type Recipient,
    type ChatImage,
    type DiscussionFiles,
} from '../shared/attachments';
import { collabDefaults } from '../shared/collab';
import { tr } from '../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { atomic, check, sameCatalog, uuid } from './store';
import { dshChatPatch } from './acp-chat-config';
import { readLife } from './life';
import { history } from '../shared/history';
import type { Island, Snapshot } from '../shared/types';
import { isAgy, modelEfforts, modelEntry } from '../shared/agents';
import { isDsh } from '../shared/island-art';
import { agyGroup } from '../shared/quota';
import { applicable } from '../shared/reset-once';
import { residentRole } from '../shared/residents';
import type { Lang } from '../shared/i18n';
import {
    cleanGroups,
    groupMembers,
    isMemberKey,
    memberLimit,
    parseMemberKey,
    replyPlan,
    replyWarning,
    textAudience,
    seatStatus,
    speakerNameLookup,
    personaFor,
    systemPrompt,
    turnPrompt,
    worldEvents,
    needsRestart,
    pinKey,
    titleMax,
    textMax,
    groupCap,
    messageCap,
    sleepyDefault,
    caps,
    familyLimit,
    type ChatMessage,
    type ChatUsage,
    type Group,
    type GroupDelivery,
    type GroupChatData,
    type GroupView,
    type Member,
    type MemberSession,
    type SeatStop,
    type WorldEvent,
} from '../shared/group-chat';
import {
    budgetEffort,
    chatArgs,
    chatEffort,
    codexMcpNames,
    limited,
    runAcpChat,
    runChat,
    runCodexChat,
    type ChatTurn,
    type GroupGuard,
    type SeatBlock,
} from './chat-cli';
export {
    chatArgs,
    chatEffort,
    chatEnv,
    codexMcpNames,
    runAcpChat,
    runChat,
    runCodexChat,
    type ChatTurn,
} from './chat-cli';
export { codexChatConfig, codexChatNote, codexChatThread } from './codex-chat-config';

// F1 群聊島: group-chat.json beside settings.json. Only this module and the IPC in index.ts touch it; no work prompt,
// report, relay or log reads it. Members run in their own folder, never a project, with no tools and no CLI memory.
export const groupChatFile = (root: string) => path.join(root, 'group-chat.json');
export const chatFolder = (root: string) => path.join(root, 'group-chat');
export const acpChatFolder = (root: string, island: string) =>
    path.join(chatFolder(root), 'acp', island.replace(/[^\w-]/g, '_'));
export const dshPatchFile = (root: string, member: string) =>
    path.join(chatFolder(root), 'dsh', member.replace(/[^\w-]/g, '_') + '.json');
export function readGroups(root: string): GroupChatData {
    const file = groupChatFile(root);
    let data: string;
    try {
        data = fs.readFileSync(file, 'utf8');
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return cleanGroups({});
        throw e;
    }
    try {
        return cleanGroups(JSON.parse(data));
    } catch {
        /* set aside below */
    }
    // An unreadable file is renamed, never overwritten, so the chat can still be recovered by hand.
    let stamp = Date.now(),
        backup: string;
    do {
        backup = path.join(root, `group-chat.bad-${stamp++}.json`);
    } while (fs.existsSync(backup));
    fs.renameSync(file, backup);
    return cleanGroups({});
}

// Share as PNG: only a PNG made in the renderer, written where the user picks.
export function pngBytes(dataUrl: unknown) {
    check(
        typeof dataUrl === 'string' &&
            dataUrl.startsWith('data:image/png;base64,') &&
            dataUrl.length <= 40_000_000,
    );
    const bytes = Buffer.from(dataUrl.slice(22), 'base64');
    check(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
    return bytes;
}
export const pngName = (title: unknown) =>
    (typeof title === 'string' ? title : '')
        .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
        .trim()
        .slice(0, 60) || 'CoopLand';

type Deps = {
    snapshot: () => Pick<Snapshot, 'settings' | 'quota' | 'quotaHolds' | 'state' | 'logs' | 'removedUsage'> &
        Partial<Pick<Snapshot, 'models' | 'acp'>>;
    quota?: (island: string, info: unknown) => void;
    push?: (v: GroupView) => void;
    now?: () => number;
};
type Live = { stop?: () => void; cancel?: boolean; images?: ChatImage[]; group: GroupGuard; strict: boolean };
type Seat = { member: Member; row: Recipient; seq: number; live?: Live };
type Round = {
    id: string;
    g: Group;
    history: Group;
    lang: Lang;
    chatter: boolean;
    named: boolean;
    nameOf: ReturnType<typeof speakerNameLookup>;
    world: WorldEvent[];
    personas: GroupChatData['personas'];
    files?: DiscussionFiles;
    independent: boolean;
    seats: Map<string, Seat>;
    limited: Set<string>;
    partial: boolean;
    resolve: (delivered: boolean) => void;
};
type Outcome =
    | {
          notice: SeatBlock | 'failed' | 'modelUnavailable' | 'effortUnavailable' | 'image';
          detail?: string;
          limit?: boolean;
      }
    | { text: string; usage: ChatUsage; session: MemberSession };
const quotaKey = ({ member, row }: Seat) => {
    const group = isAgy(member.island) && agyGroup(row.model);
    return group ? member.island.id + '/' + group : member.island.id;
};
const str = (v: unknown, max: number): v is string =>
    typeof v === 'string' && !!v.trim() && v.length <= max && !v.includes('\0');
export class GroupChat {
    data: GroupChatData;
    private live = new Map<string, Round>();
    private closed = false;
    private unsaved = false;
    private expiredImages: [string, string][] = [];
    // The round started last, for tests.
    round?: Promise<boolean>;
    constructor(
        readonly root: string,
        private deps: Deps,
    ) {
        this.data = readGroups(root);
    }
    private now() {
        return this.deps.now?.() ?? Date.now();
    }
    view(): GroupView {
        const rounds = Object.fromEntries(
            [...this.live].map(([id, r]) => [
                id,
                {
                    id: r.id,
                    pending: [...r.seats.values()].map(({ member: m, seq }) => ({
                        member: m.id,
                        character: m.character,
                        name: m.name,
                        seq,
                    })),
                },
            ]),
        );
        const speakers = Object.fromEntries(
            [...this.live].map(([id, r]) => [
                id,
                [...r.seats.values()].filter(s => s.live).map(s => s.member.id),
            ]),
        );
        return {
            ...this.data,
            ...(this.unsaved && { unsaved: true as const }),
            rounds,
            speakers,
            typing: Object.fromEntries(
                Object.entries(speakers)
                    .filter(([, ids]) => ids.length)
                    .map(([id, ids]) => [id, ids[0]]),
            ),
        };
    }
    private persist() {
        atomic(groupChatFile(this.root), this.data);
        this.unsaved = false;
        // Never remove the image of a message that is still in the durable log.
        for (const [id, message] of this.expiredImages.splice(0)) forgetGroupImages(this.root, id, message);
    }
    private save() {
        this.persist();
        this.deps.push?.(this.view());
    }
    group(id: unknown): Group {
        const g = this.data.groups.find(g => g.id === id);
        check(typeof id === 'string' && g);
        return g;
    }
    busy(id: string) {
        return this.live.has(id);
    }
    create(input: unknown) {
        check(!!input && typeof input === 'object' && !Array.isArray(input));
        const { title, members = [], ...rest } = input as { title?: unknown; members?: unknown };
        check(!Object.keys(rest).length);
        check(Array.isArray(members) && members.length <= memberLimit && members.every(isMemberKey));
        check(
            typeof title === 'string' &&
                title.length <= titleMax &&
                !title.includes('\0') &&
                this.data.groups.length < groupCap,
        );
        const g: Group = {
            id: uuid(),
            title: title.trim() || '#' + (this.data.groups.length + 1),
            createdAt: this.now(),
            seq: 0,
            pins: [],
            messages: [],
            sessions: {},
            members: [...new Set(members)],
        };
        this.data.groups.push(g);
        this.save();
        return g.id;
    }
    rename(id: unknown, title: unknown) {
        const g = this.group(id);
        check(str(title, titleMax));
        g.title = title.trim();
        this.save();
    }
    remove(id: unknown) {
        const g = this.group(id);
        this.stop(g.id);
        this.data.groups = this.data.groups.filter(x => x !== g);
        this.save();
        for (const m of g.messages)
            if (m.kind === 'user' && m.images) forgetGroupImages(this.root, g.id, m.id);
    }
    pin(id: unknown, message: unknown, pinned: unknown) {
        const g = this.group(id);
        check(typeof pinned === 'boolean' && g.messages.some(m => m.id === message && m.kind !== 'notice'));
        g.pins = pinned ? [...new Set([...g.pins, message as string])] : g.pins.filter(p => p !== message);
        this.save();
    }
    seen() {
        this.data.noticeSeen = true;
        this.save();
    }
    config(v: unknown) {
        check(!!v && typeof v === 'object' && !Array.isArray(v));
        if ('replyOptions' in v) {
            const options = v.replyOptions;
            check(
                Object.keys(v).length === 1 &&
                    options &&
                    typeof options === 'object' &&
                    !Array.isArray(options),
            );
            const { id, shortContext, lowCost, ...rest } = options as Record<string, unknown>;
            check(
                !Object.keys(rest).length &&
                    (shortContext !== undefined || lowCost !== undefined) &&
                    (shortContext === undefined || typeof shortContext === 'boolean') &&
                    (lowCost === undefined || typeof lowCost === 'boolean'),
            );
            const g = this.group(id);
            const previous = { shortContext: g.shortContext, lowCost: g.lowCost };
            const apply = (short?: boolean, cheap?: boolean) => {
                if (short) g.shortContext = true;
                else delete g.shortContext;
                if (cheap) g.lowCost = true;
                else delete g.lowCost;
            };
            apply(shortContext ?? previous.shortContext, lowCost ?? previous.lowCost);
            try {
                this.persist();
            } catch (error) {
                // A rejected save must not silently apply a different policy to the next message.
                apply(previous.shortContext, previous.lowCost);
                throw error;
            }
            this.deps.push?.(this.view());
            return;
        }
        const {
            sleepyPct,
            personas,
            family,
            groupMembers: gm,
            ...rest
        } = v as {
            sleepyPct?: unknown;
            personas?: unknown;
            family?: unknown;
            groupMembers?: unknown;
        };
        check(!Object.keys(rest).length);
        if (sleepyPct !== undefined) {
            check(Number.isInteger(sleepyPct) && (sleepyPct as number) >= 1 && (sleepyPct as number) <= 100);
            this.data.sleepyPct = sleepyPct as number;
        }
        if (personas !== undefined) {
            check(!!personas && typeof personas === 'object' && !Array.isArray(personas));
            const entries = Object.entries(personas as Record<string, unknown>);
            check(
                entries.length <= 64 &&
                    entries.every(
                        ([k, p]) =>
                            /^[a-z_]{1,40}$/.test(k) &&
                            typeof p === 'string' &&
                            p.length <= caps.persona &&
                            !p.includes('\0'),
                    ),
            );
            this.data.personas = Object.fromEntries(
                entries.filter(([, p]) => (p as string).trim()) as [string, string][],
            );
        }
        if (family !== undefined) {
            check(!!family && typeof family === 'object' && !Array.isArray(family));
            const entries = Object.entries(family as Record<string, unknown>);
            check(
                entries.length <= 64 &&
                    entries.every(
                        ([k, list]) =>
                            !!k &&
                            k.length <= 80 &&
                            !k.includes('\0') &&
                            Array.isArray(list) &&
                            list.length <= familyLimit &&
                            list.every(c => typeof c === 'string' && /^[a-z_]{1,40}$/.test(c)),
                    ),
            );
            this.data.family = Object.fromEntries(
                entries
                    .map(([k, list]) => [k, [...new Set(list as string[])]] as [string, string[]])
                    .filter(([, list]) => list.length),
            );
        }
        if (gm !== undefined) {
            check(!!gm && typeof gm === 'object' && !Array.isArray(gm));
            const entries = Object.entries(gm as Record<string, unknown>);
            check(
                entries.length <= groupCap &&
                    entries.every(
                        ([k, list]) =>
                            !!k &&
                            k.length <= 80 &&
                            !k.includes('\0') &&
                            Array.isArray(list) &&
                            list.length <= memberLimit &&
                            list.every(isMemberKey),
                    ),
            );
            for (const [gid, list] of entries) {
                const g = this.data.groups.find(x => x.id === gid);
                if (g) g.members = [...new Set(list as string[])];
            }
        }
        this.save();
    }
    images(id: unknown, message: unknown) {
        const g = this.group(id),
            m = g.messages.find(m => m.id === message);
        check(m?.kind === 'user' && m.images?.length);
        return readImages(this.root, g.id, m.id, true);
    }
    send(id: unknown, text: unknown, ...delivery: [] | [GroupDelivery]) {
        const g = this.group(id);
        check(!this.closed && str(text, textMax) && !this.busy(g.id));
        const route = this.plan(g, text.trim());
        const { plan, lang } = route;
        // group.send IPC always has exactly three arguments (including an
        // explicit undefined). Two-argument calls are synchronous in-process
        // invitations only. Never log a blocked draft as future group context.
        if (!delivery.length) {
            check(!plan.issue || plan.steps.length, replyWarning(lang, plan));
            this.round = this.run(g, plan.issue ? null : text.trim(), route);
            return;
        }
        check(this.data.noticeSeen);
        check(plan.recipients.length && !plan.issue, replyWarning(lang, plan));
        const [payload] = delivery;
        const files = typeof payload === 'string' ? undefined : checkedFiles(payload);
        const confirm = typeof payload === 'string' ? payload : payload.confirm;
        const pictures = !!files?.images.length;
        const expected = files ? audience(plan.recipients, pictures) : textAudience(plan.recipients);
        check(confirm === expected, tr('group.reviewChanged'));
        check(!pictures || plan.rows.some(row => row.images !== false), tr('attach.unsupported'));
        if (files) {
            const reserve = caps.world + caps.pins + caps.earlier + caps.fresh + 1000;
            check(
                attachmentContext(files.files, true).length + reserve <= 200000,
                tr('thread.messageIsEmptyOrTooLong'),
            );
        }
        this.round = this.run(g, text.trim(), route, files);
        if (files) return this.round;
    }
    // 讓大家聊聊: the user asks one member to open a topic. One call per press.
    chatter(id: unknown) {
        const g = this.group(id);
        check(!this.closed && !this.busy(g.id));
        this.round = this.run(g, null);
    }
    stop(target: unknown) {
        // Keep the original one-argument IPC. New controls bind to a round so delayed clicks are harmless.
        let round: Round | undefined,
            member: string | null = null;
        if (typeof target === 'string') round = this.live.get(target);
        else {
            check(target && typeof target === 'object' && !Array.isArray(target));
            const { id, round: token, member: key, ...rest } = target as SeatStop;
            check(
                !Object.keys(rest).length &&
                    str(id, 80) &&
                    str(token, 80) &&
                    (key === null || isMemberKey(key)),
            );
            round = this.live.get(id);
            if (round?.id !== token) return;
            member = key;
        }
        if (!round || (member !== null && !round.seats.has(member))) return;
        for (const [id, seat] of round.seats) {
            if (member !== null && member !== id) continue;
            round.seats.delete(id);
            if (seat.live) {
                seat.live.cancel = true;
                seat.live.stop?.();
            }
            if (member !== null)
                this.add(
                    round.g,
                    {
                        kind: 'notice',
                        notice: 'stopped',
                        island: id,
                        character: seat.member.character,
                    },
                    uuid(),
                    seat.seq,
                );
        }
        round.partial = true;
        this.advance(round, member !== null);
    }
    close() {
        this.closed = true;
        for (const id of [...this.live.keys()]) this.stop(id);
    }
    private add(
        g: Group,
        m: Omit<ChatMessage, 'id' | 'seq' | 'at'> | ChatMessage,
        id = uuid(),
        seq = g.seq++,
    ) {
        const full = { ...m, id, seq, at: this.now() } as ChatMessage;
        // Slots are reserved in mention order. A fast seat can be read, pinned and saved
        // immediately without moving to another slot when a slower reply comes in.
        let at = g.messages.length;
        while (at && g.messages[at - 1].seq > seq) at--;
        g.messages.splice(at, 0, full);
        if (g.messages.length > messageCap) {
            const expired = g.messages.splice(0, g.messages.length - messageCap);
            for (const m of expired) if (m.kind === 'user' && m.images) this.expiredImages.push([g.id, m.id]);
            const gone = new Set(expired.map(x => x.id));
            g.pins = g.pins.filter(p => !gone.has(p));
        }
        return full;
    }
    private world(s: ReturnType<Deps['snapshot']>, lang: Lang): WorldEvent[] {
        let announcements: ReturnType<typeof readLife>['announcements'] = [];
        try {
            announcements = readLife(this.root).announcements;
        } catch {
            /* F2 life.json missing or unreadable: no events */
        }
        let rows: ReturnType<typeof history> = [];
        try {
            rows = history(s);
        } catch {
            /* counts are optional */
        }
        return worldEvents({ announcements, rows, islands: s.settings.islands, now: this.now(), lang });
    }
    private plan(g: Group, text: string | null) {
        const snap = this.deps.snapshot(),
            lang = snap.settings.language,
            list = groupMembers(snap.settings.islands, lang, g, this.data, snap.models);
        const plan = replyPlan(
            { ...snap, models: snap.models ?? {} },
            g,
            text,
            list,
            this.data.sleepyPct ?? sleepyDefault,
        );
        return { snap, lang, list, plan };
    }
    private run(
        g: Group,
        text: string | null,
        { snap, lang, list, plan } = this.plan(g, text),
        files?: DiscussionFiles,
    ) {
        const before = { messages: g.messages.slice(), pins: g.pins, seq: g.seq };
        const expired = this.expiredImages.length;
        const message = uuid();
        if (text !== null) {
            if (files?.images.length) saveImages(this.root, g.id, message, files.images, true);
            this.add(
                g,
                {
                    kind: 'user',
                    text,
                    ...(files?.images.length && { images: files.images.map(i => i.name) }),
                    ...(files?.files.length && { files: files.files.map(i => i.name) }),
                },
                message,
            );
        }
        // Freeze the conversation before adding even local notices. No later reply, edit to a
        // persona, pin or group preference can change the input of an already invited seat.
        const history = { ...g, pins: [...g.pins], messages: [...g.messages], sessions: { ...g.sessions } };
        const members = new Map(structuredClone(list).map(m => [m.id, m]));
        const seats = new Map<string, Seat>();
        if (plan.none) this.add(g, { kind: 'notice', notice: plan.none });
        for (const step of plan.steps) {
            const member = members.get(step.island)!;
            if (step.notice) {
                this.add(g, {
                    kind: 'notice',
                    notice: step.notice,
                    island: member.id,
                    character: member.character,
                    pct: step.pct,
                });
                if (step.notice !== 'yawn') continue;
            }
            const row = plan.rows.find(r => r.key === member.id)!;
            seats.set(member.id, { member, row, seq: g.seq++ });
        }
        // Admission is synchronous, before any process starts. A failed write must not
        // leave a live slot, a hidden prompt for the next turn or a lost draft.
        try {
            this.persist();
        } catch (error) {
            Object.assign(g, before);
            this.expiredImages.length = expired;
            if (files?.images.length) forgetGroupImages(this.root, g.id, message);
            throw error;
        }
        if (!seats.size) {
            this.deps.push?.(this.view());
            return Promise.resolve(false);
        }
        return new Promise<boolean>(resolve => {
            const round: Round = {
                id: uuid(),
                g,
                history,
                lang,
                seats,
                files,
                resolve,
                chatter: text === null,
                named: !!plan.named,
                nameOf: speakerNameLookup(snap.settings.islands, lang, list, snap.models),
                world: history.shortContext ? [] : this.world(snap, lang),
                personas: this.data.personas,
                independent: seats.size > 1,
                limited: new Set(),
                partial: false,
            };
            this.live.set(g.id, round);
            this.advance(round, false);
        });
    }

    // One pool across open groups. Only borrow the numeric ceiling, never work approvals,
    // task reservations or tea sessions. Keep the shared ACP folder/patch exclusive per island.
    private advance(round: Round, changed: boolean) {
        const done = !round.seats.size;
        if (done) this.live.delete(round.g.id);
        const start: [Round, Seat, Live][] = [];
        if (!this.closed && this.live.size) {
            const cap = this.deps.snapshot().settings.collab?.maxWorkers ?? collabDefaults.maxWorkers;
            let free = Number.isInteger(cap) ? Math.max(1, Math.min(cap, 32)) : 1;
            const held = new Set<string>();
            for (const r of this.live.values())
                for (const { member, live } of r.seats.values()) {
                    if (!live) continue;
                    free--;
                    if (member.island.provider === 'acp') held.add(member.island.id);
                }
            for (const r of this.live.values()) {
                for (const seat of r.seats.values()) {
                    if (free <= 0) break;
                    const {
                        member: { island },
                        row,
                    } = seat;
                    if (seat.live || held.has(island.id)) continue;
                    const { shortContext, lowCost } = r.history;
                    const live: Live = {
                        group: {
                            shortContext,
                            lowCost,
                            model: row.model,
                            check: () => this.blocked(r, seat),
                        },
                        strict: !!r.files,
                        images: row.images === false ? undefined : r.files?.images,
                    };
                    if (island.provider === 'acp') held.add(island.id);
                    free--;
                    seat.live = live;
                    start.push([r, seat, live]);
                }
            }
        }
        if (changed) {
            try {
                this.persist();
            } catch {
                // A reply has already run. Keep it in memory, signal the problem, and
                // let the next normal write persist it. Never rerun a paid request.
                this.unsaved = true;
            }
        }
        this.deps.push?.(this.view());
        if (done) round.resolve(!round.partial);
        for (const [r, seat, live] of start) {
            if (live.cancel) continue;
            void this.speak(r, seat, live).then(
                result => this.finish(r, seat, result),
                () => this.finish(r, seat, { notice: 'failed' }),
            );
        }
    }

    // Revalidate the original key, not the mention text or rotation: never pick a replacement.
    private blocked(round: Round, seat: Seat, state?: ReturnType<Deps['snapshot']>): SeatBlock | undefined {
        const { member: m, row } = seat;
        if (seat.live?.cancel) return 'changed';
        if (round.limited.has(m.island.id) || round.limited.has(quotaKey(seat))) return 'asleep';
        const snap = state ?? this.deps.snapshot(),
            source = { ...snap, models: snap.models ?? {} };
        const current = groupMembers(snap.settings.islands, round.lang, round.g, this.data, snap.models).find(
            other => other.id === m.id,
        );
        const role = parseMemberKey(m.id).character;
        if (
            !current ||
            current.modelUnavailable ||
            current.character !== m.character ||
            residentRole(m.island, role)?.role !== residentRole(current.island, role)?.role ||
            !sameCatalog(m.island, current.island) ||
            m.island.proxyMode !== current.island.proxyMode ||
            m.island.name !== current.island.name
        )
            return 'changed';
        const actual = recipient(
            source,
            current.island,
            current.model ?? current.island.model,
            current.id,
            current.name,
        );
        const pictures = !!round.files?.images.length;
        if (audience([row], pictures) !== audience([actual], pictures)) return 'changed';
        const status = seatStatus(source, current.island, this.data.sleepyPct, row.model);
        if (status.asleep) return 'asleep';
        if (status.sleepy && !round.named) return 'resting';
    }

    private finish(round: Round, seat: Seat, result: Outcome) {
        const { member: m, seq } = seat;
        // stop/remove may already have released the slot and started a different round.
        if (!round.seats.delete(m.id)) return;
        const identity = { island: m.id, character: m.character };
        if ('notice' in result) {
            round.partial = true;
            // The provider may reject before a fresh quota snapshot arrives. Spare still
            // pending invitations in this bucket, even if they came from a different group.
            if (result.limit) {
                // Claude may have already published a model-specific weekly window. In
                // that case seatStatus handles the exact scope, not an island-wide ban.
                const q = m.island.provider === 'claude' && this.deps.snapshot().quota?.[m.island.id];
                if (!q || q.rejectedReset || !applicable(q, seat.row.model).length) {
                    const key = quotaKey(seat);
                    for (const open of this.live.values()) open.limited.add(key);
                }
            }
            this.add(
                round.g,
                {
                    kind: 'notice',
                    ...identity,
                    notice: result.notice,
                    ...(result.detail && { detail: result.detail }),
                },
                uuid(),
                seq,
            );
        } else {
            this.add(
                round.g,
                { kind: 'member', ...identity, text: result.text, usage: result.usage },
                uuid(),
                seq,
            );
            round.g.sessions[m.id] = result.session;
        }
        this.advance(round, true);
    }
    // MCP server names per Codex island, read before its first reply while the app runs (see codexMcpNames).
    private codexMcp = new Map<string, string[]>();
    private async codexTurn(
        island: Island,
        o: { system: string; model?: string; resume?: string; effort?: string },
        cwd: string,
        text: string,
        live: Live,
    ): Promise<ChatTurn> {
        let off = this.codexMcp.get(island.id);
        if (!off) {
            off = await codexMcpNames(island, cwd, o.system, 1000, live);
            if (!live.cancel) this.codexMcp.set(island.id, off);
        }
        if (live.cancel)
            return {
                text: '',
                usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
                limit: false,
                error: 'stopped',
            };
        const r = await runCodexChat(island, { ...o, mcpOff: off }, cwd, text, {
            live,
            group: live.group,
            images: live.images,
            strict: live.strict,
        });
        if (r.mcp.length && !live.cancel)
            this.codexMcp.set(island.id, [...new Set([...(this.codexMcp.get(island.id) ?? off), ...r.mcp])]);
        return r;
    }
    // ACP members: their own empty folder per island; DeepSeek's patch file per member, rewritten before each reply so a
    // changed persona card applies (a resumed dsh session keeps the system prompt it started with until it restarts).
    private acpTurn(
        m: Member,
        o: { system: string; model?: string; resume?: string },
        text: string,
        live: Live,
    ): Promise<ChatTurn> {
        const cwd = acpChatFolder(this.root, m.island.id);
        fs.mkdirSync(cwd, { recursive: true });
        let patch: string | undefined;
        if (m.island.preset === 'dsh') {
            patch = dshPatchFile(this.root, m.id);
            fs.mkdirSync(path.dirname(patch), { recursive: true });
            atomic(patch, JSON.parse(dshChatPatch(o.system)));
        }
        const key = parseMemberKey(m.id).character;
        const expectedRole =
            !m.island.residents && (key === 'deepseek_flash' || key === 'deepseek_pro')
                ? m.character
                : undefined;
        return runAcpChat(m.island, { ...o, patch, expectedRole }, cwd, text, {
            live,
            group: live.group,
            images: live.images,
            strict: live.strict,
        });
    }
    private async speak(round: Round, seat: Seat, live: Live): Promise<Outcome> {
        const { history, files, lang, world, chatter, nameOf } = round;
        const { member: m, row } = seat;
        // Implicit dsh seats also check the account default in the live handshake.
        const implicitDsh =
            isDsh(m.island) &&
            (m.island.residents
                ? residentRole(m.island, parseMemberKey(m.id).character)?.model === ''
                : !m.model && !m.island.model);
        const model = implicitDsh ? undefined : row.model || undefined;
        const sessionModel = row.model || undefined;
        let s: MemberSession | undefined = history.sessions[m.id];
        if (s && (s.character !== m.character || s.model !== sessionModel)) s = undefined;
        const cwd = chatFolder(this.root);
        const system = systemPrompt(m.name, personaFor(m.character, round.personas), lang);
        const context = files ? attachmentContext(files.files, !!files.images.length && !live.images) : '';
        let resume = history.shortContext || needsRestart(s) ? undefined : s?.session;
        for (;;) {
            const snap = this.deps.snapshot();
            const blocked = this.blocked(round, seat, snap);
            if (blocked) return { notice: blocked };
            const entry = modelEntry(m.island, snap.models?.[m.island.id], model);
            const efforts = entry && modelEfforts(m.island, entry);
            const effort = history.lowCost ? budgetEffort(efforts) : chatEffort(efforts);
            fs.mkdirSync(cwd, { recursive: true });
            const p = turnPrompt({ g: history, me: m, fresh: !resume, world, chatter, nameOf });
            if (context) p.text += '\n\n' + context;
            check(p.text.length <= 200000, tr('thread.messageIsEmptyOrTooLong'));
            let r: ChatTurn;
            if (m.island.provider === 'codex') {
                r = await this.codexTurn(m.island, { system, model, resume, effort }, cwd, p.text, live);
            } else if (m.island.provider === 'acp') {
                r = await this.acpTurn(m, { system, model, resume }, p.text, live);
            } else {
                const args = chatArgs({ system, model, resume, effort });
                if (history.shortContext) args.push('--no-session-persistence');
                r = await runChat(m.island, args, cwd, p.text, {
                    resume,
                    live,
                    images: live.images,
                    quota: info => {
                        const current = this.deps.snapshot().settings.islands.find(i => i.id === m.island.id);
                        if (sameCatalog(m.island, current)) this.deps.quota?.(m.island.id, info);
                    },
                });
            }
            if (live.cancel) return { notice: 'failed' };
            if (r.blocked) return { notice: r.blocked };
            if (r.limit || (r.error && !r.error.startsWith('tool:') && limited(r.error)))
                return { notice: 'asleep', limit: true };
            if (r.modelUnavailable)
                return {
                    notice:
                        r.choiceFailure?.code === 'provider.acpEffort'
                            ? 'effortUnavailable'
                            : 'modelUnavailable',
                };
            if (r.error || !r.text.trim()) {
                // Only the original plain chat can retry a lost session. Never resend a file,
                // a denied tool request, or an opt-in single-attempt reply.
                if (resume && !files && !history.lowCost && !r.error?.startsWith('tool:')) {
                    resume = undefined;
                    continue;
                }
                return {
                    notice: r.error === 'image' ? 'image' : 'failed',
                    detail: r.error && (files ? tr('share.failed') : r.error.slice(0, 400)),
                };
            }
            return {
                text: r.text.trim().slice(0, textMax * 4),
                usage: r.usage,
                session: {
                    ...(!history.shortContext && r.session ? { session: r.session } : {}),
                    character: m.character,
                    ...(sessionModel ? { model: sessionModel } : {}),
                    turns: (resume ? s!.turns : 0) + 1,
                    chars: (resume ? s!.chars : 0) + p.text.length + r.text.length,
                    seen: round.independent ? p.seen : seat.seq,
                    pinKey: pinKey(history),
                    worldAt: p.worldAt,
                },
            };
        }
    }
}
