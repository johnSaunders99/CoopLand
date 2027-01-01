import { lineDiff, splitLines } from '../shared/diff-lines';
import React, { useEffect, useState } from 'react';
import {
    editorRows,
    pendingRows,
    planDiff,
    PlanWriter,
    proposedPlan,
    type LocalPlan,
} from '../shared/task-plan-diff';
import { planInput, type PatchState, type PatchValues } from '../shared/task-plan-blocks';
import { parsePlan, type Input, type Task } from '../shared/tasks';
import type { Snapshot } from '../shared/types';
import { needLabel } from './task-preflight';
import { useT } from './language';

const labels: Record<keyof Input, string> = {
    key: 'task.key',
    title: 'task.title',
    island: 'chat.island',
    permission: 'chat.permissions',
    brief: 'task.brief',
    writeScope: 'task.writablePaths',
    deliverables: 'task.deliverables',
    finalProduct: 'delivery.product',
    dependsOn: 'task.dependencies',
    effort: 'stats.effort',
    fast: 'fast.row',
    model: 'chat.model',
    gate: 'task.reviewMethod',
    budget: 'task.assignmentLimit',
    requires: 'preflight.title',
    isolate: 'worktree.isolate',
};

function Compare({ before, after }: { before: React.ReactNode; after: React.ReactNode }) {
    return (
        <div className="plan-pair">
            <del>{before}</del>
            <span className="plan-arrow" aria-hidden="true">
                →
            </span>
            <ins>{after}</ins>
        </div>
    );
}

function items(values: string[]) {
    return values.length
        ? values.map((value, i) => (
              <span className="plan-item" key={i}>
                  {value}
              </span>
          ))
        : '—';
}

function fastKey(s: Snapshot, island: string | undefined, override: boolean | null | undefined) {
    if (override != null) return override ? 'roundTool.on' : 'roundTool.off';
    return s.settings.islands.find(i => i.id === island)?.provider === 'codex'
        ? 'roundTool.inherit'
        : 'fast.na';
}

function ChangeSummary({
    fields,
    before,
    after,
    speed,
}: {
    fields: (keyof Input)[];
    before: PatchValues;
    after: PatchValues;
    speed: React.ReactNode;
}) {
    const tr = useT();
    const old = before.deliverables ?? [],
        next = after.deliverables ?? [];
    return (
        <small>
            {' '}
            ·{' '}
            {fields
                .map(k => {
                    if (k === 'deliverables')
                        return (
                            tr(labels[k]) +
                            ' +' +
                            next.filter(p => !old.includes(p)).length +
                            ' −' +
                            old.filter(p => !next.includes(p)).length
                        );
                    if (k === 'permission' && after.permission === 'full')
                        return tr(labels[k]) + ' · ' + tr('chat.fullAccess');
                    if (k === 'writeScope' && !after.writeScope?.length)
                        return tr(labels[k]) + ' · ' + tr('task.unrestricted');
                    return tr(labels[k]);
                })
                .join(tr('punct.list'))}
            {(fields.includes('fast') || before.fast !== after.fast) && <> · {speed}</>}
        </small>
    );
}

// These are submitted deltas, not another editable copy of the proposal.
export function PatchReview({ patch, s }: { patch: PatchState; s: Snapshot }) {
    const tr = useT();
    if (!patch.reviews.length) return null;
    const list = tr('punct.list');
    const fast = (v: PatchValues) =>
        tr(
            fastKey(s, v.island, v.fastOverride) === 'fast.na'
                ? 'fast.na'
                : v.fast
                  ? 'roundTool.on'
                  : 'roundTool.off',
        );
    const value = (v: PatchValues, k: keyof Input) => {
        const x = v[k];
        if (k === 'fast') return tr(fastKey(s, v.island, v.fastOverride));
        if (k === 'island') return s.settings.islands.find(i => i.id === x)?.name || v.island;
        if (k === 'gate') return tr(x === 'review' ? 'task.manualReview' : 'inbox.automatic');
        if (k === 'permission') {
            if (x === 'full')
                return (
                    <strong>
                        {tr(
                            s.settings.islands.find(i => i.id === v.island)?.provider === 'acp'
                                ? 'models.turboOption'
                                : 'chat.fullAccess',
                        )}
                    </strong>
                );
            return tr(x === 'read' ? 'chat.readOnly' : 'chat.askEachTime');
        }
        if (k === 'model') return v.model || tr('chat.defaultModel') + ' · ' + (v.effectiveModel || '—');
        if (k === 'isolate') return x ? '✓' : '—';
        if (k === 'writeScope' && !v.writeScope?.length) return tr('task.unrestricted');
        if (k === 'requires') return items((v.requires ?? []).map(k => needLabel(k, tr)));
        return Array.isArray(x) ? items(x) : String(x ?? '—');
    };
    const keys = [
        'island',
        'model',
        'effort',
        'fast',
        'permission',
        'gate',
        'budget',
        'dependsOn',
        'writeScope',
        'deliverables',
        'finalProduct',
        'requires',
        'isolate',
    ] as const;
    return (
        <section
            className="plan-diff"
            tabIndex={0}
            aria-label={tr('task.comparePlan')}
            data-testid="patch-review"
        >
            <strong>
                {tr('roundTool.proposed')} × {patch.reviews.length}
            </strong>
            {[...patch.reviews].reverse().map(({ revision, at, diff, briefs }, i) => (
                <details key={revision} open={i === 0}>
                    <summary>
                        {tr('queue.submitted', { n: revision })} ·{' '}
                        {new Date(at).toLocaleString(s.settings.language)} ·{' '}
                        {tr('task.diffCounts', {
                            add: diff.added.length,
                            remove: diff.removed.length,
                            change: diff.changed.length,
                            same: diff.unchanged,
                        })}
                    </summary>
                    {[...diff.added, ...diff.removed].map(({ row, key, values: v }, j) => (
                        <details key={row}>
                            <summary>
                                {j < diff.added.length ? '+' : '−'} {key} · {v.title} ·{' '}
                                {value(v, 'permission')} · {fast(v)} · {tr('task.deliverables')}{' '}
                                {j < diff.added.length ? '+' : '−'}
                                {v.deliverables?.length ?? 0}
                            </summary>
                            {keys.map(k => (
                                <div key={k}>
                                    {tr(labels[k])}
                                    {tr('punct.colon')}
                                    {value(v, k)}
                                </div>
                            ))}
                        </details>
                    ))}
                    {diff.changed.map(({ row, key, fields, before, after, dependsOn }) => (
                        <details key={row} className="plan-change">
                            <summary>
                                <b>{key}</b>
                                <small>
                                    {' '}
                                    · {tr('roundTool.current')} → {tr('roundTool.proposed')}
                                </small>
                                <ChangeSummary
                                    fields={fields}
                                    before={before}
                                    after={after}
                                    speed={fields.includes('fast') ? value(after, 'fast') : fast(after)}
                                />
                            </summary>
                            {fields.map(k => (
                                <div key={k}>
                                    <b className="plan-label">{tr(labels[k])}</b>
                                    {k === 'brief' && briefs?.[row] ? (
                                        <BriefChanges {...briefs[row]} />
                                    ) : k === 'dependsOn' && dependsOn ? (
                                        <Compare
                                            before={items(before.dependsOn ?? dependsOn.removed)}
                                            after={items(after.dependsOn ?? dependsOn.added)}
                                        />
                                    ) : (
                                        <Compare before={value(before, k)} after={value(after, k)} />
                                    )}
                                </div>
                            ))}
                            {before.effectiveModel !== after.effectiveModel && !fields.includes('model') && (
                                <div>
                                    <b className="plan-label">{tr('chat.model')}</b>
                                    <Compare
                                        before={before.effectiveModel || '—'}
                                        after={after.effectiveModel || '—'}
                                    />
                                </div>
                            )}
                            {before.fast !== after.fast && (
                                <Compare before={fast(before)} after={fast(after)} />
                            )}
                        </details>
                    ))}
                    {!!diff.downstream.length && (
                        <small>
                            {tr('panel.downstream')}
                            {tr('punct.colon')}
                            {diff.downstream.map(x => x.key).join(list)}
                        </small>
                    )}
                </details>
            ))}
            {patch.userEdited.map(({ row, key, fields }) => (
                <div key={row}>
                    <b>
                        {tr('chat.you')} · {key}
                    </b>
                    {tr('punct.colon')}
                    {fields.map(k => tr(labels[k])).join(list)}
                </div>
            ))}
        </section>
    );
}

// Align sections by line first, then mark only changed code points within paired lines.
function changedLine(old: string, next: string) {
    const a = Array.from(old),
        b = Array.from(next);
    const { marks, removed } = lineDiff(a.join('\n'), b.join('\n'), 180);
    const gone = new Map(removed.map(d => [d.at, d.lines.join('')]));
    const chunks: React.ReactNode[] = [];
    let start = 0;
    for (let i = 0; i <= b.length; i++) {
        if (!gone.has(i) && !marks[i]) continue;
        chunks.push(b.slice(start, i).join(''));
        if (gone.has(i)) chunks.push(<del key={'d' + i}>{gone.get(i)}</del>);
        start = i;
        while (marks[start]) start++;
        if (start > i) {
            chunks.push(<ins key={'i' + i}>{b.slice(i, start).join('')}</ins>);
            i = start - 1;
        }
    }
    chunks.push(b.slice(start).join(''));
    return chunks;
}

function BriefChanges({ before, after, origin }: { before: string; after: string; origin?: string }) {
    const tr = useT();
    const { marks, removed } = lineDiff(before, after, 250);
    const lines = splitLines(after);
    const changes = new Map<number, string[]>();
    for (const d of removed) {
        let at = d.at;
        d.lines.forEach((line, n) => {
            if (n && d.replaced && marks[at + 1] === 'modified') at++;
            const group = changes.get(at) ?? [];
            group.push(line);
            changes.set(at, group);
        });
    }
    let section = '';
    return (
        <div className="brief-changes">
            {[...lines, ''].map((line, i) => {
                if (/^#{1,6}\s/.test(line)) section = line;
                const old = changes.get(i) ?? [];
                if (!old.length && !marks[i]) return null;
                return (
                    <div key={i}>
                        <small>
                            {section && section !== line ? section + ' · ' : ''}L{i + 1}
                        </small>
                        {old.length && marks[i] ? <div>{changedLine(old[0], line)}</div> : null}
                        {old.slice(marks[i] ? 1 : 0).map((text, n) => (
                            <div key={n}>
                                <del>− {text}</del>
                            </div>
                        ))}
                        {!old.length && marks[i] && (
                            <div>
                                <ins>+ {line}</ins>
                            </div>
                        )}
                    </div>
                );
            })}
            <details>
                <summary>
                    {tr('task.brief')} · {origin ?? tr('roundTool.current')} →{' '}
                    {tr(origin ? 'roundTool.current' : 'roundTool.proposed')}
                </summary>
                <b>{origin ?? tr('roundTool.current')}</b>
                <p>{before}</p>
                <b>{tr(origin ? 'roundTool.current' : 'roundTool.proposed')}</b>
                <p>{after}</p>
            </details>
        </div>
    );
}

function submittedRows(s: Snapshot, t: Task) {
    return t.phase === 'active'
        ? (t.roundPreview?.assignments ?? [])
        : t.draft?.raw
          ? parsePlan(
                t.draft.raw,
                s.settings.islands,
                s.state.projects.find(p => p.id === t.project)?.extra ?? [],
                undefined,
                s.models,
            ).assignments
          : [];
}

// The suggestion disappears after adoption, but the operator still needs
// the actual delta (including protected values and unchecked rows) to approve.
export function CurrentChanges({ s, t, chosen }: { s: Snapshot; t: Task; chosen: Input[] }) {
    const tr = useT();
    const prior = t.planUndo;
    const baseline = prior
        ? editorRows({
              ...t,
              draft: prior.draft,
              roundPreview: prior.roundPreview,
              roundDraft: prior.roundDraft,
          }).filter(a => !prior.draftExcluded?.includes(a.key))
        : submittedRows(s, t);
    if (!prior && !baseline.length) return null;
    const current = prior ? baseline : pendingRows(t, baseline);
    const incoming = prior ? chosen : pendingRows(t, chosen);
    return (
        <PlanDiff
            s={s}
            current={current}
            incoming={incoming}
            origin={tr(prior ? 'qa.before' : 'task.coordinatorResponse')}
        />
    );
}

// Match TaskPlans.useOffer: check what would actually be kept. The diff
// still shows the incoming values, including any protected user settings.
export function previewAdoption(
    s: Snapshot,
    t: Task,
    incoming: Input[],
    current = editorRows(t),
    excluded = t.draftExcluded,
) {
    const baseline = submittedRows(s, t);
    const merged = proposedPlan(pendingRows(t, current), incoming, baseline, excluded);
    const live = new Set(t.assignments.map(a => a.key));
    const rows = [
        ...current.filter(a => live.has(a.key)),
        ...merged.assignments.filter(a => !merged.excluded.includes(a.key)),
    ];
    return { baseline, rows };
}

export function PlanDiff({
    current,
    incoming,
    baseline,
    origin,
    s,
}: {
    current: Input[];
    incoming: Input[];
    baseline?: Input[];
    origin?: string;
    s: Snapshot;
}) {
    const tr = useT();
    const { added, removed, changed, unchanged } = planDiff(current, incoming);
    if (origin && !added.length && !changed.length && !removed.length) return null;
    const result = baseline && proposedPlan(current, incoming, baseline).assignments;
    function field(a: Input, k: keyof Input): React.ReactNode {
        const v = a[k];
        if (k === 'fast') return tr(fastKey(s, a.island, a.fast));
        const island = s.settings.islands.find(i => i.id === a.island);
        if (k === 'permission') {
            if (v === 'full')
                return tr(island?.provider === 'acp' ? 'models.turboOption' : 'chat.fullAccess');
            if (v === 'read' || v === 'ask') return tr(v === 'read' ? 'chat.readOnly' : 'chat.askEachTime');
        }
        if (k === 'gate') return tr(v === 'auto' ? 'inbox.automatic' : 'task.manualReview');
        if (k === 'isolate') return v ? '✓' : '—';
        if (k === 'island') return island?.name || a.island;
        if (k === 'writeScope' && !a.writeScope.length) return tr('task.unrestricted');
        if (k === 'requires') return items((a.requires ?? []).map(k => needLabel(k, tr)));
        return Array.isArray(v) ? items(v) : String(v ?? '—');
    }
    return (
        <div className="plan-diff" tabIndex={0} aria-label={tr('task.comparePlan')} data-testid="plan-diff">
            <strong>
                {origin && origin + ' → ' + tr('roundTool.current') + ' · '}
                {tr('task.diffCounts', {
                    add: added.length,
                    remove: removed.length,
                    change: changed.length,
                    same: unchanged,
                })}
            </strong>
            {[...added, ...removed].map((a, i) => (
                <details key={i}>
                    <summary>
                        {i < added.length ? '+' : '−'} {a.key} · {a.title} · {field(a, 'island')} ·{' '}
                        {field(a, 'permission')} · {tr('task.deliverables')} {i < added.length ? '+' : '−'}
                        {a.deliverables.length}
                    </summary>
                    <p>{a.brief}</p>
                    {(
                        [
                            'dependsOn',
                            'requires',
                            'gate',
                            'model',
                            'effort',
                            'fast',
                            'budget',
                            'isolate',
                            'finalProduct',
                        ] as const
                    ).map(k => (
                        <div key={k}>
                            {tr(labels[k])}
                            {tr('punct.colon')}
                            {field(a, k)}
                        </div>
                    ))}
                    <small>
                        {tr('task.writablePaths')}
                        {tr('punct.colon')}
                        {field(a, 'writeScope')}
                    </small>
                    <div>
                        {tr('task.deliverables')}
                        {tr('punct.colon')}
                        {items(a.deliverables)}
                    </div>
                </details>
            ))}
            {changed.map(({ before, after, fields }, i) => {
                const applied = result?.find(x => x.key === after.key);
                const base = baseline?.find(x => x.key === after.key);
                return (
                    <details key={after.key + ':' + i} className="plan-change">
                        <summary>
                            <b>
                                {after.key} · {after.title}
                            </b>
                            <small>
                                {' '}
                                · {origin ?? tr('roundTool.current')} →{' '}
                                {tr(origin ? 'roundTool.current' : 'roundTool.proposed')}
                            </small>
                            <ChangeSummary
                                fields={fields}
                                before={before!}
                                after={after}
                                speed={field(after, 'fast')}
                            />
                            {baseline &&
                                fields.some(
                                    k =>
                                        JSON.stringify(base?.[k]) !== JSON.stringify(before![k]) &&
                                        JSON.stringify(applied?.[k]) === JSON.stringify(after[k]),
                                ) && <small> · {tr('task.manualField')}</small>}
                            {applied &&
                                fields.some(k => JSON.stringify(applied[k]) !== JSON.stringify(after[k])) && (
                                    <small> · {tr('task.protectedField')}</small>
                                )}
                        </summary>
                        {fields.map(k => {
                            const retained =
                                applied && JSON.stringify(applied[k]) !== JSON.stringify(after[k]);
                            const manual =
                                baseline && JSON.stringify(base?.[k]) !== JSON.stringify(before![k]);
                            return (
                                <div key={k}>
                                    <small className="plan-label">
                                        {tr(labels[k])}
                                        {manual && !retained && ' · ' + tr('task.manualField')}
                                    </small>
                                    {k === 'brief' ? (
                                        <BriefChanges
                                            origin={origin}
                                            before={before!.brief}
                                            after={after.brief}
                                        />
                                    ) : (
                                        <Compare before={field(before!, k)} after={field(after, k)} />
                                    )}
                                    {retained && (
                                        <b>
                                            {tr('task.protectedField')}
                                            {tr('punct.colon')}
                                            {field(applied, k)}
                                        </b>
                                    )}
                                </div>
                            );
                        })}
                    </details>
                );
            })}
        </div>
    );
}

// Keep a single in-flight queue across quick navigation. Only outstanding edits
// have a recovery copy; an old snapshot cannot silently replace a failed write.
const pending = new Map<string, PlanWriter>();
function writerFor(id: string) {
    const key = 'task:pending:' + id;
    const writer = new PlanWriter(
        value =>
            window.coop.task({
                ...value,
                task: id,
                op: 'autosave',
                assignments: value.assignments.map(a => ({
                    ...planInput(a),
                    writeScope: a.writeScope.filter(Boolean),
                    deliverables: a.deliverables.filter(Boolean),
                })),
            }),
        () => {
            if (writer.local) pending.set(id, writer);
            else pending.delete(id);
            try {
                if (writer.local)
                    localStorage.setItem(
                        key,
                        JSON.stringify({
                            ...writer.local,
                            assignments: writer.local.assignments.map(planInput),
                        }),
                    );
                else localStorage.removeItem(key);
            } catch {
                /* The in-memory queue also works with disabled storage. */
            }
        },
    );
    try {
        const value = JSON.parse(localStorage.getItem(key) ?? 'null') as LocalPlan | null;
        if (
            value &&
            Array.isArray(value.excluded) &&
            Array.isArray(value.assignments) &&
            value.assignments.every(
                a =>
                    a &&
                    Array.isArray(a.writeScope) &&
                    Array.isArray(a.deliverables) &&
                    Array.isArray(a.dependsOn),
            )
        ) {
            writer.local = value;
            writer.error = '';
        }
    } catch {
        /* No recovery copy. */
    }
    return writer;
}
export function usePlanWriter(t: Task) {
    const [, refresh] = React.useReducer(n => n + 1, 0);
    const [writer] = useState(() => pending.get(t.id) ?? writerFor(t.id));
    const flush = () => {
        if (writer.error === undefined) void writer.flush(t.planRevision ?? 0).catch(() => {});
    };
    useEffect(() => {
        writer.subscribe(refresh);
        window.addEventListener('pagehide', flush);
        return () => {
            writer.subscribe(() => {});
            window.removeEventListener('pagehide', flush);
            flush();
        };
    }, [writer]);
    useEffect(() => {
        if (!writer.local || writer.error !== undefined) return;
        const id = setTimeout(flush, 700);
        return () => clearTimeout(id);
    }, [writer.local, writer.error]);
    return { writer, flush };
}
