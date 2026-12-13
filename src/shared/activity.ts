import { tr, msg, concat, type Msg } from './i18n';
import { categories, type Event } from './types';
export class Activity {
    pending = new Map<string, string | Msg>();
    questions = new Map<string, string>();
    tools = new Map<string, any>();
    signal: Msg | string = msg('activity.idle');
    private get compacting() {
        return typeof this.signal !== 'string' && this.signal.code === 'activity.compacting';
    }
    category = 'other';
    apply(kind: Event['kind'], d: Event['data']) {
        switch (kind) {
            case 'turn.started':
                this.pending.clear();
                this.questions.clear();
                this.tools.clear();
                this.signal = msg('provider.waitingForResponse');
                this.category = 'other';
                break;
            case 'activity':
                this.signal = d.labelMsg ?? d.label;
                break;
            case 'compaction':
                this.signal = msg('provider.waitingForResponse');
                break;
            case 'input.requested':
                this.questions.set(d.id, d.questions[0].header || d.questions[0].question);
                break;
            case 'input.resolved':
                this.questions.delete(d.id);
                break;
            case 'approval.requested':
                this.pending.set(d.id, d.titleMsg ?? d.title);
                break;
            case 'approval.resolved':
                this.pending.delete(d.id);
                break;
            case 'tool.started':
                this.tools.set(d.id, d);
                break;
            case 'tool.done':
                this.tools.delete(d.id);
                break;
            case 'message.delta':
                if (!this.compacting) this.signal = msg('activity.replying');
                break;
            case 'reasoning.delta':
                if (!this.compacting) this.signal = msg('activity.thinking');
                break;
            case 'error':
                this.category = d.category;
                break;
            case 'turn.ended':
                this.pending.clear();
                this.questions.clear();
                this.tools.clear();
                this.signal =
                    d.reasonMsg ||
                    d.reason ||
                    (d.status === 'completed'
                        ? msg('chat.done')
                        : d.status === 'interrupted'
                          ? msg('inbox.stopped')
                          : concat(msg('chat.error'), {
                                code:
                                    categories[d.status === 'limit' ? 'limit' : this.category] ??
                                    categories.other,
                            }));
                break;
        }
        if (this.pending.size)
            return concat(msg('activity.awaitingYourApproval'), [...this.pending.values()][0]);
        if (this.questions.size)
            return concat(msg('activity.awaitingYourAnswer'), [...this.questions.values()][0]);
        if (this.compacting) return this.signal;
        const t = [...this.tools.values()].at(-1);
        if (!t) return this.signal;
        const s = String(t.target || t.title);
        switch (t.type) {
            case 'command':
                return /test|jest/i.test(s)
                    ? msg('activity.runningTests')
                    : concat(msg('activity.running'), s.slice(0, 40));
            case 'fileChange':
                return concat(msg('activity.editing'), s);
            case 'read':
                return concat(msg('activity.reading'), s);
            case 'search':
                return msg('activity.searching');
            case 'web':
                return msg('activity.lookingUpInformation');
            default:
                return t.titleMsg ?? t.title;
        }
    }
}
