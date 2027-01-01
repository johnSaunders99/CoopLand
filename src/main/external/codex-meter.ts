import type { Counts } from '../../shared/types';
import type { Run } from '../providers/types';
import { counter, increments } from './guards';

// One boundary per local turn. The provider's counters are cumulative across all
// clients of the session, whereas the normalizer consumes one turn's delta.
export class CodexMeter {
    private base?: Counts;
    private started = false;
    constructor(
        private r: Run,
        private save: () => void,
    ) {
        this.base = r.thread.baseline;
    }
    begin() {
        this.started = true;
        if (this.base) this.r.n.baseline = this.base;
        // A crash or a turn without a reading must leave a gap, not an old
        // starting point that will bill two turns to the next message.
        delete this.r.thread.baseline;
        this.save();
    }
    accepts(m: any) {
        const { r } = this,
            p = m.params;
        if (!this.started) {
            if (m.method === 'thread/tokenUsage/updated' && p?.threadId === r.thread.remote)
                this.base = counter(p.tokenUsage?.total);
            return false;
        }
        const turn = p?.turnId ?? p?.turn?.id;
        if (m.method === 'turn/started' && r.compact && !r.remoteTurn) return true;
        if (!r.remoteTurn || (turn != null && turn !== r.remoteTurn)) return false;
        if (m.method !== 'thread/tokenUsage/updated') return true;
        if (!turn || p.threadId !== r.thread.remote) return false;
        const next = counter(p.tokenUsage?.total);
        r.thread.baseline = next;
        this.save();
        if (increments(this.base, next)) return true;
        // Keep context occupancy, but no historical totals, live or final. The
        // next local turn may use this last counter, never this same one.
        this.base = undefined;
        if (p.tokenUsage) r.n.codex({ ...m, params: { ...p, tokenUsage: { ...p.tokenUsage, total: null } } });
        return false;
    }
}
