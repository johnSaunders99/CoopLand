import { sensitive } from '../../shared/council-tools';
import type { Event } from '../../shared/types';

// Only the single main document writes these records. Electron scopes localStorage
// to sessionData under the active data root. No IPC snapshots or attachment objects.
export type DraftDisk = Pick<Storage, 'getItem' | 'setItem'>;
export const localDraftDisk: DraftDisk = {
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
};
type Failure = 'unsent' | 'unknown' | 'failed' | 'interrupted' | 'held';
type Original = { id: string; text: string };
type RecordBody = {
    text: string;
    pending?: Original & { owns: boolean };
    recovery?: Original & { state: Failure };
};
type Timer = ReturnType<typeof setTimeout>;
type Slot = RecordBody & {
    revision: number;
    input: number;
    raw?: string | null;
    saved?: string;
    idle?: Timer;
    deadline?: Timer;
    composition?: string;
    afterSave?: () => void;
    issue?: 'private' | 'saveError';
};
export const draftPrefix = 'chat:draft:v1:';
const storageKey = (key: string) => draftPrefix + key;
const states: Failure[] = ['unsent', 'unknown', 'failed', 'interrupted', 'held'];
function safe(text: string) {
    // Bound the shared credential recognizer's email scan on long, unbroken pastes.
    for (let i = 0; i < text.length; i += 256) if (sensitive(text.slice(i, i + 512))) return false;
    return !/(?:\b[a-z]:[\\/]|\\\\[^\\]|file:\/\/|(?:^|[\s"'(])(?:~|\.\.)?\/[^/\s]+\/|(?:password|passwd|secret|api[_-]?key|token)["']?\s*[:=]\s*\S|data:[^,\s]+;base64,)/i.test(
        text,
    );
}
function parse(raw: string | null): RecordBody {
    if (!raw) return { text: '' };
    const { text, pending, recovery, version } = JSON.parse(raw);
    const valid = (item: Original) => typeof item?.text === 'string' && typeof item.id === 'string';
    if (
        !Number.isSafeInteger(version) ||
        typeof text !== 'string' ||
        (pending !== undefined && (!valid(pending) || typeof pending.owns !== 'boolean')) ||
        (recovery !== undefined && (!valid(recovery) || !states.includes(recovery.state)))
    )
        throw Error('Invalid draft');
    return { text, pending, recovery };
}

export function draftText(disk: DraftDisk | undefined, notify: (...keys: string[]) => void) {
    const slots = new Map<string, Slot>(),
        dirty = new Set<string>();
    let serial = 0;
    const slot = (key: string) => {
        let s = slots.get(key);
        if (!s) {
            s = { text: '', revision: ++serial, input: serial };
            if (disk) {
                try {
                    const raw = disk.getItem(storageKey(key));
                    const body = parse(raw);
                    Object.assign(s, body, { raw, saved: JSON.stringify(body) });
                } catch {
                    s.issue = 'saveError';
                }
            }
            slots.set(key, s);
        }
        return s;
    };
    function cancel(s: Slot) {
        clearTimeout(s.idle);
        clearTimeout(s.deadline);
        s.idle = s.deadline = undefined;
    }
    function flush(key: string) {
        if (!disk || !dirty.has(key)) return;
        const s = slot(key);
        cancel(s);
        if (s.composition !== undefined) return;
        const previous = s.issue;
        try {
            const name = storageKey(key);
            const raw = disk.getItem(name);
            // A late writer must not overwrite a later clear, even after an
            // empty -> text -> empty round trip (empty records carry a version).
            if (raw !== (s.raw ?? null)) throw Error('Draft changed');
            const text = safe(s.text) ? s.text : '';
            const pending = s.pending && safe(s.pending.text) ? s.pending : undefined;
            const recovery = s.recovery && safe(s.recovery.text) ? s.recovery : undefined;
            const saved = JSON.stringify({ text, pending, recovery });
            if (saved !== s.saved) {
                const version = raw ? JSON.parse(raw).version + 1 : 1;
                const value = JSON.stringify({ version, text, pending, recovery });
                disk.setItem(name, value);
                s.raw = value;
                s.saved = saved;
            }
            s.issue =
                text !== s.text || pending !== s.pending || recovery !== s.recovery ? 'private' : undefined;
            dirty.delete(key);
            const release = s.afterSave;
            s.afterSave = undefined;
            release?.();
        } catch {
            s.issue = 'saveError';
        }
        if (previous !== s.issue) notify(key);
    }
    function save(key: string, now = true) {
        if (!disk) return;
        const s = slot(key);
        dirty.add(key);
        if (s.composition !== undefined) return;
        if (now) return flush(key);
        clearTimeout(s.idle);
        s.idle = setTimeout(() => flush(key), 800);
        s.deadline ??= setTimeout(() => flush(key), 5000);
    }
    function write(key: string, text: string) {
        const s = slot(key);
        const changed = s.text !== text;
        s.text = text;
        s.revision = ++serial;
        if (s.pending?.owns) s.pending = { ...s.pending, owns: false };
        if (changed || s.pending) save(key, !text);
        notify(key);
    }
    function finish(key: string, id: string, state?: Failure) {
        const s = slot(key);
        if (s.pending?.id !== id) return;
        const { text, owns } = s.pending;
        s.pending = undefined;
        if (state) {
            if (s.recovery?.state === 'held' && !s.text) {
                s.text = s.recovery.text;
                s.revision = ++serial;
            }
            s.recovery = { id, text, state };
        } else if (owns && s.text === text) {
            s.text = '';
            s.revision = ++serial;
        }
        save(key);
        notify(key);
    }
    function ended(e: Event) {
        if (e.kind !== 'turn.ended' || !e.data.draftId) return;
        const { status, delivery, draftId } = e.data;
        const state =
            status === 'completed'
                ? undefined
                : status === 'interrupted'
                  ? 'interrupted'
                  : delivery === 'accepted'
                    ? 'failed'
                    : delivery === 'unsent'
                      ? 'unsent'
                      : 'unknown';
        const s = slot(e.threadId);
        // The terminal event can also follow a lost IPC response. Never apply
        // that event to a newer edit or to the other side of a manual swap.
        if (s.recovery && s.recovery.id === draftId && s.recovery.state === 'unknown') {
            s.recovery = state ? { ...s.recovery, state } : undefined;
            save(e.threadId);
            notify(e.threadId);
        } else finish(e.threadId, draftId, state);
    }
    return {
        read: (key: string) => slot(key).text,
        revision: (key: string) => slot(key).revision,
        input: (key: string) => slot(key).input,
        issue: (key: string) => slot(key).issue,
        recovery: (key: string) => slot(key).recovery,
        composing: (key: string) => slot(key).composition !== undefined,
        write,
        flush,
        ended,
        flushAll: () => dirty.forEach(flush),
        compose(key: string, active: boolean) {
            const s = slot(key);
            if (active) {
                flush(key);
                s.composition = s.text;
            } else {
                s.composition = undefined;
                flush(key);
            }
        },
        leave(key: string) {
            const s = slot(key);
            if (s.composition !== undefined) {
                s.text = s.composition;
                s.composition = undefined;
                notify(key);
            }
            flush(key);
        },
        moveText(from: string, to: string) {
            const a = slot(from),
                b = slot(to);
            if (!b.text && !b.pending && !b.recovery) {
                // Move the last committed value first; the IME can continue on
                // the same textarea while the new thread id replaces its key.
                Object.assign(b, {
                    text: a.composition ?? a.text,
                    revision: a.revision,
                    input: a.input,
                    pending: a.pending,
                    recovery: a.recovery,
                });
                save(to);
                if (a.composition !== undefined) {
                    b.composition = a.composition;
                    b.text = a.text;
                    save(to);
                }
            }
            cancel(a);
            Object.assign(a, {
                text: '',
                revision: ++serial,
                input: serial,
                composition: undefined,
                pending: undefined,
                recovery: undefined,
            });
            if (b.issue === 'saveError') {
                // Do not destroy the last durable copy if migration failed.
                // Retry the destination on blur, but never erase a reused key.
                dirty.delete(from);
                const revision = a.revision;
                b.afterSave = () => {
                    if (a.revision === revision) save(from);
                };
            } else save(from);
        },
        erase(key: string) {
            const s = slot(key);
            const had = !!(s.text || s.pending || s.recovery);
            Object.assign(s, {
                text: '',
                revision: ++serial,
                composition: undefined,
                pending: undefined,
                recovery: undefined,
            });
            save(key);
            return had;
        },
        remember(key: string, text: string, state: 'unsent' | 'unknown') {
            slot(key).recovery = { id: crypto.randomUUID(), text, state };
            save(key);
            notify(key);
        },
        begin(key: string, id: string, text: string, revision: number) {
            const s = slot(key);
            s.pending = { id, text, owns: s.revision === revision && s.text === text };
            save(key);
        },
        reject(key: string, id: string, unknown = false) {
            finish(key, id, unknown ? 'unknown' : 'unsent');
        },
        replay(key: string, rows: readonly Event[]) {
            const s = slot(key);
            if (!s.pending) return;
            const start = rows.find(e => e.kind === 'turn.started' && e.data.draftId === s.pending?.id);
            if (!start) return finish(key, s.pending.id, 'unknown');
            const end = rows.find(e => e.kind === 'turn.ended' && e.turnId === start.turnId);
            if (end) ended({ ...end, data: { ...end.data, draftId: s.pending.id } });
        },
        restore(key: string) {
            const s = slot(key);
            if (!s.recovery || s.composition !== undefined) return;
            const { text, id } = s.recovery;
            s.recovery = s.text && text !== s.text ? { id, text: s.text, state: 'held' } : undefined;
            write(key, text);
            save(key);
        },
        dismiss(key: string) {
            slot(key).recovery = undefined;
            save(key);
            notify(key);
        },
    };
}
