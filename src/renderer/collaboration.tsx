import React, { useState } from 'react';
import { tr, say, type Msg } from '../shared/i18n';
import {
    collabDefaults,
    workRecipients,
    workerAccessLabel,
    supportsReadonly,
    workerModelMissing,
} from '../shared/collab';
import { modelLabel } from '../shared/model-name';
import type { Thread, Permission, Settings, Snapshot } from '../shared/types';
import { Avatar, turnCharacter } from './chat-chrome';
import { useDiscussion } from './attachments';
import { audience } from '../shared/attachments';
import {
    assignmentRounds,
    currentDecision,
    revisionLimit,
    type CollaborationDraft,
    type CheckMode,
    type Task,
} from '../shared/tasks';
import {
    canTransfer,
    councilCitations,
    councilLines,
    councilOptions,
    sameCitations,
    proposal,
    type CouncilHandoff,
} from '../shared/council';
import { effectiveModel } from '../shared/island-art';

export function navigateChoices(event: React.KeyboardEvent<HTMLDivElement>) {
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
            'button[role=radio]:enabled,button[role=tab]:enabled',
        ),
    );
    const i = items.indexOf(event.target as HTMLButtonElement);
    if (i < 0) return;
    event.preventDefault();
    const next =
        event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : (i + items.length + (keys.indexOf(event.key) < 2 ? 1 : -1)) % items.length;
    items[next].focus();
    items[next].click();
}

// Use the structured local message, never split translated prompt text at punctuation.
export function DelegationSummary({
    s,
    reason,
    route,
    id,
    floating = false,
}: {
    s: Snapshot;
    reason: Msg;
    route: string;
    id: string;
    floating?: boolean;
}) {
    const lang = s.settings.language;
    const args = reason.args ?? {};
    const row = s.delegationQueue?.find(r => r.id === id);
    const label = (key: string) => {
        const value = args[key];
        return typeof value === 'object' && value ? say(lang, value) : String(value ?? '');
    };
    const high =
        row?.options.permission === 'full' ||
        (typeof args.access === 'object' &&
            !!args.access &&
            ['chat.fullAccess', 'models.turbo'].includes(args.access.code));
    const grant = (
        <b className="decision-access" data-high={high}>
            {label('access')}
        </b>
    );
    const deadline = row?.state === 'awaiting_approval' && (
        <time>{new Date(row.expiresAt).toLocaleTimeString(lang)}</time>
    );
    const model = [label('model'), label('effort')].filter(Boolean).join(' · ');
    const title = label('title');
    if (floating)
        return (
            <>
                {deadline}
                <div className="float-route" title={route}>
                    {route}
                </div>
                <h2 title={title}>{title}</h2>
                <small>
                    {grant} · {model}
                </small>
            </>
        );
    return (
        <>
            <div className="decision-heading">
                <b title={title}>{title}</b>
                {deadline}
            </div>
            <div className="decision-route">
                {route} · {model} {grant}
            </div>
            <details>
                <summary>{tr('board.details')}</summary>
                <p className="collab-prompt">{label('prompt')}</p>
            </details>
        </>
    );
}

// Legacy route checks remain available to callers; no template can insert or send a prompt.
export function workflowTargets(
    targets: Settings['islands'],
    kind: string,
    access: Permission,
    a = '',
    b = '',
) {
    const reviewA = kind === 'opinion' || kind === 'panel',
        two = kind === 'panel' || kind === 'until';
    const reviewers = targets.filter(supportsReadonly),
        eligible = reviewA || access === 'read' ? reviewers : targets;
    const first = a
        ? eligible.find(i => i.id === a)
        : kind === 'until' && reviewers.length === 1
          ? eligible.find(i => i !== reviewers[0])
          : eligible[0];
    const others = targets.filter(i => i !== first);
    const second = two ? others.find(i => supportsReadonly(i) && (!b || i.id === b)) : undefined;
    const blocked =
        !reviewA && access === 'read'
            ? 'collab.readParent'
            : kind === 'panel' && reviewers.length < 2
              ? 'collab.needTwo'
              : !first || (two && !second)
                ? 'collab.pickReviewer'
                : undefined;
    return { first, second, others, two, reviewA, blocked };
}

export function Role({
    s,
    label,
    island,
    model,
    permission,
}: {
    s: Snapshot;
    label: string;
    island?: string;
    model?: string;
    permission?: Permission | 'discussion';
}) {
    const i = s.settings.islands.find(x => x.id === island);
    const actual = model || (i && effectiveModel(i, s.models[i.id])) || '';
    return (
        <div className="co-role">
            <span>{label}</span>
            {i ? (
                <>
                    <Avatar size="sm" character={turnCharacter(s, i.id, actual)} />
                    <b>
                        {i.name} · {modelLabel(actual, s.models[i.id]) || tr('chat.defaultModel')}
                    </b>
                    {permission && (
                        <small className="decision-access" data-high={permission === 'full'}>
                            {tr(
                                permission === 'discussion'
                                    ? 'council.acpLabel'
                                    : workerAccessLabel(permission, i.provider),
                            )}
                        </small>
                    )}
                </>
            ) : (
                tr('co.unset')
            )}
        </div>
    );
}
type Participant = { island: string; model?: string; permission: Permission };

// Use the same role summary for the preflight and the link on the original card.
// Names reflect the configured route, not a claim that a message was delivered.
function WorkRoles({
    s,
    impl,
    checker,
    mode,
    gate,
}: {
    s: Snapshot;
    impl?: Participant;
    checker?: Participant;
    mode: CheckMode;
    gate?: 'auto' | 'review';
}) {
    const names = [impl, checker].flatMap(p =>
        p?.island ? [s.settings.islands.find(i => i.id === p.island)?.name ?? tr('file.unknown')] : [],
    );
    return (
        <>
            <Role
                s={s}
                label={tr('co.impl')}
                island={impl?.island}
                model={impl?.model}
                permission={impl?.permission}
            />
            {mode === 'none' ? (
                <div>{tr('co.none')}</div>
            ) : (
                <Role
                    s={s}
                    label={tr(mode === 'reviewer' ? 'co.independent' : 'co.coordinator')}
                    island={checker?.island}
                    model={checker?.model}
                    permission={checker?.permission}
                />
            )}
            <b>
                {tr('co.release')} ·{' '}
                {tr(!gate ? 'co.unset' : gate === 'review' ? 'chat.you' : 'inbox.automatic')}
            </b>
            <small>
                {tr('co.share')} · {names.join(tr('punct.list')) || tr('co.unset')}
            </small>
        </>
    );
}

export function LinkedWork({ s, task, id }: { s: Snapshot; task: Task; id: string }) {
    const active = task.assignments.find(a => a.collaboration?.council === id);
    const work = active?.collaboration ?? task.stagedWork?.find(w => w.council === id);
    const label = tr('co.used') + ' · ' + task.title;
    if (!work) return <small>{label}</small>;
    const rows = active ? task.assignments : (task.roundDraft ?? task.draft?.assignments ?? []);
    const impl = rows.find(a => a.key === work.key);
    const co = task.coordinator;
    const checker =
        work.checkMode === 'coordinator' && co
            ? { island: co.island, ...co.options }
            : rows.find(a => a.key === work.reviewerKey);
    const valid =
        work.checkMode !== 'reviewer' ||
        (checker?.permission === 'read' &&
            checker.island === work.reviewer &&
            checker.island !== impl?.island &&
            s.settings.islands.some(i => i.id === checker.island && supportsReadonly(i)));
    const decision = active && currentDecision(active);
    return (
        <details className="co-linked">
            <summary>
                {label} · {work.key}
            </summary>
            {impl && valid ? (
                <div>
                    <WorkRoles
                        s={s}
                        impl={impl}
                        checker={checker}
                        mode={work.checkMode}
                        gate={active && revisionLimit(active) ? 'review' : work.gate}
                    />
                    {decision?.action === 'pass' && decision.note && (
                        <p>{tr('review.note', { note: decision.note })}</p>
                    )}
                    <pre>{impl.brief}</pre>
                </div>
            ) : (
                <small>{tr('co.changed')}</small>
            )}
        </details>
    );
}

export function Collaborate({
    s,
    access,
    openCouncil,
    openTea,
    promote,
    active,
    locked,
}: {
    s: Settings;
    access: Permission;
    openCouncil?: () => void;
    openTea?: () => void;
    promote?: () => void;
    active?: boolean;
    locked?: string;
}) {
    const [open, show] = useState(false);
    const choose = (fn?: () => void) => () => {
        show(false);
        fn?.();
    };
    if (s.collab?.enabled === false || (!openCouncil && !openTea && !promote)) return null;
    return (
        <div
            className="collab-picker"
            onKeyDown={e => {
                if (open && e.key === 'Escape') {
                    e.stopPropagation();
                    show(false);
                }
            }}
        >
            <button type="button" aria-expanded={open} data-testid="collab-menu" onClick={() => show(!open)}>
                {tr('collab.menu')}
            </button>
            {open && (
                <div className="collab-choices">
                    <button
                        type="button"
                        data-testid="open-council"
                        disabled={!openCouncil || active}
                        onClick={choose(openCouncil)}
                    >
                        <b>{tr('co.discuss')}</b>
                        <small>{tr(active ? 'council.active' : 'co.listen')}</small>
                    </button>
                    <button
                        type="button"
                        data-testid="promote-thread-open"
                        disabled={!promote || !!locked || access === 'read'}
                        onClick={choose(promote)}
                    >
                        <b>{tr('co.execute')}</b>
                        <small>
                            {access === 'read'
                                ? tr('co.readOnly')
                                : locked || tr(promote ? 'co.deliver' : 'promote.unavailable')}
                        </small>
                    </button>
                    {openTea && access !== 'read' && (
                        <button
                            type="button"
                            className="subtle"
                            data-testid="open-tea"
                            title={tr('tea.notice')}
                            onClick={choose(openTea)}
                        >
                            {tr('tea.title')}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}

export function draftLabel(task?: Task) {
    return task ? tr('co.append', { n: (assignmentRounds(task)[0]?.round ?? 0) + 1 }) : tr('co.create');
}

export type WorkSeed = {
    thread: string;
    goal: string;
    title: string;
    criteria?: string;
    through: number;
    task?: string;
    revision?: number;
    council?: CollaborationDraft['council'];
};
export function WorkDialog({
    s,
    thread,
    seed,
    close,
    created,
    access,
}: {
    s: Snapshot;
    thread: Thread;
    seed: WorkSeed;
    close: () => void;
    created: (id: string) => void;
    access: Permission;
}) {
    const dialog = React.useRef<HTMLDialogElement>(null);
    React.useEffect(() => {
        const d = dialog.current!;
        d.showModal();
        return () => d.close();
    }, []);
    const targets = s.settings.islands;
    const task = s.state.tasks.find(x => x.id === seed.task);
    const co = task?.coordinator?.options ?? thread.options;
    const [goal, setGoal] = useState(seed.goal),
        [title, setTitle] = useState(seed.title),
        [criteria, setCriteria] = useState(seed.criteria ?? '');
    const [impl, choose] = useState(() =>
        seed.council && !task ? '' : ((targets.find(i => i.id !== thread.island) ?? targets[0])?.id ?? ''),
    );
    const [reviewer, pick] = useState(''),
        [mode, setMode] = useState<CheckMode>('none'),
        [manual, gate] = useState(true),
        [full, grant] = useState(false),
        [max, limit] = useState<1 | 2 | 3>(3);
    const [busy, saving] = useState(false),
        [error, fail] = useState('');
    const permission = full ? 'full' : 'ask';
    const inspecting = mode === 'reviewer';
    const valid = (id: string) => targets.some(i => i.id === id && !workerModelMissing(i, s.models[id]));
    const independent =
        valid(reviewer) && targets.some(i => i.id === reviewer && i.id !== impl && supportsReadonly(i));
    const reviewed = inspecting && independent ? reviewer : undefined;
    const recipients = workRecipients(s, mode, impl, reviewed, thread.island, co.model);
    const files = useDiscussion('work:' + thread.id + ':' + (seed.council?.id ?? ''), recipients);
    const council = s.councils?.find(c => c.id === seed.council?.id && c.origin === thread.id);
    const groups = React.useMemo(
        () => (council && seed.council?.seat === undefined ? councilLines(s, council) : []),
        [s, council, seed],
    );
    const [citations] = useState(() => councilCitations(groups, seed.goal));
    const notes =
        council && task
            ? task.assignments.flatMap(a => {
                  const d = currentDecision(a);
                  return d?.action === 'pass' && d.note
                      ? [{ key: a.key, version: d.version, at: d.at, text: d.note }]
                      : [];
              })
            : [];
    const [included, include] = useState<string[]>([]);
    const noteId = (n: (typeof notes)[number]) => JSON.stringify([n.key, n.version, n.at]);
    const selected = notes.filter(n => included.includes(noteId(n)));
    const staleSource =
        seed.council &&
        (!council ||
            council.round !== seed.council.round ||
            !canTransfer(council) ||
            !councilOptions(council).some(
                e =>
                    seed.council?.seat === undefined ||
                    (e.seat === seed.council.seat &&
                        e.text === seed.goal &&
                        (!council.decision || council.decision.seat === e.seat)),
            ));
    const used = council && task?.councilSources?.includes(council.id);
    const prior = council?.attachments;
    const [savedDraft, showSaved] = useState<string>();
    const [consent, confirm] = useState('');
    const signature = audience(recipients, !!prior?.images.length);
    const carry = consent === signature;
    React.useEffect(() => {
        confirm('');
        include([]);
    }, [signature, prior?.images.length]);
    const bare =
        !task &&
        !impl &&
        !!seed.council &&
        mode === 'none' &&
        !criteria.trim() &&
        !carry &&
        !files.attachments;
    function blockReason() {
        if (staleSource || (seed.task && (!task || (task.planRevision ?? 0) !== seed.revision)))
            return tr('cardPlan.stale');
        if (used) return tr('co.used');
        if (citations.length && !sameCitations(citations, groups, goal)) return tr('co.keepSources');
        if (included.length !== selected.length) return tr('review.changed');
        if (
            access === 'read' ||
            thread.options.permission === 'read' ||
            co.permission === 'read' ||
            co.mode === 'plan' ||
            (full && access !== 'full')
        )
            return tr('co.readOnly');
        if (!bare && !valid(impl)) return tr('co.unset');
        if (inspecting && !independent) return tr('collab.pickReviewer');
        if (mode !== 'none' && !criteria.trim()) return tr('co.criteria');
    }
    const blocked = blockReason();
    const ready = !blocked && goal.trim() && goal.length <= 32000 && title.trim() && files.ready && !busy;
    const submitting = React.useRef(false);
    const submit = async () => {
        if (!ready || submitting.current) return;
        submitting.current = true;
        saving(true);
        fail('');
        try {
            let attachments = files.confirmedFiles;
            if (prior && carry && council) {
                const images = prior.images.length ? await window.coop.chatImages(thread.id, council.id) : [];
                if (JSON.stringify(images.map(x => x.name)) !== JSON.stringify(prior.images))
                    throw Error(tr('tea.previewChanged'));
                attachments = { files: prior.files, images, confirm: signature };
            }
            // Whole, unambiguous proposals keep the original promotion contract.
            // Edited excerpts and identical responses need an explicit source address.
            const matching = s.councils?.filter(
                c =>
                    c.origin === thread.id &&
                    canTransfer(c) &&
                    councilOptions(c).some(e => goal === e.text || goal.endsWith('\n' + e.text)),
            );
            const ref: CouncilHandoff | undefined = seed.council && {
                ...seed.council,
                seat: goal === seed.goal ? seed.council.seat : undefined,
                ...(citations.length && { citations }),
                ...(selected.length && {
                    notes: selected.map(({ key, version, at }) => ({ key, version, at })),
                }),
            };
            const explicit =
                citations.length ||
                goal !== seed.goal ||
                matching?.length !== 1 ||
                matching[0].id !== seed.council?.id;
            const id = await window.coop.task(
                bare
                    ? {
                          op: 'fromThread',
                          thread: thread.id,
                          title,
                          goal,
                          ...((seed.through || explicit) && { through: seed.through }),
                          ...(explicit && { council: ref }),
                      }
                    : {
                          ...seed,
                          op: 'collaborate',
                          goal,
                          title,
                          criteria,
                          implementer: impl,
                          gate: manual ? 'review' : 'auto',
                          permission,
                          checkMode: mode,
                          maxRevisions: max,
                          reviewer: reviewed,
                          attachments,
                          council: ref,
                      },
            );
            if (!id) throw Error(tr('promote.unavailable'));
            files.clear();
            if (seed.council?.seat !== undefined && goal === seed.goal && !council?.decision) {
                try {
                    await window.coop.council({ op: 'adopt', ...seed.council, seat: seed.council.seat });
                } catch (e) {
                    // The draft commit and the whole-proposal vote are separate writes.
                    // Keep a successful draft reachable without ever submitting it again.
                    showSaved(id);
                    fail(String(e));
                    saving(false);
                    return;
                }
            }
            created(id);
        } catch (e) {
            fail(String(e));
            submitting.current = false;
            saving(false);
        }
    };
    const select = (review: boolean) => (
        <select
            data-testid={review ? 'work-reviewer' : 'work-impl'}
            value={review ? reviewer : impl}
            onChange={e => {
                if (review) pick(e.target.value);
                else {
                    choose(e.target.value);
                    grant(false);
                    if (reviewer === e.target.value) pick('');
                }
            }}
        >
            <option value="" disabled={review || !!task || !seed.council}>
                {tr('co.unset')}
            </option>
            {targets.map(i => (
                <option
                    key={i.id}
                    value={i.id}
                    disabled={!valid(i.id) || (review && (!supportsReadonly(i) || i.id === impl))}
                >
                    {i.name} ·{' '}
                    {modelLabel(i.workerModel || i.model, s.models[i.id]) || tr('chat.defaultModel')}
                    {review && !supportsReadonly(i)
                        ? ' · ' + tr('collab.noReadonly')
                        : !valid(i.id)
                          ? ' · ' + tr('group.modelUnavailable', { name: i.name })
                          : ''}
                </option>
            ))}
        </select>
    );
    if (savedDraft)
        return (
            <dialog className="m4dialog co-saved" ref={dialog} aria-label={tr('co.execute')} onCancel={close}>
                <b>{tr('co.savedOnly')}</b>
                <p role="alert">{error}</p>
                <div className="council-actions">
                    <button type="button" onClick={close}>
                        {tr('chat.close')}
                    </button>
                    <button className="primary" type="button" onClick={() => created(savedDraft)}>
                        {tr('inbox.openTask')}
                    </button>
                </div>
            </dialog>
        );
    return (
        <dialog
            className="m4dialog council-dialog work-dialog"
            ref={dialog}
            aria-label={tr('co.execute')}
            onCancel={e => {
                e.preventDefault();
                if (!busy) close();
            }}
        >
            <form
                data-testid="promote-thread"
                onSubmit={e => {
                    e.preventDefault();
                    void submit();
                }}
            >
                <div className="council-heading">
                    <h2>{tr('co.execute')}</h2>
                    <strong>{tr('co.safe')}</strong>
                </div>
                <div className="co-split">
                    <fieldset className="council-body" disabled={busy} {...(carry ? {} : files.events)}>
                        <label>
                            {task ? tr('task.assignment') : tr('task.taskTitle')}
                            <input
                                required
                                maxLength={100}
                                value={title}
                                onChange={e => setTitle(e.target.value)}
                            />
                        </label>
                        <label>
                            {tr('task.taskGoal')}
                            <textarea
                                autoFocus
                                rows={3}
                                maxLength={32000}
                                value={goal}
                                onChange={e => setGoal(e.target.value)}
                            />
                        </label>
                        {goal.length > 32000 && <small role="alert">{goal.length} / 32000</small>}
                        <label>
                            {tr('co.impl')}
                            {select(false)}
                        </label>
                        {bare && <small>{tr('co.unassigned')}</small>}
                        {impl && access === 'full' && co.permission === 'full' && (
                            <label className="council-toggle">
                                <input
                                    type="checkbox"
                                    checked={full}
                                    onChange={e => grant(e.target.checked)}
                                />
                                {tr(workerAccessLabel('full', targets.find(i => i.id === impl)?.provider))}
                            </label>
                        )}
                        <b>{tr('co.check')}</b>
                        {(['none', 'coordinator', 'reviewer'] as const).map(m => (
                            <label key={m} className="council-toggle co-choice">
                                <input
                                    type="radio"
                                    name="inspection"
                                    value={m}
                                    checked={mode === m}
                                    onChange={() => setMode(m)}
                                />
                                {tr('co.' + m)}
                            </label>
                        ))}
                        {inspecting && (
                            <label>
                                {tr('co.reviewer')}
                                {select(true)}
                            </label>
                        )}
                        <label>
                            {tr('co.criteria')}
                            <textarea
                                rows={3}
                                maxLength={8000}
                                value={criteria}
                                onChange={e => setCriteria(e.target.value)}
                            />
                        </label>
                        {mode !== 'none' && (
                            <label>
                                {tr('co.revisions')}
                                <select
                                    value={max}
                                    onChange={e => limit(Number(e.target.value) as 1 | 2 | 3)}
                                >
                                    {[1, 2, 3].map(n => (
                                        <option key={n} value={n}>
                                            {n}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                        <label className="council-toggle">
                            <input
                                type="checkbox"
                                disabled={bare}
                                checked={bare || manual}
                                onChange={e => gate(e.target.checked)}
                            />
                            {tr('co.manual')}
                        </label>
                        {(notes.length > 0 || included.length > 0) && (
                            <section className="co-notes">
                                <b>{tr('co.notes')}</b>
                                <small>{tr('co.noteSharing')}</small>
                                {notes.map(n => {
                                    const id = noteId(n);
                                    return (
                                        <label key={id} className="council-toggle co-choice">
                                            <input
                                                type="checkbox"
                                                data-testid="work-note"
                                                checked={included.includes(id)}
                                                onChange={e =>
                                                    include(
                                                        e.target.checked
                                                            ? [...included, id]
                                                            : included.filter(x => x !== id),
                                                    )
                                                }
                                            />
                                            <span>
                                                <b>{n.key}</b> · {n.text}
                                            </span>
                                        </label>
                                    );
                                })}
                                {selected.length !== included.length && (
                                    <button type="button" onClick={() => include([])}>
                                        {tr('co.clear')}
                                    </button>
                                )}
                            </section>
                        )}
                        {!carry && files.tray()}
                    </fieldset>
                    <div className="co-preview">
                        {council && (
                            <div className="co-source">
                                <b>
                                    {tr('council.title')} · {tr('council.round', { n: seed.council!.round })}
                                    {seed.council?.seat !== undefined && ' · ' + proposal(seed.council.seat)}
                                </b>
                                <span>{council.question}</span>
                                {!!council.textOnly?.length && <small>{tr('co.textOnly')}</small>}
                                {citations.length > 0 && <small>{tr('co.keepSources')}</small>}
                                {goal !== seed.goal && (
                                    <details>
                                        <summary>{tr('council.original')}</summary>
                                        <pre>{seed.goal}</pre>
                                    </details>
                                )}
                            </div>
                        )}
                        <Role
                            s={s}
                            label={
                                council
                                    ? tr('co.host') + ' · ' + tr('inbox.coordinator')
                                    : tr('inbox.coordinator')
                            }
                            island={thread.island}
                            model={co.model}
                            permission={co.permission}
                        />
                        <WorkRoles
                            s={s}
                            mode={mode}
                            gate={bare ? undefined : manual ? 'review' : 'auto'}
                            impl={
                                impl ? { island: impl, model: recipients[0]?.model, permission } : undefined
                            }
                            checker={
                                mode === 'coordinator'
                                    ? { island: thread.island, ...co }
                                    : reviewed
                                      ? {
                                            island: reviewed,
                                            model: recipients.at(-1)?.model,
                                            permission: 'read',
                                        }
                                      : undefined
                            }
                        />
                        {selected.length > 0 && (
                            <small>
                                {tr('co.notes')} · {selected.map(n => n.key).join(tr('punct.list'))}
                            </small>
                        )}
                        {mode !== 'none' && <p>{tr('co.rule', { n: max })}</p>}
                        {prior && !files.attachments && (
                            <label key={signature}>
                                <input
                                    type="checkbox"
                                    checked={carry}
                                    disabled={busy}
                                    onChange={e => confirm(e.target.checked ? signature : '')}
                                />
                                {tr('share.confirm')} ·{' '}
                                {[
                                    ...prior.files.map(
                                        f =>
                                            f.name +
                                            ' (' +
                                            tr('path' in f ? 'attach.reference' : 'attach.text') +
                                            ')',
                                    ),
                                    ...prior.images,
                                ].join(' · ')}
                                {prior.images.length > 0 &&
                                    recipients.map(r => (
                                        <div key={r.key}>
                                            {r.name} ·{' '}
                                            {tr(
                                                r.images === false
                                                    ? 'share.noImage'
                                                    : r.images
                                                      ? 'attach.images'
                                                      : 'share.checkImage',
                                            )}
                                        </div>
                                    ))}
                            </label>
                        )}
                        {!task && <small>{tr('promote.hint')}</small>}
                    </div>
                </div>
                <div className="council-footer">
                    {blocked && <small role="status">{blocked}</small>}
                    {error && <p role="alert">{error}</p>}
                    <div className="council-actions">
                        <b>{task?.title}</b>
                        <button type="button" disabled={busy} onClick={close}>
                            {tr('tray.cancel')}
                        </button>
                        <button type="submit" className="primary" disabled={!ready}>
                            {bare ? tr('task.createTask') : draftLabel(task)}
                        </button>
                    </div>
                </div>
            </form>
        </dialog>
    );
}
export function CollaborationSettings({ s, set }: { s: Settings; set: (s: Settings) => void }) {
    const c = s.collab ?? collabDefaults,
        edit = (v: Partial<typeof c>) => set({ ...s, collab: { ...c, ...v } });
    return (
        <section data-testid="collab-settings">
            <h2>{tr('collab.name')}</h2>
            <div className="collab-preferences">
                {(['enabled', 'nested', 'autoResume'] as const).map(k => (
                    <label key={k}>
                        <input
                            type="checkbox"
                            checked={c[k]}
                            onChange={e => edit({ [k]: e.target.checked })}
                        />
                        {tr('collab.' + (k === 'autoResume' ? 'auto' : k))}
                    </label>
                ))}
                <label>
                    {tr('collab.max')}
                    <input
                        type="number"
                        min={1}
                        max={32}
                        value={c.maxWorkers}
                        onChange={e => edit({ maxWorkers: Number(e.target.value) })}
                    />
                </label>
            </div>
            <strong>{tr('collab.pairs')}</strong>
            {c.pairs.length === 0
                ? ' —'
                : c.pairs.map(p => (
                      <div key={p}>
                          {p
                              .split('>')
                              .map(id => s.islands.find(i => i.id === id)?.name ?? id)
                              .join(' → ')}{' '}
                          <button onClick={() => edit({ pairs: c.pairs.filter(pair => pair !== p) })}>
                              {tr('collab.revoke')}
                          </button>
                      </div>
                  ))}
        </section>
    );
}
