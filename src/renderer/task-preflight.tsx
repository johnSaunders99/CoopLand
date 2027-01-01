import React, { useState } from 'react';
import {
    capabilities,
    evidence,
    requirements,
    inspectPlan,
    type Environment,
    type Preflight,
} from '../shared/task-preflight';
import type { Input, Task } from '../shared/tasks';
import type { Snapshot } from '../shared/types';
import { useT } from './language';

const labels: Record<string, string> = {
    verify: 'verify.command',
    write: 'task.writablePaths',
    manual: 'task.manualReview',
    dependsOn: 'task.dependencies',
    brief: 'task.brief',
    desktop: 'preflight.desktop',
    isolatedData: 'preflight.isolatedData',
    command: 'preflight.command',
};

export function needLabel(k: string, tr: ReturnType<typeof useT>) {
    return k === 'git' ? 'Git' : Object.hasOwn(labels, k) ? tr(labels[k]) : k;
}

export function Requirements({ a, change }: { a: Input; change: (requires?: string[]) => void }) {
    const tr = useT(),
        selected = a.requires ?? [];
    return (
        <details>
            <summary>
                {tr('preflight.title')} · {selected.length}
            </summary>
            {[...new Set([...requirements, ...selected])].map(k => (
                <label key={k} className="inline">
                    <input
                        type="checkbox"
                        checked={selected.includes(k)}
                        onChange={e => {
                            const next = e.target.checked ? [...selected, k] : selected.filter(x => x !== k);
                            change(next.length ? next : undefined);
                        }}
                    />
                    {needLabel(k, tr)}
                </label>
            ))}
        </details>
    );
}

type Finding = Preflight['findings'][number];

// Group causes, not assignments. Keep per-file and dependency evidence attached to
// the original row, even while two draft keys are temporarily the same.
function grouped(checks: Preflight[]) {
    const groups = new Map<
        string,
        { need: string; state: Finding['state']; blocking: boolean; members: Map<number, Finding[]> }
    >();
    checks.forEach(({ findings }, n) => {
        for (const f of findings) {
            const key = JSON.stringify([f.need, f.state, f.blocking]);
            let g = groups.get(key);
            if (!g) {
                g = { need: f.need, state: f.state, blocking: f.blocking, members: new Map() };
                groups.set(key, g);
            }
            const list = g.members.get(n) ?? [];
            list.push(f);
            g.members.set(n, list);
        }
    });
    return [...groups].sort(
        ([, a], [, b]) =>
            Number(b.blocking) - Number(a.blocking) ||
            Number(a.state === 'available') - Number(b.state === 'available'),
    );
}

type FindingsProps = {
    checks: Preflight[];
    rows: Input[];
    include?: (need: string) => boolean;
    inline?: boolean;
};
export function Findings({ checks, rows, include, inline }: FindingsProps) {
    const tr = useT();
    return (
        <>
            {grouped(checks)
                .filter(([, g]) => !include || include(g.need))
                .map(([id, { need, state, blocking, members }]) => (
                    <details key={id} className="preflight-group" data-need={need}>
                        <summary className={blocking ? 'preflight-block' : undefined}>
                            <strong>
                                {needLabel(need, tr)} · {tr('qa.affected', { n: members.size })}
                            </strong>
                            {!inline && (
                                <span>
                                    {blocking && tr('preflight.blocked') + ' · '}
                                    {tr('preflight.' + state)}
                                </span>
                            )}
                        </summary>
                        {inline && <p>{tr('preflight.' + state)}</p>}
                        <ul>
                            {[...members].map(([i, list]) => {
                                const { key, permission } = checks[i],
                                    a = rows[i];
                                const detail = list
                                    .map(f =>
                                        [
                                            f.source === 'verify' &&
                                                need !== 'verify' &&
                                                tr('verify.command'),
                                            f.source === 'isolate' && tr('worktree.isolate'),
                                            f.index !== undefined && a?.deliverables[f.index],
                                            f.other,
                                        ]
                                            .filter(Boolean)
                                            .join(' · '),
                                    )
                                    .filter(Boolean);
                                return (
                                    <li key={i}>
                                        <bdi>{key}</bdi> · {a?.title && a.title + ' · '}
                                        {tr(
                                            permission === 'read'
                                                ? 'chat.readOnly'
                                                : permission === 'full'
                                                  ? 'chat.fullAccess'
                                                  : 'chat.askEachTime',
                                        )}
                                        {detail.map((text, j) => (
                                            <div key={j}>{text}</div>
                                        ))}
                                    </li>
                                );
                            })}
                        </ul>
                    </details>
                ))}
        </>
    );
}

// Replacement increments the plan revision. Mirror the host's invalidation
// of positive evidence without issuing a declaration from the preview.
export function afterReplacement(env?: Environment): Environment {
    return Object.fromEntries(Object.entries(env ?? {}).filter(([, value]) => value !== 'available'));
}
export function PlanChecks({
    s,
    t,
    rows,
    result,
    proposal = false,
    locked = false,
}: {
    s: Snapshot;
    t: Task;
    rows: Input[];
    result?: Preflight[];
    proposal?: boolean;
    locked?: boolean;
}) {
    const tr = useT(),
        [failed, fail] = useState(false);
    const target = React.useRef<HTMLSelectElement>(null);
    const facts = s.environments?.[t.id];
    const env = proposal ? afterReplacement(facts) : facts,
        verify = s.state.projects.find(p => p.id === t.project)?.verify;
    const checks = result ?? inspectPlan(t, rows, env, verify);
    const active = checks.filter(c => c.findings.length);
    if (!active.length) return null;
    const blocked = active.filter(c => c.blocked).length;
    const pending = active.some(c => c.unverified);
    const required = capabilities.filter(k => active.some(c => c.findings.some(f => f.need === k)));
    const first =
        required.find(k => active.some(c => c.findings.some(f => f.need === k && f.blocking))) ?? required[0];
    const revision = t.planRevision ?? 0;
    return (
        <details
            key={revision}
            open={blocked > 0 || (pending && !!required.length)}
            className="preflight"
            data-testid="task-preflight"
        >
            <summary>
                <strong>
                    {tr('preflight.title')}
                    {proposal && ' · ' + tr('qa.onAdoption')}
                </strong>
                {' · '}
                {!!required.length && tr('delivery.conditions', { n: required.length }) + ' · '}
                {tr('qa.affected', { n: active.length })} · {tr('preflight.blocked')} {blocked}
            </summary>
            <div className="preflight-body" tabIndex={0} aria-label={tr('preflight.title')}>
                {first &&
                    (proposal ? (
                        <p className="hint">{tr('qa.recheck')}</p>
                    ) : (
                        <button
                            type="button"
                            className="environment-jump"
                            onClick={() => {
                                target.current?.focus({ preventScroll: true });
                                target.current?.scrollIntoView({ block: 'center' });
                            }}
                        >
                            {tr('qa.environment')}
                        </button>
                    ))}
                {!proposal && !!required.length && (
                    <fieldset
                        className="preflight-controls"
                        disabled={locked}
                        aria-label={tr('qa.environment')}
                    >
                        {required.map(capability => (
                            <div key={capability} className="preflight-control">
                                <Findings
                                    checks={checks}
                                    rows={rows}
                                    include={k => k === capability}
                                    inline
                                />
                                <select
                                    aria-label={needLabel(capability, tr)}
                                    ref={capability === first ? target : undefined}
                                    data-capability={capability}
                                    value={env?.[capability] ?? 'unknown'}
                                    onChange={async e => {
                                        const state = evidence.find(x => x === e.target.value);
                                        if (
                                            locked ||
                                            !state ||
                                            !window.coop.taskAuthority ||
                                            !window.confirm(
                                                [
                                                    t.title,
                                                    tr('qa.current', { n: revision }),
                                                    needLabel(capability, tr),
                                                    tr('preflight.' + state),
                                                    tr('preflight.declare'),
                                                ].join('\n'),
                                            )
                                        )
                                            return;
                                        try {
                                            await window.coop.taskAuthority({
                                                action: 'environment',
                                                task: t.id,
                                                revision,
                                                capability,
                                                state,
                                                confirmed: true,
                                            });
                                            fail(false);
                                        } catch {
                                            fail(true);
                                        }
                                    }}
                                >
                                    {evidence.map(state => (
                                        <option key={state} value={state}>
                                            {tr(
                                                state === 'unknown'
                                                    ? 'preflight.unverified'
                                                    : state === 'forbidden'
                                                      ? 'delivery.forbidden'
                                                      : state === 'unsupported'
                                                        ? 'evidence.unsupported'
                                                        : 'preflight.available',
                                            )}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        ))}
                        {failed && <div role="alert">{tr('cardPlan.stale')}</div>}
                    </fieldset>
                )}
                <Findings
                    checks={checks}
                    rows={rows}
                    include={k => proposal || !required.some(value => value === k)}
                />
            </div>
        </details>
    );
}
