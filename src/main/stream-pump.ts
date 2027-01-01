import type { Event, Update } from '../shared/types';

// Batch only high-rate display events. Service, accounting and on-disk ordering
// stay synchronous. A boundary always drains older rows before its own delivery.
export function streaming(e: Pick<Event, 'kind' | 'data'>) {
    return (
        e.kind === 'message.delta' ||
        e.kind === 'reasoning.delta' ||
        e.kind === 'tool.output' ||
        e.kind === 'activity' ||
        (e.kind === 'usage' && e.data.scope === 'live')
    );
}

export class StreamPump {
    private rows: Event[] = [];
    private timer?: ReturnType<typeof setTimeout>;
    private chars = 0;
    private background = false;
    private foregroundSpill = false;
    constructor(
        private deliver: (u: Update) => void,
        private foreground: (id: string) => boolean = () => true,
    ) {}
    push = (u: Update) => {
        if (!('event' in u) || !streaming(u.event)) {
            this.flush();
            this.deliver(u);
            return;
        }
        const e = u.event;
        const visible = this.foregroundSpill || this.foreground(e.threadId);
        if (this.background && visible) this.flush();
        this.rows.push(e);
        this.chars += typeof e.data.text === 'string' ? e.data.text.length : 0;
        if (this.rows.length >= 128 || this.chars >= 65536) {
            const fast = visible || (!!this.timer && !this.background);
            this.flush();
            // A capacity split can land between interleaved threads. Keep the
            // synchronous tail on the fast cadence instead of sending a tiny
            // background-only IPC on the very next foreground delta.
            if (fast) {
                this.foregroundSpill = true;
                queueMicrotask(() => {
                    this.foregroundSpill = false;
                });
            }
        } else if (!this.timer) {
            this.background = !visible;
            this.timer = setTimeout(this.flush, visible ? 32 : 96);
        }
    };
    flush = () => {
        this.foregroundSpill = false;
        if (!this.rows.length) return;
        clearTimeout(this.timer);
        this.timer = undefined;
        const stream = this.rows;
        this.rows = [];
        this.background = false;
        this.chars = 0;
        this.deliver(stream.length === 1 ? { event: stream[0] } : { stream });
    };
}
