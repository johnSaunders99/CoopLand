import { attachmentContext, checkedFiles } from './chat-images';
import type { DiscussionFiles } from '../shared/attachments';
import { modelEfforts, modelEntry } from '../shared/agents';
import { t, tr } from '../shared/i18n';
import {
    canStartTea,
    teaChoices,
    teaRecipients,
    teaLimits,
    type TeaDraft,
    type TeaPreview,
    type TeaRound,
    type TeaSpeech,
} from '../shared/tea';
import { removalPending, type Island, type Snapshot } from '../shared/types';
import { withDiscussionFolder } from './discussion-folder';
import {
    chatArgs,
    chatEffort,
    codexMcpNames,
    runAcpChat,
    runChat,
    runCodexChat,
    type ChatTurn,
} from './group-chat';
import { check, text, uuid } from './store';

type Context = Pick<Snapshot, 'settings' | 'models' | 'quota' | 'quotaHolds' | 'state' | 'acp'>;
type Deps = {
    snapshot: () => Context;
    push: (round: TeaRound) => void;
};
type Live = { stop?: () => void; cancelled?: boolean };
const only = (v: unknown, names: string[]): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => names.includes(k));

function draft(v: unknown): TeaDraft {
    check(only(v, ['topic', 'background', 'seats', 'source', 'previous', 'attachments']));
    const { topic, background, seats, source, previous } = v;
    check(typeof topic === 'string' && text(topic, teaLimits.topic) && topic.trim());
    check(typeof background === 'string' && text(background, teaLimits.background));
    check(source === undefined || (typeof source === 'string' && source && text(source, 80)));
    check(
        previous === undefined ||
            (typeof previous === 'string' && previous && text(previous, 80) && background.trim()),
    );
    check(Array.isArray(seats) && seats.length >= (previous ? 1 : 2) && seats.length <= teaLimits.seats);
    check(seats.every(k => typeof k === 'string' && text(k, 2048)) && new Set(seats).size === seats.length);
    const attachments = v.attachments === undefined ? undefined : checkedFiles(v.attachments, true);
    if (attachments)
        check(
            topic.length + background.length + attachmentContext(attachments.files, true).length + 4 <=
                200000,
            tr('thread.messageIsEmptyOrTooLong'),
        );
    return { topic, background, seats: [...seats], source, previous, attachments };
}

function resolve(input: TeaDraft, id: string, s: Context) {
    if (input.source) {
        const origin = s.state.threads.find(t => t.id === input.source);
        check(origin && !removalPending(s.state, origin.id) && canStartTea(origin), tr('tea.restricted'));
    }
    const choices = teaChoices(s);
    const seats = input.seats.map(key => {
        const choice = choices.find(c => c.key === key);
        check(choice, tr('tea.previewChanged'));
        return choice;
    });
    const { attachments, ...fields } = input;
    const recipients = teaRecipients(s, seats);
    if (attachments?.images.length)
        check(
            recipients.some(r => r.images !== false),
            tr('attach.unsupported'),
        );
    const preview: TeaPreview = {
        ...fields,
        ...(attachments && { recipients }),
        id,
        directive: t(s.settings.language, 'tea.directive'),
        seats,
    };
    // Bind the one-use confirmation to these exact local CLI routes without exposing them over IPC.
    const islands = seats.map(c => s.settings.islands.find(i => i.id === c.island)!);
    const signature = JSON.stringify([
        preview,
        islands.map(i => [i.provider, i.name, i.home, i.exe, i.preset, i.args, i.proxyMode]),
    ]);
    return { preview, signature, islands };
}

async function speak(
    root: string,
    ctx: Context,
    round: TeaRound,
    seat: TeaSpeech,
    island: Island,
    live: Live,
    attachments?: DiscussionFiles,
): Promise<ChatTurn> {
    const system = round.directive;
    const images =
        round.recipients?.find(r => r.key === seat.key)?.images === false ? undefined : attachments?.images;
    const context = attachments
        ? attachmentContext(attachments.files, !!attachments.images.length && !images)
        : '';
    const prompt = [round.topic, round.background, context].filter(Boolean).join('\n\n');
    const model = seat.model || undefined;
    const entry = modelEntry(island, ctx.models[island.id], model);
    const effort = chatEffort(entry && modelEfforts(island, entry));
    const options = { live, tea: true, images };
    return withDiscussionFolder(root, ctx.state, island, system, async (cwd, patch) => {
        if (island.provider === 'codex') {
            const mcpOff = await codexMcpNames(island, cwd, system, 1000, live);
            check(!live.cancelled);
            return await runCodexChat(island, { system, model, effort, mcpOff }, cwd, prompt, options);
        }
        if (island.provider === 'claude') {
            const args = chatArgs({ system, model, effort });
            args.push('--no-session-persistence');
            return await runChat(island, args, cwd, prompt, options);
        }
        return await runAcpChat(island, { system, model, patch }, cwd, prompt, options);
    });
}

// This separate, memory-only channel holds at most one pending preview and the latest discussion.
// No group sessions, automatic follow-up turns, work logs or work tools participate.
export class TeaRoom {
    private pending?: { id: string; input: TeaDraft; signature: string; expires: number };
    private round: TeaRound | null = null;
    private active = new Map<TeaSpeech, Live>();
    private closed = false;
    constructor(
        private root: string,
        private deps: Deps,
    ) {}

    preview(value: unknown) {
        check(!this.closed && !this.active.size);
        this.pending = undefined;
        const input = draft(value);
        if (input.previous) {
            const last = this.round;
            check(
                last &&
                    last.id === input.previous &&
                    input.source === last.source &&
                    input.seats.every(key => last.seats.some(seat => seat.key === key)),
            );
        }
        const id = uuid();
        const { preview, signature } = resolve(input, id, this.deps.snapshot());
        this.pending = { id, input, signature, expires: Date.now() + 300000 };
        return preview;
    }

    start(confirm: unknown): TeaRound {
        const pending = this.pending;
        check(
            !this.closed &&
                !this.active.size &&
                pending &&
                only(confirm, ['id', 'consent']) &&
                confirm.id === pending.id &&
                confirm.consent === true,
            tr('tea.previewChanged'),
        );
        this.pending = undefined;
        const ctx = this.deps.snapshot();
        const { preview, signature, islands } = resolve(pending.input, pending.id, ctx);
        check(Date.now() <= pending.expires && signature === pending.signature, tr('tea.previewChanged'));
        const round: TeaRound = {
            ...preview,
            seats: preview.seats.map(seat => ({ ...seat, status: seat.unavailable ?? 'speaking', text: '' })),
        };
        this.round = round;
        round.seats.forEach((seat, n) => {
            if (seat.status !== 'speaking') return;
            const live: Live = {};
            this.active.set(seat, live);
            void speak(this.root, ctx, round, seat, islands[n], live, pending.input.attachments).then(
                reply => this.finish(seat, reply),
                () => this.finish(seat),
            );
        });
        return structuredClone(round);
    }

    private finish(seat: TeaSpeech, reply?: ChatTurn) {
        if (!this.active.delete(seat)) return;
        if (reply?.modelUnavailable) seat.status = 'model';
        else if (reply?.error === 'image') seat.status = 'image';
        else if (reply?.limit) seat.status = 'quota';
        else if (reply?.error?.startsWith('tool:')) seat.status = 'tool';
        else if (!reply || reply.error || !reply.text.trim()) seat.status = 'failed';
        else {
            seat.status = 'done';
            seat.text = reply.text.trim().slice(0, teaLimits.answer);
        }
        this.deps.push(this.read()!);
    }

    stop(id: unknown): TeaRound {
        const round = this.round;
        check(round && id === round.id);
        for (const [seat, live] of this.active) {
            seat.status = 'stopped';
            live.cancelled = true;
            live.stop?.();
        }
        this.active.clear();
        if (!this.closed) this.deps.push(this.read()!);
        return structuredClone(round);
    }

    read() {
        return structuredClone(this.round);
    }

    close() {
        this.closed = true;
        this.pending = undefined;
        if (this.round) this.stop(this.round.id);
    }
}
