import { isDeepStrictEqual } from 'node:util';
import { tr } from '../../shared/i18n';
import { boardReadAck, boardReadRequest, boardReadTool, type BoardReader, validate } from '../collab-mcp';
import type { Run } from './types';
import type { Wire } from './wire';

const requestLifetime = 60_000;
const maxCalls = 1024;
const key = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 256;
const failed = (code: string) => ({
    success: false,
    contentItems: [{ type: 'inputText', text: JSON.stringify({ code, message: tr('collab.boardDenied') }) }],
});
const errors = new Set(['coordinator_required', 'stale_attempt', 'sensitive_result', 'result_too_large']);
const direct = (item: any) =>
    item.type === 'dynamicToolCall' && item.namespace == null && item.tool === boardReadTool.name;
const relay = (item: any) =>
    item.type === 'mcpToolCall' && item.server === 'coopland' && item.tool === boardReadRequest.name;
type Call = { direct: boolean; at: number; until: number; tick: number; args: unknown };
function fresh(call: Call) {
    const now = Date.now(),
        elapsed = performance.now() - call.tick;
    return now >= call.at && now < call.until && elapsed >= 0 && elapsed < call.until - call.at;
}

// One instance per successful turn/start RPC. Neither turn/started notifications
// nor MCP frames can create a binding. The transport, not the tool arguments,
// supplies the thread, turn and item IDs. Keep tombstones until the turn ends.
export class CodexBoardChannel {
    private readonly calls = new Map<string, Call | null>();
    private readonly requests = new Set<string>();
    private readonly localTurn;
    private readonly endpoint;
    constructor(
        private readonly run: Run,
        private readonly wire: Wire,
        private readonly threadId: string,
        private readonly turnId: string,
        private readonly reader: BoardReader,
    ) {
        this.localTurn = run.localTurn;
        this.endpoint = run.collab;
    }

    private origin(wire: Wire, p: any) {
        return wire === this.wire && this.threadId === p.threadId && this.turnId === p.turnId;
    }

    private active() {
        const r = this.run;
        return (
            !this.wire.dead &&
            !r.cancel &&
            !r.n.ended &&
            r.dispatching &&
            this.endpoint === r.collab &&
            this.reader === r.collab?.board &&
            this.localTurn === r.localTurn &&
            this.threadId === r.thread.remote &&
            this.turnId === r.remoteTurn &&
            this.reader.active()
        );
    }

    // Return true only when the MCP completion card must await private delivery.
    observe(wire: Wire, m: any) {
        const p = m.params,
            item = p.item;
        if (!item || !key(item.id) || (!direct(item) && !relay(item)) || !this.origin(wire, p)) return;
        if (m.method === 'item/started' && item.status === 'inProgress') {
            if (this.calls.has(item.id)) {
                this.calls.set(item.id, null);
                return;
            }
            if (this.calls.size >= maxCalls) return;
            this.calls.set(item.id, null);
            if (!this.active()) return;
            const now = Date.now();
            if (!Number.isSafeInteger(p.startedAtMs) || Math.abs(now - p.startedAtMs) >= requestLifetime)
                return;
            try {
                validate(boardReadRequest.name, item.arguments);
            } catch {
                return;
            }
            const until = Math.min(now, p.startedAtMs) + requestLifetime;
            this.calls.set(item.id, {
                direct: direct(item),
                at: now,
                until,
                tick: performance.now(),
                args: item.arguments,
            });
        } else if (m.method === 'item/completed') {
            const call = this.take(item.id, false, item.arguments);
            if (!call || !relay(item) || item.status !== 'completed' || item.error || !this.active()) return;
            // The ack only confirms a successful signal. It cannot select the
            // recipient or prove origin. Never return board data through HTTP.
            if (item.result?.structuredContent?.delivery !== boardReadAck.delivery) return;
            return this.deliver(m, call);
        }
    }

    private deliver(m: any, call: Call) {
        const r = this.run,
            wire = this.wire;
        let data: string;
        try {
            data = this.reader.read(call.args);
        } catch {
            return;
        }
        if (!this.active() || !fresh(call)) return;
        // Never start or retry a turn. The provider must enforce expectedTurnId.
        const text = tr('collab.boardContext') + '\n' + data;
        let settled = false;
        const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (this.active()) r.n.codex(m, false, ok && fresh(call));
        };
        const timer = setTimeout(() => finish(false), call.until - Date.now());
        timer.unref();
        void wire
            .rpc(
                r.thread.id,
                'turn/steer',
                {
                    threadId: this.threadId,
                    expectedTurnId: this.turnId,
                    input: [{ type: 'text', text, text_elements: [] }],
                },
                (ok, res) => finish(ok && (res as { turnId?: string } | undefined)?.turnId === this.turnId),
            )
            .catch(() => finish(false));
        return true;
    }

    private take(id: string, isDirect: boolean, args: unknown) {
        if (!key(id)) return;
        const call = this.calls.get(id);
        if (call || this.calls.size < maxCalls) this.calls.set(id, null);
        if (call && call.direct === isDirect && fresh(call) && isDeepStrictEqual(call.args, args))
            return call;
    }

    private answer(wire: Wire, m: any) {
        const p = m.params;
        if (!this.origin(wire, p)) return failed('coordinator_required');
        // Spend this turn's item even if a host-side check has just failed.
        // Restoring an option must not revive a rejected request.
        const call = this.take(p.callId, true, p.arguments);
        if (!this.active()) return failed('coordinator_required');
        if (
            (!key(m.id) && !Number.isSafeInteger(m.id)) ||
            this.requests.size >= maxCalls ||
            this.requests.has(String(m.id))
        )
            return failed('request_expired');
        this.requests.add(String(m.id));
        if (!call || p.namespace != null || p.tool !== boardReadTool.name) return failed('request_expired');
        try {
            const text = this.reader.read(call.args);
            if (!this.active() || !fresh(call)) return failed('request_expired');
            return { success: true, contentItems: [{ type: 'inputText', text }] };
        } catch (e) {
            return failed(e instanceof Error && errors.has(e.message) ? e.message : 'invalid_request');
        }
    }

    static reply(wire: Wire, owner: string, m: any, channel?: CodexBoardChannel) {
        const result = channel ? channel.answer(wire, m) : failed('coordinator_required');
        wire.write(owner, { id: m.id, result });
    }
}
