import { Hint, HintBox, Icon, StatusBadge } from './status-badge';
import { Tip } from './tip';
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Api, Snapshot } from '../shared/types';
import { t, tokens, type Lang } from '../shared/i18n';
import { compact, date } from '../shared/i18n/format';
import {
    caps,
    chatMember,
    defaultPersonas,
    familyChoices,
    groupMembers,
    islandMemberChoices,
    maskShare,
    memberKey,
    memberStatus,
    parseMemberKey,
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
import { characters, outfits } from '../shared/island-art';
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
const useSelected = () => useSyncExternalStore(subscribe, () => selected);
const character = (key?: string) => characters.find(c => c.key === key);
// The lounge seats: only the selected group's members (no default members when empty), thinking while typing, dozing while sleepy.
export function lounge(s: Snapshot, v?: GroupView) {
    const busy = new Set(Object.values(v?.typing ?? {})),
        lang = s.settings.language,
        g = v?.groups.find(x => x.id === selected) ?? v?.groups.at(-1),
        list = groupMembers(s.settings.islands, lang, g, v, s.models);
    const seats = list.map((m, n) => {
        const st = memberStatus(m.island, s.quota?.[m.island.id], v?.sleepyPct ?? sleepyDefault);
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
        active.some(m => m.island.id === islandId && m.character === charKey);
    const toggle = (islandId: string, charKey: string, ownKey: string, on: boolean) => {
        const cur = currentKeys(s, v, g),
            canonical = memberKey(islandId, charKey);
        const matches = (k: string) => {
            const p = parseMemberKey(k);
            return p.island === islandId && (p.character ? p.character === charKey : charKey === ownKey);
        };
        const next = on ? [...cur.filter(k => !matches(k)), canonical] : cur.filter(k => !matches(k));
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
                        onChange={e => toggle(i.id, c.key, ownKey, e.target.checked)}
                    />
                    <Avatar character={c} size="sm" />
                    <span>
                        {characterName(lang, c.key) ?? c.key}
                        <small>
                            {model ? t(lang, 'group.familyFrom', { island: i.name, model }) : i.name}
                        </small>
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
    return s.settings.islands
        .filter(chatMember)
        .flatMap(i =>
            familyChoices(i, own.find(o => o.island.id === i.id)?.character.key ?? '', s.models?.[i.id]).map(
                x => ({ i, c: x.character, model: x.model }),
            ),
        );
}
function FamilyPicker({ s, v, api }: { s: Snapshot; v: GroupView; api: Api }) {
    const lang = s.settings.language,
        rows = familyRows(s),
        [error, setError] = useState('');
    if (!rows.length) return <p className="group-family-none">{t(lang, 'group.familyNone')}</p>;
    const toggle = (island: string, key: string, on: boolean) => {
        const now = v.family[island] ?? [],
            next = { ...v.family, [island]: on ? [...new Set([...now, key])] : now.filter(k => k !== key) };
        if (!next[island].length) delete next[island];
        api.group.config({ family: next }).then(
            () => setError(''),
            e => setError(String(e?.message ?? e)),
        );
    };
    return (
        <div className="group-family" data-testid="group-family">
            {rows.map(({ i, c, model }) => (
                <label key={i.id + '/' + c.key}>
                    <input
                        type="checkbox"
                        data-testid={'group-family-' + c.key}
                        checked={!!v.family[i.id]?.includes(c.key)}
                        onChange={e => toggle(i.id, c.key, e.target.checked)}
                    />
                    <Avatar character={c} size="sm" />
                    <span>
                        {characterName(lang, c.key) ?? c.key}
                        <small>{t(lang, 'group.familyFrom', { island: i.name, model })}</small>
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
                        <small>{v.typing[g.id] ? t(lang, 'group.typingShort') : lastLine(g.messages)}</small>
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

export function GroupChat({ s, api, openLife }: { s: Snapshot; api: Api; openLife?: () => void }) {
    const lang = s.settings.language,
        v = useGroups(api),
        current = useSelected();
    // DeepSeek reports no tokens: its reply shows the input it estimated (12/11).
    const cost = (u: ChatUsage) =>
        u.estimated
            ? t(lang, 'usage.estimatedInput', { n: compact(lang, u.input) })
            : tokens(usageTotal(u), compact(lang, usageTotal(u)));
    const g = v?.groups.find(x => x.id === current) ?? v?.groups.at(-1);
    const [draft, setDraft] = useState(''),
        [error, setError] = useState(''),
        [renaming, setRenaming] = useState<string | null>(null);
    const [inviting, setInviting] = useState(false),
        [sharing, setSharing] = useState(false),
        [picked, pick] = useState<Set<string>>(new Set()),
        [mask, setMask] = useState(true),
        [note, setNote] = useState('');
    const log = useRef<HTMLDivElement>(null),
        box = useRef<HTMLTextAreaElement>(null);
    const talkers = v ? groupMembers(s.settings.islands, lang, g, v, s.models) : [],
        nameOf = speakerNameLookup(s.settings.islands, lang, talkers, s.models);
    const typing = g && v?.typing[g.id],
        busy = !!typing;
    const act = (f: () => Promise<unknown>) =>
        f().then(
            () => setError(''),
            e => setError(String(e?.message ?? e)),
        );
    useLayoutEffect(() => {
        const el = log.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [g?.id, g?.messages.length, typing]);
    useEffect(() => {
        setSharing(false);
        pick(new Set());
        setRenaming(null);
        setNote('');
    }, [g?.id]);
    const time = (at: number) => date(lang, at, { hour: '2-digit', minute: '2-digit' });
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
        const next = currentKeys(s, v, g).filter(k => {
            const p = parseMemberKey(k);
            return !(
                p.island === m.island.id &&
                (p.character ? p.character === m.character : m.character === ownKey)
            );
        });
        void act(() => api.group.config({ groupMembers: { [g.id]: next } }));
    };
    const send = () => {
        const text = draft.trim();
        if (!g || !text || busy || !v?.noticeSeen || !talkers.length) return;
        setDraft('');
        act(() => api.group.send(g.id, text)).catch(() => {});
        box.current?.focus();
    };
    const mention = (m: Member) => {
        setDraft(d => (d && !/\s$/.test(d) ? d + ' ' : d) + '@' + m.name + ' ');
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
                    ? { name: t(lang, 'group.you'), text: hide(m.text), mine: true, meta: time(m.at) }
                    : m.kind === 'member'
                      ? {
                            name: nameOf(m.character, m.island),
                            character: character(m.character),
                            text: hide(m.text),
                            mine: false,
                            meta: [cost(m.usage), time(m.at)].join(' · '),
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
                    {openLife && <button onClick={openLife}>{t(lang, 'life.title')}</button>}
                    {g && (
                        <button
                            className="subtle"
                            disabled={busy}
                            onClick={() =>
                                act(async () => {
                                    if (await api.group.remove(g.id)) selectGroup('');
                                })
                            }
                        >
                            {t(lang, 'group.remove')}
                        </button>
                    )}
                </div>
            </header>
            <div className="group-members" aria-label={t(lang, 'group.members')}>
                {talkers.map(m => {
                    const st = memberStatus(m.island, s.quota?.[m.island.id], v.sleepyPct);
                    const state =
                        typing === m.id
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
                                data-state={st.asleep ? 'asleep' : st.sleepy ? 'sleepy' : 'awake'}
                                disabled={!g}
                                title={t(lang, 'group.mention', { name: m.name })}
                                onClick={() => mention(m)}
                            >
                                <Avatar
                                    character={character(m.character)}
                                    size="sm"
                                    anim={typing === m.id ? 'think' : st.sleepy ? 'sleep' : 'idle'}
                                />
                                <span>{m.name}</span>
                                {state && (
                                    <StatusBadge
                                        small
                                        {...(typing === m.id
                                            ? { tone: 'busy' as const }
                                            : { tone: 'hold' as const, icon: 'clock' as const })}
                                        label={state}
                                    />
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
            <div className="group-log" ref={log} data-testid="group-log" aria-live="polite">
                {!g ? (
                    <div className="group-empty">
                        <p>{t(lang, 'group.empty')}</p>
                        <button className="primary" onClick={() => void create()}>
                            {t(lang, 'group.new')}
                        </button>
                    </div>
                ) : !g.messages.length ? (
                    <p className="group-empty">{t(lang, 'group.emptyMessages')}</p>
                ) : (
                    g.messages.map(m => {
                        if (m.kind === 'notice')
                            return (
                                <p
                                    key={m.id}
                                    className="group-line"
                                    role="note"
                                    data-notice={m.notice}
                                    title={m.detail}
                                >
                                    {(m.notice === 'yawn' || m.notice === 'asleep') && <Icon name="clock" />}
                                    {t(lang, 'group.' + m.notice, {
                                        name: nameOf(m.character, m.island),
                                        pct: m.pct ?? 0,
                                    })}
                                </p>
                            );
                        const pinned = g.pins.includes(m.id),
                            total = m.kind === 'member' ? usageTotal(m.usage) : 0;
                        const pickBox = sharing && (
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
                                key={m.id}
                                className={
                                    'group-msg' +
                                    (m.kind === 'user' ? ' mine' : '') +
                                    (pinned ? ' pinned' : '')
                                }
                                data-testid={'group-msg-' + m.kind}
                            >
                                {pickBox}
                                {m.kind === 'member' && (
                                    <Avatar
                                        character={character(m.character)}
                                        label={nameOf(m.character, m.island)}
                                    />
                                )}
                                <div className="group-bubble">
                                    {m.kind === 'member' && <b>{nameOf(m.character, m.island)}</b>}
                                    <Markdown text={m.text} />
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
                                                {m.usage.estimated
                                                    ? cost(m.usage)
                                                    : tokens(total, compact(lang, total))}
                                            </span>
                                        )}
                                        <time>{time(m.at)}</time>
                                        {pinned && <span>{t(lang, 'group.pinned')}</span>}
                                        <button
                                            className="subtle group-pin"
                                            aria-pressed={pinned}
                                            onClick={() => act(() => api.group.pin(g.id, m.id, !pinned))}
                                        >
                                            {t(lang, pinned ? 'group.unpin' : 'group.pin')}
                                        </button>
                                    </small>
                                </div>
                            </div>
                        );
                    })
                )}
            </div>
            {typing && (
                <p className="group-typing" role="status" data-testid="group-typing">
                    {t(lang, 'group.typing', { name: nameOf(undefined, typing) })}
                </p>
            )}
            {error && (
                <p className="group-error" role="alert">
                    {error}
                </p>
            )}
            {note && (
                <p className="group-note" role="status" data-testid="group-saved">
                    {note}
                </p>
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
                    <footer className="group-compose">
                        <textarea
                            ref={box}
                            aria-label={t(lang, 'chat.message')}
                            placeholder={t(lang, 'group.placeholder')}
                            maxLength={textMax}
                            value={draft}
                            onChange={e => setDraft(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    send();
                                }
                            }}
                        />
                        <div className="group-tools">
                            <Tip text={t(lang, 'group.chatterHint')}>
                                <button
                                    disabled={busy || !talkers.length || !v.noticeSeen}
                                    data-testid="group-chatter"
                                    onClick={() => act(() => api.group.chatter(g.id))}
                                >
                                    {t(lang, 'group.chatter')}
                                </button>
                            </Tip>
                            {busy ? (
                                <button className="stop" onClick={() => act(() => api.group.stop(g.id))}>
                                    {t(lang, 'group.stop')}
                                </button>
                            ) : (
                                <button
                                    className="primary"
                                    data-testid="group-send"
                                    disabled={!draft.trim() || !v.noticeSeen || !talkers.length}
                                    onClick={send}
                                >
                                    {t(lang, 'group.send')}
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
