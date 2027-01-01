import { legacyInboxKey } from '../shared/i18n/legacy';
import { tr, fields, language, tn, t, text, type Msg, type Lang, msg } from '../shared/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { atomic, uuid } from './store';
import type { InboxItem, Target, Settings } from '../shared/types';
import { kindLabels } from '../shared/types';
export type Entry = Omit<InboxItem, 'at' | 'id' | 'state'>;
const completionThread = (i: Entry) =>
    i.kind === 'done' && !i.task && !i.assignment && !i.attempt ? i.thread : undefined;
export function seen(i: Entry, target: Target) {
    return (
        (target.type === 'thread' &&
            !i.attempt &&
            ['done', 'failed', 'limit'].includes(i.kind) &&
            i.thread === target.id) ||
        (target.type === 'task' && i.kind === 'taskDone' && i.task === target.id)
    );
}
export class Inbox {
    items: InboxItem[];
    private retired: Set<string>;
    private file: string;
    constructor(
        root: string,
        private created: (item: InboxItem) => void,
    ) {
        this.file = path.join(root, 'inbox.json');
        const data = fs.existsSync(this.file)
            ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
            : { items: [], retired: [] };
        const before = JSON.stringify(data);
        this.items = data.items;
        for (const i of this.items) i.key = legacyInboxKey(i.key);
        this.retired = new Set((data.retired as string[]).map(legacyInboxKey));
        // Older inboxes can contain hundreds of completions per thread. Append order
        // also resolves timestamp ties, and a later, already viewed turn counts too.
        const latest = new Map<string, InboxItem>();
        for (const i of this.items) {
            const thread = completionThread(i);
            if (thread) {
                const prior = latest.get(thread);
                if (prior?.state === 'open') this.finish(prior, 'auto');
                latest.set(thread, i);
            }
            if (i.state !== 'open') continue;
            if (['approval', 'question'].includes(i.kind))
                this.finish(i, 'auto', msg('tray.theTurnWasInterruptedOnRestartThis'));
            else if (['stuck', 'loop'].includes(i.kind)) this.finish(i, 'auto');
        }
        if (
            !fs.existsSync(this.file) ||
            before !== JSON.stringify({ items: this.items, retired: [...this.retired] }) ||
            this.items.filter(i => i.state !== 'open').length > 500
        )
            this.save();
    }
    save() {
        const old = this.items
            .filter(i => i.state !== 'open')
            .reverse()
            .sort((a, b) => b.closedAt! - a.closedAt!)
            .slice(500);
        if (old.length) {
            for (const i of old) this.retired.add(i.key);
            this.items = this.items.filter(i => !this.retired.has(i.key));
        }
        atomic(this.file, { items: this.items, retired: [...this.retired] });
    }
    forget(thread: string, receipts: Set<string>) {
        this.items = this.items.filter(i => {
            if (i.thread !== thread && !(i.receipt && receipts.has(i.receipt))) return true;
            // NoticeQueue may still hold this object during its two-second debounce.
            if (i.state === 'open') this.finish(i, 'auto');
            return false;
        });
        for (const k of this.retired)
            if (k.split(':').includes(thread) || (k.startsWith('delivery:') && receipts.has(k.slice(9))))
                this.retired.delete(k);
        this.save();
    }
    has(key: string) {
        return this.retired.has(key) || this.items.some(i => i.key === key);
    }
    add(e: Entry, viewed = false) {
        if (this.has(e.key)) return false;
        // Only a new key can supersede a reminder. Close in place so NoticeQueue
        // skips its pending reference, and persist both changes in the same save.
        const thread = completionThread(e);
        if (thread)
            for (const prior of this.items)
                if (prior.state === 'open' && completionThread(prior) === thread) this.finish(prior, 'auto');
        const i: InboxItem = { ...e, id: uuid(), at: Date.now(), state: 'open' };
        this.items.push(i);
        if (viewed) this.finish(i, 'user');
        this.save();
        if (!viewed) this.created(i);
        return true;
    }
    revise(i: InboxItem, detail: string | Msg) {
        if (
            typeof detail === 'string'
                ? i.detail === detail
                : JSON.stringify(i.detailMsg) === JSON.stringify(detail)
        )
            return;
        delete i.detailMsg;
        Object.assign(i, fields('detail', detail));
        i.state = 'open';
        delete i.closedAt;
        delete i.closedBy;
        delete i.notifiedAt;
        this.save();
        this.created(i);
    }
    private finish(i: InboxItem, by: 'user' | 'auto', expired?: string | Msg) {
        i.state = expired ? 'expired' : 'closed';
        i.closedAt = Date.now();
        i.closedBy = by;
        if (expired) {
            delete i.detailMsg;
            Object.assign(i, fields('detail', expired));
        }
    }
    close(pred: (i: InboxItem) => boolean, by: 'user' | 'auto' = 'auto', expired?: string | Msg) {
        const xs = this.items.filter(i => i.state === 'open' && pred(i));
        for (const i of xs) this.finish(i, by, expired);
        if (xs.length) this.save();
        return xs.length > 0;
    }
}
export interface Notice {
    title: string;
    body: string;
    keys: string[];
    silent: boolean;
    target: Target;
}
export class NoticeQueue {
    pending: InboxItem[] = [];
    timer?: NodeJS.Timeout;
    constructor(
        private prefs: () => Settings['notify'],
        private focused: () => boolean,
        private emit: (n: Notice) => void,
        private persist: () => void,
        private titleOf: (i: InboxItem) => string = i => text(this.lang(), i, 'title'),
        private lang: () => Lang = language,
    ) {}
    clear() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.pending = [];
    }
    add(i: InboxItem) {
        if (
            i.notifiedAt !== undefined ||
            this.focused() ||
            this.prefs().dnd ||
            this.pending.some(x => x.key === i.key)
        )
            return;
        this.pending.push(i);
        this.timer ??= setTimeout(() => this.flush(), 2000);
    }
    recovered(list: InboxItem[]) {
        const fresh = list.filter(
            i => i.kind === 'delivery' && i.state === 'open' && i.notifiedAt === undefined,
        );
        if (!fresh.length || this.prefs().dnd) return;
        this.emit({
            title: t(this.lang(), 'flow.notice', { n: fresh.length }),
            body: t(this.lang(), 'flow.delivery'),
            keys: fresh.map(i => i.key),
            silent: !this.prefs().sound,
            target: { type: 'inbox' },
        });
        for (const i of fresh) i.notifiedAt = Date.now();
        this.persist();
    }
    flush() {
        const list = this.pending.filter(
            i => i.state === 'open' && !i.deferred && i.notifiedAt === undefined,
        );
        this.clear();
        if (!list.length || this.focused() || this.prefs().dnd) return;
        const i = list[0],
            group = list.length > 1,
            delivery = list.every(x => x.kind === 'delivery'),
            target: Target =
                group || delivery || i.kind === 'removal'
                    ? { type: 'inbox' }
                    : i.thread
                      ? { type: 'thread', id: i.thread }
                      : i.task
                        ? { type: 'task', id: i.task }
                        : { type: 'inbox' };
        this.emit({
            title:
                t(this.lang(), 'brand.prefix') +
                (delivery
                    ? t(this.lang(), 'flow.notice', { n: list.length })
                    : group
                      ? tn(this.lang(), 'attention', list.length)
                      : t(this.lang(), kindLabels[i.kind])),
            body: (group
                ? list.slice(0, 2).map(this.titleOf).join(t(this.lang(), 'punct.list'))
                : this.titleOf(i) + t(this.lang(), 'punct.colon') + text(this.lang(), i, 'detail')
            ).slice(0, 100),
            keys: list.map(i => i.key),
            silent: !this.prefs().sound,
            target,
        });
        for (const x of list) x.notifiedAt = Date.now();
        this.persist();
    }
}
