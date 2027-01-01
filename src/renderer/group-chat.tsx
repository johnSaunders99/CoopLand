import { useDiscussion, useDiscussionText } from './attachments';
import { SentImages } from './attachment-pictures';
import { Hint, HintBox, Icon, StatusBadge } from './status-badge';
import { Tip } from './tip';
import React, {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import type { Api, Island, Snapshot } from '../shared/types';
import type { Recipient } from '../shared/attachments';
import { t, tokens, type Lang } from '../shared/i18n';
import { compact, date } from '../shared/i18n/format';
import {
    appendMention,
    caps,
    replyPlan,
    replyWarning,
    textAudience,
    chatMember,
    defaultPersonas,
    familyChoices,
    groupMembers,
    islandMemberChoices,
    maskShare,
    memberKey,
    memberRole,
    seatStatus,
    shortHistory,
    parseMemberKey,
    pickedCharacter,
    sleepyDefault,
    speakerNameLookup,
    textMax,
    usageTotal,
    type ChatMessage,
    type ChatUsage,
    type Group,
    type GroupView,
    type Member,
} from '../shared/group-chat';
import { characters, effectiveModel, isDsh, outfits } from '../shared/island-art';
import { residentRole } from '../shared/residents';
import { modelLabel } from '../shared/model-name';
import { Avatar } from './chat-chrome';
import { characterName } from './islands/names';
import { renderShare } from './group-share';
import { Markdown } from './markdown';
import credits from './assets/island/CREDITS.md?raw';
import './group-chat.css';

// One copy of the group chat for the whole window: read once, then main pushes every change on its own channel.
let view: GroupView | undefined,
    started = false,
    selected = (() => {
        try {
            return localStorage.getItem('group:selected') ?? '';
        } catch {
            return '';
        }
    })();
const listeners = new Set<() => void>(),
    notify = () => listeners.forEach(f => f());
function start(api: Api) {
    if (started) return;
    started = true;
    api.group.watch(v => {
        view = v;
        notify();
    });
    api.group.read().then(
        v => {
            view ??= v;
            notify();
        },
        () => {
            started = false;
        },
    );
}
const subscribe = (f: () => void) => {
    listeners.add(f);
    return () => {
        listeners.delete(f);
    };
};
export function useGroups(api: Api) {
    start(api);
    return useSyncExternalStore(subscribe, () => view);
}
export function selectGroup(id: string) {
    selected = id;
    if (view) view = { ...view };
    try {
        localStorage.setItem('group:selected', id);
    } catch {
        /* private mode */
    }
    notify();
}
export const useSelected = () => useSyncExternalStore(subscribe, () => selected);
const character = (key?: string) => characters.find(c => c.key === key);
// The lounge seats: only the selected group's members (no default members when empty), thinking while typing, dozing while sleepy.
export function lounge(s: Snapshot, v?: GroupView) {
    const busy = new Set(v?.speakers ? Object.values(v.speakers).flat() : Object.values(v?.typing ?? {})),
        lang = s.settings.language,
        g = v?.groups.find(x => x.id === selected) ?? v?.groups.at(-1),
        list = groupMembers(s.settings.islands, lang, g, v, s.models).filter(m => !m.modelUnavailable);
    const seats = list.map((m, n) => {
        const st = seatStatus(s, m.island, v?.sleepyPct ?? sleepyDefault, m.model);
        return {
            island: m.island.id,
            id: m.id,
            character: m.character,
            name: m.name,
            anim: busy.has(m.id) ? 'think' : st.sleepy ? 'sleep' : n % 2 ? 'read' : 'tea',
        };
    });
    return {
        seats,
        status: list.length
            ? t(lang, 'group.roomStatus', { names: list.map(m => m.name).join(', ') })
            : t(lang, 'group.loungeEmpty'),
    };
}
// Current explicit keys for a group; for a legacy group (members undefined), materializes its current resolved ids.
function currentKeys(s: Snapshot, v: GroupView, g: Group): string[] {
    if (g.members !== undefined) return g.members;
    return groupMembers(s.settings.islands, s.settings.language, g, v, s.models).map(m => m.id);
}
function withoutMember(keys: string[], s: Snapshot, i: Island, ownKey: string, character: string) {
    return keys.filter(k => {
        const p = parseMemberKey(k);
        if (p.island !== i.id) return true;
        if (i.residents) return residentRole(i, p.character)?.character !== character;
        return pickedCharacter(i, ownKey, p.character, s.models?.[i.id]) !== character;
    });
}
function memberSource(s: Snapshot, i: Island, model?: string) {
    const rows = s.models?.[i.id];
    const id = model || (isDsh(i) ? effectiveModel(i, rows) : '');
    return id
        ? t(s.settings.language, 'group.familyFrom', {
              island: i.name,
              model: i.residents || isDsh(i) ? modelLabel(id, rows) : id,
          })
        : i.name;
}
function MemberPicker({ s, v, g, api }: { s: Snapshot; v: GroupView; g: Group; api: Api }) {
    const lang = s.settings.language,
        ownList = outfits(s.settings.islands, s.models),
        [error, setError] = useState('');
    const rows = s.settings.islands.filter(chatMember).flatMap(i => {
        const ownKey = ownList.find(o => o.island.id === i.id)?.character.key ?? '';
        return islandMemberChoices(i, ownKey, s.models?.[i.id]).map(x => ({
            i,
            c: x.character,
            model: x.model,
            ownKey,
        }));
    });
    if (!rows.length) return <p className="group-family-none">{t(lang, 'group.pickerEmpty')}</p>;
    const active = groupMembers(s.settings.islands, lang, g, v, s.models);
    const isIn = (islandId: string, charKey: string) =>
        active.some(
            m =>
                m.island.id === islandId &&
                m.character === charKey &&
                (!m.island.residents || residentRole(m.island, parseMemberKey(m.id).character)),
        );
    const toggle = (i: Island, charKey: string, ownKey: string, on: boolean) => {
        const cur = withoutMember(currentKeys(s, v, g), s, i, ownKey, charKey);
        const next = on ? [...cur, memberKey(i.id, memberRole(i, charKey))] : cur;
        api.group.config({ groupMembers: { [g.id]: next } }).then(
            () => setError(''),
            e => setError(String(e?.message ?? e)),
        );
    };
    return (
        <div className="group-family" data-testid="group-family">
            <small style={{ flexBasis: '100%' }}>{t(lang, 'group.pickerHint')}</small>
            {rows.map(({ i, c, model, ownKey }) => (
                <label key={i.id + '/' + c.key}>
                    <input
                        type="checkbox"
                        data-testid={'group-family-' + c.key}
                        checked={isIn(i.id, c.key)}
                        disabled={!!v.rounds?.[g.id] || !!v.typing[g.id]}
                        onChange={e => toggle(i, c.key, ownKey, e.target.checked)}
                    />
                    <Avatar character={c} size="sm" />
                    <span>
                        {characterName(lang, c.key) ?? c.key}
                        <small title={model}>{memberSource(s, i, model)}</small>
                    </span>
                </label>
            ))}
            {error && (
                <Hint tone="error" role="alert">
                    {error}
                </Hint>
            )}
        </div>
    );
}
// Family members an island can bring: its family minus the island's own character, each with a model to run on.
function familyRows(s: Snapshot) {
    const own = outfits(s.settings.islands, s.models);
    return s.settings.islands.filter(chatMember).flatMap(i => {
        const ownKey = own.find(o => o.island.id === i.id)?.character.key ?? '';
        return familyChoices(i, ownKey, s.models?.[i.id]).map(x => ({
            i,
            c: x.character,
            model: x.model,
            ownKey,
        }));
    });
}
function FamilyPicker({ s, v, api }: { s: Snapshot; v: GroupView; api: Api }) {
    const lang = s.settings.language,
        rows = familyRows(s),
        [error, setError] = useState('');
    if (!rows.length) return <p className="group-family-none">{t(lang, 'group.familyNone')}</p>;
    const matches = (i: Island, own: string, key: string) => (role: string) =>
        pickedCharacter(i, own, role, s.models?.[i.id]) === key;
    const toggle = (i: Island, own: string, key: string, on: boolean) => {
        const now = v.family[i.id] ?? [];
        const rest = now.filter(k => !matches(i, own, key)(k));
        const next = { ...v.family, [i.id]: on ? [...rest, memberRole(i, key)] : rest };
        if (!next[i.id].length) delete next[i.id];
        api.group.config({ family: next }).then(
            () => setError(''),
            e => setError(String(e?.message ?? e)),
        );
    };
    return (
        <div className="group-family" data-testid="group-family">
            {rows.map(({ i, c, model, ownKey }) => (
                <label key={i.id + '/' + c.key}>
                    <input
                        type="checkbox"
                        data-testid={'group-family-' + c.key}
                        checked={!!v.family[i.id]?.some(matches(i, ownKey, c.key))}
                        onChange={e => toggle(i, ownKey, c.key, e.target.checked)}
                    />
                    <Avatar character={c} size="sm" />
                    <span>
                        {characterName(lang, c.key) ?? c.key}
                        <small title={model}>{memberSource(s, i, model)}</small>
                    </span>
                </label>
            ))}
            {error && (
                <Hint tone="error" role="alert">
                    {error}
                </Hint>
            )}
        </div>
    );
}

// AGENT mode: the groups under the conversations in the sidebar.
export function GroupNav({
    api,
    lang,
    open,
    active,
}: {
    api: Api;
    lang: Lang;
    open: () => void;
    active: boolean;
}) {
    const v = useGroups(api),
        current = useSelected();
    const create = async () => {
        const id = await api.group.create({
            title: t(lang, 'group.newTitle', { n: (v?.groups.length ?? 0) + 1 }),
            members: [],
        });
        selectGroup(id);
        open();
    };
    // The AGENT sidebar has no row to spare (visible-work needs three conversations in view at 1280×800): the list shows
    // once a group exists; the first one is made on the group page, reached from the life island.
    if (!v?.groups.length) return null;
    return (
        <div className="group-nav" data-testid="group-nav">
            <div className="cap">
                {t(lang, 'group.groups')}
                <button
                    className="subtle"
                    aria-label={t(lang, 'group.new')}
                    title={t(lang, 'group.new')}
                    onClick={() => void create()}
                >
                    +
                </button>
            </div>
            {v?.groups.map(g => (
                <button
                    key={g.id}
                    data-testid="group-nav-item"
                    className={'thread' + (active && g.id === current ? ' selected' : '')}
                    onClick={() => {
                        selectGroup(g.id);
                        open();
                    }}
                >
                    <b aria-hidden="true">#</b>
                    <span>
                        {g.title}
                        <small>
                            {v.typing[g.id]
                                ? t(lang, 'group.typingShort')
                                : v.rounds?.[g.id]
                                  ? t(lang, 'plan.queued')
                                  : lastLine(g.messages)}
                        </small>
                    </span>
                </button>
            ))}
        </div>
    );
}
const lastLine = (ms: ChatMessage[]) => {
    for (let n = ms.length - 1; n >= 0; n--) {
        const m = ms[n];
        if (m.kind !== 'notice') return m.text.slice(0, 40);
    }
    return '';
};

function ReplySettings({ g, lang, api, close }: { g: Group; lang: Lang; api: Api; close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [shortContext, setShort] = useState(!!g.shortContext);
    const [lowCost, setLow] = useState(!!g.lowCost);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useLayoutEffect(() => {
        const node = dialog.current!;
        node.showModal();
        return () => node.close();
    }, []);
    const save = async () => {
        setBusy(true);
        try {
            await api.group.config({ replyOptions: { id: g.id, shortContext, lowCost } });
            close();
        } catch (e) {
            setError(String(e instanceof Error ? e.message : e));
            setBusy(false);
        }
    };
    return (
        <dialog
            ref={dialog}
            className="m4dialog group-options"
            aria-labelledby="group-options-title"
            onCancel={e => {
                e.preventDefault();
                if (!busy) close();
            }}
        >
            <h2 id="group-options-title">
                {t(lang, 'group.replyOptions')} · {g.title}
            </h2>
            <p>{t(lang, 'group.replyHint')}</p>
            <label>
                <input
                    data-testid="group-short-context"
                    type="checkbox"
                    checked={shortContext}
                    disabled={busy}
                    onChange={e => setShort(e.target.checked)}
                />
                <span>
                    <b>{t(lang, 'group.shortContext')}</b>
                    <small>{t(lang, 'group.shortHint', shortHistory)}</small>
                </span>
            </label>
            <label>
                <input
                    data-testid="group-low-cost"
                    type="checkbox"
                    checked={lowCost}
                    disabled={busy}
                    onChange={e => setLow(e.target.checked)}
                />
                <span>
                    <b>{t(lang, 'group.lowCost')}</b>
                    <small>{t(lang, 'group.lowHint')}</small>
                </span>
            </label>
            {error && (
                <Hint tone="error" role="alert">
                    {error}
                </Hint>
            )}
            <div className="group-tools">
                <button disabled={busy} onClick={close}>
                    {t(lang, 'tray.cancel')}
                </button>
                <button
                    className="primary"
                    data-testid="group-options-save"
                    disabled={busy}
                    onClick={() => void save()}
                >
                    {t(lang, 'chat.save')}
                </button>
            </div>
        </dialog>
    );
}

const time = (lang: Lang, at: number) => date(lang, at, { hour: '2-digit', minute: '2-digit' });
const cost = (lang: Lang, u: ChatUsage) =>
    u.estimated
        ? t(lang, 'usage.estimatedInput', { n: compact(lang, u.input) })
        : tokens(usageTotal(u), compact(lang, usageTotal(u)));

type Act = (f: () => Promise<unknown>) => Promise<void>;
type BubbleProps = {
    m: Exclude<ChatMessage, { kind: 'notice' }>;
    group: string;
    lang: Lang;
    api: Api;
    name: string;
    pinned: boolean;
    picked?: Set<string>;
    pick: (ids: Set<string>) => void;
    act: Act;
};
// Messages are append-only. IPC clones the whole log on each completion, but a
// finished message's content, attachments and usage never change under its ID.
const Bubble = React.memo(
    function Bubble({ m, group, lang, api, name, pinned, picked, pick, act }: BubbleProps) {
        const pickBox = picked && (
            <input
                type="checkbox"
                className="group-pick"
                aria-label={t(lang, 'group.select')}
                checked={picked.has(m.id)}
                onChange={e => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(m.id);
                    else next.delete(m.id);
                    pick(next);
                }}
            />
        );
        return (
            <div
                className={'group-msg' + (m.kind === 'user' ? ' mine' : '') + (pinned ? ' pinned' : '')}
                data-testid={'group-msg-' + m.kind}
            >
                {pickBox}
                {m.kind === 'member' && <Avatar character={character(m.character)} label={name} />}
                <div className="group-bubble">
                    {m.kind === 'member' && <b>{name}</b>}
                    <Markdown text={m.text} />
                    {m.kind === 'user' && m.images && (
                        <SentImages group thread={group} turn={m.id} names={m.images} />
                    )}
                    {m.kind === 'user' && m.files && <small>{m.files.join(t(lang, 'punct.list'))}</small>}
                    <small>
                        {m.kind === 'member' && (
                            <span
                                className="group-cost"
                                data-testid="group-cost"
                                data-estimated={m.usage.estimated ? 'true' : undefined}
                                title={
                                    m.usage.estimated
                                        ? t(lang, 'usage.estimatedHint')
                                        : t(lang, 'group.tokenDetail', {
                                              input: compact(lang, m.usage.input),
                                              cacheRead: compact(lang, m.usage.cacheRead),
                                              cacheWrite: compact(lang, m.usage.cacheWrite),
                                              output: compact(lang, m.usage.output),
                                          })
                                }
                            >
                                {cost(lang, m.usage)}
                            </span>
                        )}
                        <time>{time(lang, m.at)}</time>
                        {pinned && <span>{t(lang, 'group.pinned')}</span>}
                        <button
                            className="subtle group-pin"
                            aria-pressed={pinned}
                            onClick={() => act(() => api.group.pin(group, m.id, !pinned))}
                        >
                            {t(lang, pinned ? 'group.unpin' : 'group.pin')}
                        </button>
                    </small>
                </div>
            </div>
        );
    },
    (a, b) =>
        a.m.id === b.m.id &&
        a.group === b.group &&
        a.lang === b.lang &&
        a.api === b.api &&
        a.name === b.name &&
        a.pinned === b.pinned &&
        a.picked === b.picked &&
        a.pick === b.pick &&
        a.act === b.act,
);

// The discussion draft changes on every keystroke. Do not rebuild a whole transcript (including
// localized times, token details and Markdown) for those edits.
const GroupTimeline = React.memo(function GroupTimeline({
    g,
    v,
    lang,
    api,
    nameOf,
    sharing,
    picked,
    pick,
    act,
}: {
    g: Group;
    v: GroupView;
    lang: Lang;
    api: Api;
    nameOf: ReturnType<typeof speakerNameLookup>;
    sharing: boolean;
    picked: Set<string>;
    pick: (ids: Set<string>) => void;
    act: Act;
}) {
    const round = v.rounds?.[g.id];
    const pins = new Set(g.pins);
    const timeline = round ? [...g.messages, ...round.pending].sort((a, b) => a.seq - b.seq) : g.messages;
    const log = useRef<HTMLDivElement>(null);
    const follow = useRef(true);
    useLayoutEffect(() => {
        const el = log.current!;
        const resize = new ResizeObserver(() => {
            if (follow.current) el.scrollTop = el.scrollHeight;
        });
        resize.observe(el);
        return () => resize.disconnect();
    }, []);
    useLayoutEffect(() => {
        follow.current = true;
    }, [g.id, g.seq]);
    useLayoutEffect(() => {
        const el = log.current;
        if (el && follow.current) el.scrollTop = el.scrollHeight;
    }, [g.id, g.seq, g.messages.length, round?.pending.length]);
    return (
        <div
            className="group-log"
            ref={log}
            data-testid="group-log"
            aria-live="polite"
            onScroll={e => {
                const el = e.currentTarget;
                follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
            }}
        >
            {!timeline.length ? (
                <p className="group-empty">{t(lang, 'group.emptyMessages')}</p>
            ) : (
                timeline.map(m => {
                    if (!('kind' in m)) {
                        const active = v.speakers?.[g.id]?.includes(m.member);
                        return (
                            <div
                                key={'pending:' + m.seq}
                                className="group-pending"
                                data-testid="group-pending"
                                data-active={!!active}
                            >
                                <Avatar
                                    character={character(m.character)}
                                    size="sm"
                                    anim={active ? 'think' : 'idle'}
                                />
                                <b>{m.name}</b>
                                <span>{t(lang, active ? 'group.typingShort' : 'plan.queued')}</span>
                                <button
                                    className="subtle"
                                    data-testid="group-stop-seat"
                                    aria-label={t(lang, 'group.stopSeat', { name: m.name })}
                                    onClick={() =>
                                        act(() =>
                                            api.group.stop({ id: g.id, round: round!.id, member: m.member }),
                                        )
                                    }
                                >
                                    <Icon name="stop" /> {t(lang, 'group.stop')}
                                </button>
                            </div>
                        );
                    }
                    if (m.kind === 'notice')
                        return (
                            <p
                                key={m.id}
                                className="group-line"
                                role="note"
                                data-notice={m.notice}
                                title={m.detail}
                            >
                                {(m.notice === 'yawn' || m.notice === 'asleep' || m.notice === 'resting') && (
                                    <Icon name="clock" />
                                )}
                                {t(lang, 'group.' + m.notice, {
                                    name: nameOf(m.character, m.island),
                                    pct: m.pct ?? 0,
                                })}
                            </p>
                        );
                    return (
                        <Bubble
                            key={m.id}
                            m={m}
                            lang={lang}
                            group={g.id}
                            api={api}
                            name={m.kind === 'member' ? nameOf(m.character, m.island) : ''}
                            pinned={pins.has(m.id)}
                            picked={sharing ? picked : undefined}
                            pick={pick}
                            act={act}
                        />
                    );
                })
            )}
        </div>
    );
});

function RecipientReview({
    lang,
    group,
    rows,
    pictures,
    cancel,
    send,
}: {
    lang: Lang;
    group: string;
    rows: Recipient[];
    pictures: boolean;
    cancel: () => void;
    send: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    useLayoutEffect(() => {
        const node = dialog.current!;
        node.showModal();
        return () => node.close();
    }, []);
    return (
        <dialog
            ref={dialog}
            className="m4dialog group-options group-review"
            aria-labelledby="group-review-title"
            onCancel={cancel}
        >
            <h2 id="group-review-title">
                {t(lang, 'group.recipients', { n: rows.length })} · {group}
            </h2>
            <ol>
                {rows.map(row => (
                    <li key={row.key}>
                        <bdi>{row.name}</bdi>
                        <code dir="ltr">{row.model || t(lang, 'chat.defaultModel')}</code>
                        {pictures && (
                            <small>
                                {t(
                                    lang,
                                    row.images === false
                                        ? 'share.noImage'
                                        : row.images
                                          ? 'attach.images'
                                          : 'share.checkImage',
                                )}
                            </small>
                        )}
                    </li>
                ))}
            </ol>
            <p>{t(lang, 'group.notice1')}</p>
            <div className="group-tools">
                <button data-testid="group-review-cancel" onClick={cancel}>
                    {t(lang, 'tray.cancel')}
                </button>
                <button className="primary" data-testid="group-confirm-send" onClick={send}>
                    {t(lang, 'group.send')}
                </button>
            </div>
        </dialog>
    );
}

export function GroupChat({
    s,
    api,
    openLife,
    openTown,
}: {
    s: Snapshot;
    api: Api;
    openLife?: () => void;
    openTown?: () => void;
}) {
    const lang = s.settings.language,
        v = useGroups(api),
        current = useSelected();
    const g = v?.groups.find(x => x.id === current) ?? v?.groups.at(-1);
    const key = 'group:' + (g?.id ?? '');
    const draft = useDiscussionText(key);
    const [sending, setSending] = useState<string>(),
        [review, setReview] = useState<string>(),
        [error, setError] = useState(''),
        [renaming, setRenaming] = useState<string | null>(null);
    const [inviting, setInviting] = useState(false),
        [options, setOptions] = useState<string>(),
        [sharing, setSharing] = useState(false),
        [picked, pick] = useState<Set<string>>(new Set()),
        [mask, setMask] = useState(true),
        [note, setNote] = useState('');
    const box = useRef<HTMLTextAreaElement>(null);
    const talkers = useMemo(
        () => (v ? groupMembers(s.settings.islands, lang, g, v, s.models) : []),
        [s.settings.islands, lang, g, v, s.models],
    );
    const nameOf = useMemo(
        () => speakerNameLookup(s.settings.islands, lang, talkers, s.models),
        [s.settings.islands, lang, talkers, s.models],
    );
    const text = draft.trim() || t(lang, 'share.inspect');
    const plan = g && v ? replyPlan(s, g, text, talkers, v.sleepyPct) : undefined;
    const rows = plan?.recipients ?? [];
    const files = useDiscussion(key, rows);
    const warning = plan && (draft.trim() || files.attachments) ? replyWarning(lang, plan) : '';
    const delivery = files.attachments ? files.confirmedFiles : textAudience(rows);
    const signature = JSON.stringify([text, typeof delivery === 'string' ? delivery : delivery?.confirm]);
    const round = g && v?.rounds?.[g.id],
        typing = g && v?.typing[g.id],
        speakers = (g && v?.speakers?.[g.id]) || (typing ? [typing] : []),
        busy = !!(round || speakers.length);
    const currentGroup = useRef(key);
    currentGroup.current = key;
    const act = useCallback(
        async (f: () => Promise<unknown>) => {
            // A stop can finish just after a partial attachment receipt. Don't erase that
            // warning when acknowledging the stop (or another concurrent action).
            setError('');
            try {
                await f();
            } catch (e) {
                if (currentGroup.current === key) setError(String(e instanceof Error ? e.message : e));
            }
        },
        [key],
    );
    useEffect(() => {
        setSharing(false);
        pick(new Set());
        setRenaming(null);
        setOptions(undefined);
        setError('');
        setNote('');
    }, [g?.id]);
    const create = () =>
        act(async () => {
            selectGroup(
                await api.group.create({
                    title: t(lang, 'group.newTitle', { n: (v?.groups.length ?? 0) + 1 }),
                    members: [],
                }),
            );
            setInviting(true);
        });
    const removeMember = (m: Member) => {
        if (!g || !v) return;
        const ownKey = outfits(s.settings.islands, s.models).find(o => o.island.id === m.island.id)?.character
            .key;
        const keys = currentKeys(s, v, g);
        const next =
            m.island.residents && !residentRole(m.island, parseMemberKey(m.id).character)
                ? keys.filter(k => k !== m.id)
                : withoutMember(keys, s, m.island, ownKey ?? '', m.character);
        void act(() => api.group.config({ groupMembers: { [g.id]: next } }));
    };
    const canSend =
        sending !== key &&
        !busy &&
        !!v?.noticeSeen &&
        !!rows.length &&
        !!delivery &&
        files.ready &&
        !!(draft.trim() || files.attachments);
    const reviewing = review !== undefined && review === signature && canSend;
    useEffect(() => {
        if (review !== undefined && !reviewing) {
            setReview(undefined);
            if (!warning) setError(t(lang, 'group.reviewChanged'));
        }
    }, [review, reviewing, lang, warning]);
    const preview = () => {
        if (!canSend) return;
        setError('');
        setReview(signature);
    };
    const send = () => {
        if (!g || !reviewing || !delivery) return;
        setReview(undefined);
        setSending(key);
        files.clear();
        void act(async () => {
            try {
                const ok = await api.group.send(g.id, text, delivery);
                if (ok === false) throw Error(t(lang, 'share.failed'));
            } catch (e) {
                files.restore();
                throw e;
            }
        }).finally(() => setSending(prev => (prev === key ? undefined : prev)));
        box.current?.focus();
    };
    const mention = (m: Member) => {
        const next = appendMention(draft, m);
        if (next.length > textMax) setError(t(lang, 'thread.messageIsEmptyOrTooLong'));
        else files.write(next);
        box.current?.focus();
    };
    const share = async () => {
        if (!g) return;
        const projects = s.state.projects.map(p => ({ name: p.name, path: p.path })),
            hide = (x: string) =>
                mask
                    ? maskShare(x, {
                          projects,
                          path: t(lang, 'group.maskedPath'),
                          project: t(lang, 'group.maskedProject'),
                      })
                    : x;
        const rows = g.messages
            .filter(m => picked.has(m.id) && m.kind !== 'notice')
            .map(m =>
                m.kind === 'user'
                    ? { name: t(lang, 'group.you'), text: hide(m.text), mine: true, meta: time(lang, m.at) }
                    : m.kind === 'member'
                      ? {
                            name: nameOf(m.character, m.island),
                            character: character(m.character),
                            text: hide(m.text),
                            mine: false,
                            meta: [cost(lang, m.usage), time(lang, m.at)].join(' · '),
                        }
                      : null,
            )
            .filter(<T,>(x: T | null): x is T => !!x);
        const quote = credits
                .split(/\r?\n/)
                .filter(l => l.startsWith('> ') && l.length > 2)
                .map(l => l.slice(2)),
            source = /\[([^\]]+)\]\((https:\/\/[^)]+)\)/.exec(credits);
        // The attribution line from CREDITS.md, as written there (Chinese for zh, English otherwise), and its source.
        const credit = [
            quote[lang.startsWith('zh') ? 0 : quote.length - 1] ?? '',
            source ? `${source[2].replace(/^https:\/\//, '')} · MIT` : '',
        ].filter(Boolean);
        const png = await renderShare({
            title: t(lang, 'group.shareTitle', { title: hide(g.title) }),
            subtitle: date(lang, Date.now(), { year: 'numeric', month: '2-digit', day: '2-digit' }),
            rows,
            credit,
        });
        const file = await api.group.savePng(png, g.title);
        if (file) {
            setNote(t(lang, 'group.saved', { path: file }));
            setSharing(false);
            pick(new Set());
        }
    };
    if (!v)
        return (
            <section className="group-chat" data-testid="group-chat">
                <p role="status">{t(lang, 'checkpoint.loading')}</p>
            </section>
        );
    return (
        <section className="group-chat" data-testid="group-chat" aria-label={t(lang, 'group.title')}>
            <header className="group-head">
                {renaming !== null && g ? (
                    <form
                        className="group-rename"
                        onSubmit={e => {
                            e.preventDefault();
                            if (renaming.trim())
                                act(() => api.group.rename(g.id, renaming.trim())).then(() =>
                                    setRenaming(null),
                                );
                        }}
                    >
                        <input
                            aria-label={t(lang, 'group.titleLabel')}
                            maxLength={60}
                            autoFocus
                            value={renaming}
                            onChange={e => setRenaming(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Escape') setRenaming(null);
                            }}
                        />
                        <button className="primary" disabled={!renaming.trim()}>
                            {t(lang, 'group.rename')}
                        </button>
                    </form>
                ) : (
                    <label>
                        {t(lang, 'group.groups')}
                        <select
                            data-testid="group-select"
                            value={g?.id ?? ''}
                            onChange={e => selectGroup(e.target.value)}
                        >
                            {!g && <option value="">—</option>}
                            {v.groups.map(x => (
                                <option key={x.id} value={x.id}>
                                    {x.title}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <div className="group-tools">
                    <button data-testid="group-new" onClick={() => void create()}>
                        {t(lang, 'group.new')}
                    </button>
                    {g && renaming === null && (
                        <button onClick={() => setRenaming(g.title)}>{t(lang, 'group.rename')}</button>
                    )}
                    {g && (
                        <button
                            data-testid="group-share"
                            aria-pressed={sharing}
                            onClick={() => {
                                setSharing(!sharing);
                                pick(new Set());
                                setNote('');
                            }}
                        >
                            {t(lang, 'group.share')}
                        </button>
                    )}
                    {openTown && (
                        <button data-testid="open-town" onClick={openTown}>
                            {t(lang, 'town.title')}
                        </button>
                    )}
                    {openLife && <button onClick={openLife}>{t(lang, 'life.title')}</button>}
                    {g && (
                        <button
                            className="subtle"
                            disabled={busy}
                            onClick={() =>
                                act(async () => {
                                    if (await api.group.remove(g.id)) {
                                        files.discard();
                                        selectGroup('');
                                    }
                                })
                            }
                        >
                            {t(lang, 'group.remove')}
                        </button>
                    )}
                </div>
            </header>
            <div className="group-roster">
                <div className="group-members" aria-label={t(lang, 'group.members')}>
                    {talkers.map(m => {
                        const st = seatStatus(s, m.island, v.sleepyPct, m.model);
                        const state = speakers.includes(m.id)
                            ? t(lang, 'group.typingShort')
                            : st.asleep
                              ? t(lang, 'group.asleepState')
                              : st.sleepy
                                ? t(lang, 'group.sleepy', { pct: st.pct })
                                : '';
                        return (
                            <span key={m.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                                <button
                                    className="group-member"
                                    data-testid={'group-member-' + m.character}
                                    data-state={
                                        m.modelUnavailable
                                            ? 'unavailable'
                                            : st.asleep
                                              ? 'asleep'
                                              : st.sleepy
                                                ? 'sleepy'
                                                : 'awake'
                                    }
                                    disabled={!g}
                                    title={t(
                                        lang,
                                        m.modelUnavailable ? 'group.modelUnavailable' : 'group.mention',
                                        { name: m.name },
                                    )}
                                    onClick={() => mention(m)}
                                >
                                    <Avatar
                                        character={character(m.character)}
                                        size="sm"
                                        anim={
                                            speakers.includes(m.id) ? 'think' : st.sleepy ? 'sleep' : 'idle'
                                        }
                                    />
                                    <span>{m.name}</span>
                                    {m.modelUnavailable ? (
                                        <StatusBadge small tone="error" label={t(lang, 'chat.expired')} />
                                    ) : (
                                        state && (
                                            <StatusBadge
                                                small
                                                {...(speakers.includes(m.id)
                                                    ? { tone: 'busy' as const }
                                                    : { tone: 'hold' as const, icon: 'clock' as const })}
                                                label={state}
                                            />
                                        )
                                    )}
                                </button>
                                <button
                                    className="subtle"
                                    data-testid={'group-member-remove-' + m.character}
                                    aria-label={t(lang, 'group.removeMember', { name: m.name })}
                                    title={t(lang, 'group.removeMember', { name: m.name })}
                                    disabled={busy}
                                    style={{ padding: '0 5px', borderRadius: 999, lineHeight: 1.4 }}
                                    onClick={() => removeMember(m)}
                                >
                                    ×
                                </button>
                            </span>
                        );
                    })}
                    {g && !talkers.length && (
                        <span
                            className="group-family-none"
                            data-testid="group-empty-members"
                            style={{ padding: '4px 4px' }}
                        >
                            {t(lang, 'group.emptyMembers')}
                        </span>
                    )}
                    {g && (
                        <Tip text={t(lang, 'group.pickerHint')}>
                            <button
                                className="group-member group-family-add"
                                data-testid="group-family-add"
                                aria-expanded={inviting}
                                onClick={() => setInviting(!inviting)}
                            >
                                + {t(lang, 'group.addMembers')}
                            </button>
                        </Tip>
                    )}
                </div>
                {inviting && g && <MemberPicker s={s} v={v} g={g} api={api} />}
            </div>
            {!v.noticeSeen && (
                <HintBox className="group-notice" data-testid="group-notice">
                    <strong>{t(lang, 'group.noticeTitle')}</strong>
                    <ul>
                        <li>{t(lang, 'group.notice1')}</li>
                        <li>{t(lang, 'group.notice2')}</li>
                        <li>{t(lang, 'group.notice3')}</li>
                    </ul>
                    <button className="primary" onClick={() => act(() => api.group.seen())}>
                        {t(lang, 'group.noticeOk')}
                    </button>
                </HintBox>
            )}
            {g ? (
                <GroupTimeline {...{ g, v, lang, api, nameOf, sharing, picked, pick, act }} />
            ) : (
                <div className="group-log" data-testid="group-log">
                    <div className="group-empty">
                        <p>{t(lang, 'group.empty')}</p>
                        <button className="primary" onClick={() => void create()}>
                            {t(lang, 'group.new')}
                        </button>
                    </div>
                </div>
            )}
            {busy && (
                <p className="group-typing" role="status" data-testid="group-typing">
                    {round
                        ? t(lang, 'group.progress', {
                              active: speakers.length,
                              queued: round.pending.length - speakers.length,
                          })
                        : t(lang, 'group.typing', {
                              name: speakers.map(id => nameOf(undefined, id)).join(t(lang, 'punct.list')),
                          })}
                </p>
            )}
            {(v.unsaved || error) && (
                <p className="group-error" role="alert">
                    {[v.unsaved && t(lang, 'group.unsaved'), error].filter(Boolean).join(' ')}
                </p>
            )}
            {note && (
                <p className="group-note" role="status" data-testid="group-saved">
                    {note}
                </p>
            )}
            {g && options === g.id && (
                <ReplySettings g={g} lang={lang} api={api} close={() => setOptions(undefined)} />
            )}
            {g && reviewing && (
                <RecipientReview
                    lang={lang}
                    group={g.title}
                    rows={rows}
                    pictures={!!files.attachments?.images.length}
                    cancel={() => setReview(undefined)}
                    send={send}
                />
            )}
            {g &&
                (sharing ? (
                    <div className="group-share-bar" data-testid="group-share-bar">
                        <small>{t(lang, 'group.shareHint')}</small>
                        <label>
                            <input type="checkbox" checked={mask} onChange={e => setMask(e.target.checked)} />
                            {t(lang, 'group.mask')}
                        </label>
                        <div className="group-tools">
                            <button
                                onClick={() => {
                                    setSharing(false);
                                    pick(new Set());
                                }}
                            >
                                {t(lang, 'tray.cancel')}
                            </button>
                            <button
                                className="primary"
                                data-testid="group-save-png"
                                disabled={!picked.size}
                                onClick={() => act(share)}
                            >
                                {t(lang, 'group.savePng')}
                            </button>
                        </div>
                    </div>
                ) : (
                    <footer className="group-compose" {...files.events}>
                        <textarea
                            ref={box}
                            aria-label={t(lang, 'chat.message')}
                            aria-describedby={warning ? 'group-mention-warning' : undefined}
                            placeholder={t(lang, busy ? 'group.draftHint' : 'group.placeholder')}
                            maxLength={textMax}
                            value={draft}
                            onChange={e => files.write(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    if (!e.repeat) preview();
                                }
                            }}
                        />
                        {warning && (
                            <div className="group-warning" role="alert" id="group-mention-warning">
                                {warning}
                            </div>
                        )}
                        {files.tray()}
                        <button
                            data-testid="group-reply-options"
                            className="group-mode"
                            data-on={!!(g.lowCost || g.shortContext)}
                            aria-haspopup="dialog"
                            title={t(lang, 'group.replyOptions')}
                            onClick={() => setOptions(g.id)}
                        >
                            {[
                                g.shortContext && t(lang, 'group.shortContext'),
                                g.lowCost && t(lang, 'group.lowCost'),
                            ]
                                .filter(Boolean)
                                .join(' · ') || t(lang, 'group.replyOptions')}
                        </button>
                        <div className="group-tools">
                            <Tip text={t(lang, 'group.chatterHint')}>
                                <button
                                    className="group-chatter"
                                    disabled={busy || sending === key || !talkers.length || !v.noticeSeen}
                                    data-testid="group-chatter"
                                    onClick={() => act(() => api.group.chatter(g.id))}
                                >
                                    {t(lang, 'group.chatter')}
                                </button>
                            </Tip>
                            {busy ? (
                                <button
                                    className="stop"
                                    data-testid="group-stop"
                                    onClick={() =>
                                        act(() =>
                                            api.group.stop(
                                                round ? { id: g.id, round: round.id, member: null } : g.id,
                                            ),
                                        )
                                    }
                                >
                                    {t(
                                        lang,
                                        round && round.pending.length > 1 ? 'group.stopAll' : 'group.stop',
                                    )}
                                </button>
                            ) : (
                                <button
                                    className="primary"
                                    data-testid="group-send"
                                    disabled={!canSend}
                                    aria-haspopup="dialog"
                                    onClick={preview}
                                >
                                    {t(lang, 'group.review')}
                                </button>
                            )}
                        </div>
                    </footer>
                ))}
        </section>
    );
}

// Settings › 群聊: the sleepy threshold and the persona cards. Saved at once through the group chat's own IPC.
export function GroupChatSettings({ snapshot, api }: { snapshot: Snapshot; api: Api }) {
    const lang = snapshot.settings.language,
        v = useGroups(api),
        [note, setNote] = useState('');
    const keys = [
        ...new Set([
            ...outfits(snapshot.settings.islands, snapshot.models).map(o => o.character.key),
            ...Object.keys(defaultPersonas),
        ]),
    ];
    const [cards, setCards] = useState<Record<string, string>>({}),
        [pct, setPct] = useState<number | null>(null);
    useEffect(() => {
        if (v) {
            setCards({ ...v.personas });
            setPct(v.sleepyPct);
        }
    }, [!!v]);
    const save = (patch: Parameters<Api['group']['config']>[0]) =>
        api.group.config(patch).then(
            () => setNote(t(lang, 'group.settingsSaved')),
            e => setNote(String(e?.message ?? e)),
        );
    if (!v) return <p role="status">{t(lang, 'checkpoint.loading')}</p>;
    return (
        <section className="group-settings" data-testid="group-settings">
            <h1>{t(lang, 'group.settings')}</h1>
            <p>{t(lang, 'group.settingsNote')}</p>
            <label className="group-threshold">
                {t(lang, 'group.sleepyThreshold')}
                <input
                    type="number"
                    data-testid="group-sleepy"
                    min={1}
                    max={100}
                    value={pct ?? sleepyDefault}
                    onChange={e => setPct(Number(e.target.value))}
                    onBlur={() => {
                        if (pct && Number.isInteger(pct) && pct >= 1 && pct <= 100 && pct !== v.sleepyPct)
                            void save({ sleepyPct: pct });
                    }}
                />
                %
            </label>
            <h2>{t(lang, 'group.family')}</h2>
            <p>{t(lang, 'group.familyHint')}</p>
            <FamilyPicker s={snapshot} v={v} api={api} />
            <h2>{t(lang, 'group.personas')}</h2>
            <p>{t(lang, 'group.personasHint')}</p>
            <div className="group-cards">
                {keys.map(k => {
                    const value = cards[k] ?? '',
                        edited = value.trim() && value !== v.personas[k];
                    return (
                        <label key={k} className="group-card">
                            <span>
                                <Avatar character={character(k)} size="sm" />
                                {characterName(lang, k) ?? k}
                            </span>
                            <textarea
                                rows={4}
                                maxLength={caps.persona}
                                placeholder={t(
                                    lang,
                                    'group.persona.' + (k in defaultPersonas ? k : 'generic'),
                                )}
                                value={value}
                                onChange={e => setCards({ ...cards, [k]: e.target.value })}
                                onBlur={() => {
                                    if (edited || (!value.trim() && v.personas[k]))
                                        void save({ personas: { ...v.personas, ...cards, [k]: value } });
                                }}
                            />
                            {v.personas[k] && (
                                <button
                                    className="subtle"
                                    onClick={() => {
                                        const next = { ...cards, [k]: '' };
                                        setCards(next);
                                        void save({ personas: { ...v.personas, [k]: '' } });
                                    }}
                                >
                                    {t(lang, 'group.personaReset')}
                                </button>
                            )}
                        </label>
                    );
                })}
            </div>
            <p role="status">{note}</p>
        </section>
    );
}
