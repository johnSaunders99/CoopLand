import fs from 'node:fs';
import {
    assignmentRounds,
    confirmedProduct,
    current,
    type Assignment,
    type Attempt,
    type Task,
} from '../shared/tasks';
import { blockedByIssue } from '../shared/task-issues';
import { verifyOk } from '../shared/verify';
import { runningWork } from '../shared/work';
import type { RoundProducts } from '../shared/types';
import { tr } from '../shared/i18n';
import type { Service } from './service';
import { fingerprint } from './receipts';

type Selection = NonNullable<Attempt['products']>[number];

export function productTurn(a: Assignment, r: Attempt) {
    const ref = r.products?.at(-1);
    return ref &&
        ref.turn === r.turns.at(-1) &&
        (ref.source === 'plan' ? a.finalProduct === ref.path : !a.finalProduct)
        ? ref
        : undefined;
}

export function canDeclare(t: Task, a: Assignment) {
    return (
        !a.reviewsKey &&
        a.permission !== 'read' &&
        !!a.dependsOn.length &&
        !!a.deliverables.length &&
        !t.assignments.some(b => b.round === a.round && b.finalProduct)
    );
}

function selection(s: Service, t: Task, a: Assignment, r: Attempt, turn: string): Selection | undefined {
    if (a.finalProduct) return { turn, path: a.finalProduct, source: 'plan' };
    if (!canDeclare(t, a)) return;
    const line = finalLine(s, r.thread, turn);
    if (!line || line.length > 16384 || !/^\{\s*"finalProduct"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}$/.test(line))
        return;
    try {
        const { finalProduct } = JSON.parse(line);
        if (a.deliverables.includes(finalProduct)) return { turn, path: finalProduct, source: 'reply' };
    } catch {
        // Malformed prose has no authority.
    }
}

// Only a completed top-level answer, never tool output, nested work or a delta.
// Reject competing declarations, even if the last one looks valid.
function finalLine(s: Service, thread: string, turn: string) {
    const answers =
        s.db.logs[thread]?.filter(
            e =>
                e.threadId === thread &&
                e.turnId === turn &&
                !e.data.parent &&
                e.data.role === 'assistant' &&
                (e.kind === 'message.delta' || e.kind === 'message.done'),
        ) ?? [];
    const e = answers.at(-1);
    if (e?.kind !== 'message.done' || typeof e.data.text !== 'string') return;
    const marker = /^\s*\{\s*"finalProduct"\s*:/m;
    if (
        answers
            .slice(0, -1)
            .some(
                m => m.kind === 'message.done' && typeof m.data.text === 'string' && marker.test(m.data.text),
            )
    )
        return;
    const text = e.data.text.trimEnd();
    const at = text.lastIndexOf('\n') + 1;
    if (marker.test(text.slice(0, at))) return;
    return text.slice(at).trim();
}

// Product identity is intentionally narrower than the approval of an entire
// assignment. Editing a report cannot replace, hide or approve a product.
function inspect(s: Service, t: Task, a: Assignment, r: Attempt, ref: Selection) {
    try {
        if (a.task !== t.id || !r.thread || !ref.turn || current(a) !== r || !r.turns.includes(ref.turn))
            return;
        const owner = s.db.state.threads.find(th => th.id === r.thread);
        if (!owner || owner.task !== t.id || owner.assignment !== a.id || owner.project !== t.project) return;
        const target = s.tasks.scope.declaredFile(t, a, ref.path);
        if (!target) return;
        const stat = fs.lstatSync(target.absolute, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || stat.size <= 0n || stat.mtimeMs < (r.since ?? r.startedAt))
            return;
        const file = [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].map(
            String,
        );
        const version = (attempt: Attempt, selection: Selection) =>
            fingerprint(
                t.id,
                JSON.stringify([
                    t.project,
                    t.goal,
                    a.round,
                    a.id,
                    attempt.id,
                    attempt.thread,
                    selection.turn,
                    selection.source,
                    selection.path,
                    target.identity,
                    target.absolute,
                    file,
                ]),
            );
        if (stat.mtimeMs < r.startedAt) {
            // A report-only revision can keep the exact product pinned by its
            // predecessor. The inherited evidence window alone is not proof.
            const previous = a.attempts.at(-2);
            const prior = previous && productTurn(a, previous);
            if (
                !previous ||
                !prior?.version ||
                prior.path !== ref.path ||
                !['revise', 'continue', 'resume', 'relay'].includes(r.kind) ||
                version(previous, prior) !== prior.version
            )
                return;
        }
        return {
            key: version(r, ref),
            absolute: target.absolute,
            size: Number(stat.size),
            modified: Number(stat.mtimeMs),
        };
    } catch {
        // A revoked root, inaccessible file or any alias fails closed.
    }
}

export function recordProduct(s: Service, t: Task, a: Assignment, r: Attempt) {
    const turn = r.turns.at(-1);
    if (!turn || r.status !== 'completed' || current(a) !== r) return;
    const existing = productTurn(a, r);
    const ref = existing ?? selection(s, t, a, r, turn);
    if (!ref) return;
    const file = inspect(s, t, a, r, ref);
    // A follow-up keeps its attempt. A report-only edit may keep a verified
    // product, but it cannot silently adopt an intervening replacement.
    if (!existing && file && r.turns.length > 1) {
        const start = s.db.logs[r.thread]?.find(
            e => e.threadId === r.thread && e.turnId === turn && e.kind === 'turn.started',
        )?.at;
        const prior = r.products?.at(-1);
        if (
            (!start || file.modified < start) &&
            (!prior?.version || prior.path !== ref.path || inspect(s, t, a, r, prior)?.key !== prior.version)
        ) {
            (r.products ??= []).push(ref);
            if (ref.source === 'plan') r.status = 'missing';
            return;
        }
    }
    // Even a second recordResult from project verification cannot re-pin a replacement.
    if (!existing) (r.products ??= []).push({ ...ref, version: file?.key });
    if (
        (ref.source === 'plan' || confirmedProduct(t, a, r, ref)) &&
        (!file || (existing && existing.version !== file.key))
    )
        r.status = 'missing';
}

export function productChanged(s: Service, t: Task, a: Assignment, r: Attempt) {
    const ref = productTurn(a, r);
    if (ref?.source === 'reply' && !confirmedProduct(t, a, r, ref)) return false;
    if (!ref) return r.products?.at(-1)?.turn === r.turns.at(-1) && !!r.products?.length;
    return !ref.version || ref.version !== inspect(s, t, a, r, ref)?.key;
}

function available(s: Service, t: Task, a: Assignment) {
    const r = current(a);
    if (
        !r ||
        a.recovery ||
        r.stopRequested ||
        !['completed', 'missing'].includes(r.status) ||
        !verifyOk(r.verify) ||
        a.worktree?.state === 'active' ||
        blockedByIssue(t, a.id) ||
        s.active.has(r.thread) ||
        s.db.work[r.thread]?.some(runningWork)
    )
        return;
    return r;
}

function latest(t: Task) {
    if (t.phase === 'active' && !t.roundPreview && !t.roundDraft && !t.draftOffer)
        return assignmentRounds(t)[0];
}

// Append options only to the existing summary. No additional model turn,
// inferred filename, transfer of authority, or grant to read another path.
export function productOptions(s: Service, t: Task) {
    const batch = latest(t);
    if (!batch || batch.assignments.some(a => a.finalProduct) || t.halted) return [];
    return batch.assignments.flatMap(a => {
        const r = available(s, t, a);
        if (!r || r.status !== 'completed' || !canDeclare(t, a)) return [];
        const ref = productTurn(a, r);
        if (ref?.source !== 'reply' || !ref.version || ref.version !== inspect(s, t, a, r, ref)?.key)
            return [];
        const version = ref.version;
        const line = JSON.stringify({ finalProduct: ref.path, version });
        return [{ line, version, assignment: a.id, attempt: r.id, round: batch.round }];
    });
}

export function productPrompt(options: ReturnType<typeof productOptions>) {
    return options.length ? '\n\n' + tr('delivery.confirm') + '\n' + options.map(o => o.line).join('\n') : '';
}

export function confirmProduct(s: Service, t: Task, thread: string, turn: string) {
    const offer = t.productOffer;
    if (
        !offer ||
        offer.thread !== thread ||
        offer.turn !== turn ||
        turn !== t.reportTurn ||
        !s.deliveries.rows.some(
            r =>
                r.kind === 'report' &&
                r.task === t.id &&
                r.thread === thread &&
                r.turn === turn &&
                r.state === 'accepted',
        ) ||
        t.coordinator?.thread !== thread ||
        s.db.work[thread]?.some(runningWork)
    )
        return;
    const owner = s.db.state.threads.find(th => th.id === thread);
    if (
        owner?.role !== 'coordinator' ||
        owner.task !== t.id ||
        owner.project !== t.project ||
        s.db.logs[thread]?.filter(e => e.kind === 'turn.started').at(-1)?.turnId !== turn
    )
        return;
    const line = finalLine(s, thread, turn);
    if (!line) return;
    const chosen = productOptions(s, t).find(o => o.line === line && offer.versions.includes(o.version));
    if (!chosen) return;
    const { version, assignment, attempt, round } = chosen;
    t.productConfirmation = { thread, turn, version, assignment, attempt, round };
}

export function roundProducts(s: Service, t: Task, reveal?: { key: string; show: (path: string) => void }) {
    const batch = latest(t);
    const result: RoundProducts = { round: batch?.round ?? 0, items: [], unavailable: [] };
    if (!batch) return result;
    // Selection precedes all I/O, including reveal. Never switch to another
    // assignment because the chosen product is missing or has been replaced.
    const planned = batch.assignments.filter(a => a.finalProduct);
    if (planned.length > 1) return result;
    const a = planned[0] ?? batch.assignments.find(a => a.id === t.productConfirmation?.assignment);
    const r = a && available(s, t, a);
    if (!a || !r) return result;
    const ref = productTurn(a, r);
    if (
        !a.finalProduct &&
        (!ref || ref.source !== 'reply' || !canDeclare(t, a) || !confirmedProduct(t, a, r, ref))
    )
        return result;
    const file = ref?.version && inspect(s, t, a, r, ref);
    if (!file || file.key !== ref?.version) {
        result.unavailable.push(a.id);
        return result;
    }
    result.items.push({ key: file.key, path: ref.path, assignment: a.id, size: file.size });
    // Never accept a renderer-supplied path and never execute the target.
    if (reveal && reveal.key === file.key) reveal.show(file.absolute);
    return result;
}
