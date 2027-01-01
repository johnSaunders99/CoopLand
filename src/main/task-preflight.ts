import { publicValue } from './collab-mcp';
import type { Service } from './service';
import { inspectPlan, type Preflight } from '../shared/task-preflight';
import type { Task, Input, Assignment } from '../shared/tasks';
import { tr } from '../shared/i18n';
import { check } from './store';

export function inspect(s: Service, t: Task, rows: readonly Input[] = t.assignments) {
    const project = s.db.state.projects.find(p => p.id === t.project);
    return inspectPlan(t, rows, s.authority?.panel?.facts(t), project?.verify);
}

// Never export the verification command, project, paths or facts for unrelated rows.
export function wireChecks(s: Service, t: Task, rows: Input[], start = 0) {
    return inspect(s, t, rows)
        .slice(start)
        .map(({ key, permission, blocked, unverified, findings }) => ({
            key: publicValue(key) ? key : '—',
            permission,
            blocked,
            unverified,
            findings: findings.map(({ other, ...f }) => ({
                ...f,
                need: publicValue(f.need) ? f.need : 'unknown',
                remedy: f.blocking ? remedies[f.state] : undefined,
            })),
        }));
}
export function proposalChecks(s: Service, t: Task, rows: Input[], assignment?: string, keys?: string[]) {
    const excluded = new Set(t.assignments.filter(a => a.id !== assignment).map(a => a.key));
    return wireChecks(s, t, rows).filter(
        (_, i) => !excluded.has(rows[i].key) && (!keys || keys.includes(rows[i].key)),
    );
}
const remedies: Record<string, string> = {
    review: 'require_human_review',
    unknown: 'supply_current_evidence',
    forbidden: 'use_permitted_host',
    unsupported: 'use_supported_host',
    missing: 'configure_verification',
    read: 'review_output_permission',
    scope: 'align_output_scope',
    collision: 'order_or_separate_outputs',
    dependency: 'resolve_dependency',
};
export function explain(row: Preflight) {
    const f = row.findings.find(f => f.blocking);
    return f
        ? [
              row.key,
              f.need,
              f.source,
              f.index === undefined ? '' : '#' + (f.index + 1),
              f.other,
              tr('preflight.' + f.state),
          ]
              .filter(Boolean)
              .join(' · ')
        : '';
}
export function requireBatch(s: Service, t: Task, rows: Input[]) {
    const checks = inspect(s, t, [...t.assignments, ...rows]).slice(t.assignments.length);
    const problem = checks.find(r => r.blocked);
    check(!problem, problem ? explain(problem) : '');
}
export function checkStart(s: Service, t: Task, a: Assignment, permission = a.permission) {
    const rows = t.assignments.map(x =>
        x === a && (permission === 'read' || a.permission === 'read')
            ? { ...x, permission: 'read' as const }
            : x,
    );
    return inspect(s, t, rows)[t.assignments.indexOf(a)];
}
export function requireStart(s: Service, t: Task, a: Assignment, permission = a.permission) {
    const row = checkStart(s, t, a, permission);
    check(row && !row.blocked, row ? explain(row) : tr('cardPlan.stale'));
}
