import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, parseVersion, verifiedCli } from '../../shared/cli-versions';
import { MessageError, msg } from '../../shared/i18n';
import {
    keys,
    type AcpInfo,
    type Counts,
    type ExternalActions,
    type ExternalRow,
    type Thread,
} from '../../shared/types';
import { codexCounts } from '../providers/normalize';
import type { AcpConfig } from '../providers/acp-config';

export function requireSession(
    ok: unknown,
    code: Extract<Parameters<typeof msg>[0], `external.${string}`> = 'external.badSession',
): asserts ok {
    if (!ok) throw new MessageError(msg(code));
}
export function nativeLink(t?: Thread) {
    return t?.externalOrigin && t.externalOrigin.attachMode !== 'handoff' ? t.externalOrigin : undefined;
}
// RPC messages can contain paths, command output or the original prompt. Only relay
// our own diagnostics across the picker boundary or through a failed reconnect.
export function sessionError(e: unknown) {
    if (e instanceof MessageError && e.messageMsg.code.startsWith('external.')) return e;
    switch ((e as { code?: number })?.code) {
        case -32601:
            return new MessageError(msg('external.methodMissing'));
        case -32002:
            return new MessageError(msg('external.wrongSurface'));
        case -32603:
            return new MessageError(msg('external.notFound'));
        default:
            return new MessageError(msg('external.failed'));
    }
}
export const validRemote = (id: unknown): id is string =>
    typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,199}$/.test(id);

// Resolve only the local project. Never stat a path (or network share) supplied by a provider.
export function projectRoot(cwd: string) {
    try {
        if (!path.isAbsolute(cwd)) throw Error();
        const real = fs.realpathSync.native(cwd);
        if (fs.statSync(real).isDirectory()) return real;
    } catch {
        /* The project could have been moved while the picker was open. */
    }
    throw new MessageError(msg('external.mismatch'));
}
export function sameFolder(value: unknown, root: string) {
    if (typeof value !== 'string' || /[\0-\x1f]|(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(value)) return false;
    const folder = process.platform === 'win32' ? value.replace(/^\/(?=[a-z]:\/)/i, '') : value;
    if (process.platform === 'win32' && (!/^(?:[a-z]:[\\/]|\\\\)/i.test(folder) || /~\d/.test(folder)))
        return false;
    const fold = (v: string) => (process.platform === 'win32' ? v.toLowerCase() : v);
    return path.isAbsolute(folder) && fold(path.resolve(folder)) === fold(path.resolve(root));
}

export const unavailable: ExternalActions = {
    list: false,
    view: false,
    resume: false,
    fork: false,
    handoff: true,
};
export function acpCapabilities(caps: any): NonNullable<AcpInfo['sessionCapabilities']> {
    const has = (k: string) => {
        const v = caps?.sessionCapabilities?.[k];
        return v === true || (!!v && typeof v === 'object' && !Array.isArray(v));
    };
    return {
        list: has('list'),
        load: caps?.loadSession === true,
        resume: has('resume'),
        fork: has('fork'),
        close: has('close'),
    };
}
export function acpActions({
    list,
    load,
    resume,
    fork,
}: ReturnType<typeof acpCapabilities>): ExternalActions {
    // A fork must be reopenable by the turn adapter after the isolated picker is gone.
    return { list, view: list && load, resume: list && resume, fork: list && fork && resume, handoff: true };
}

export function dshAccount(s: AcpConfig, model?: string) {
    const m = s.options.get('model');
    return m?.options.some(o => o.group === 'deepseek-account' && o.value === (model || m.currentValue));
}
export function checkAcpRoute(s: AcpConfig, preset?: string, model?: string) {
    if (preset === 'dsh') requireSession(dshAccount(s, model), 'external.chooseRoute');
}

export function checkIdle(row: Pick<ExternalRow, 'activity'>) {
    requireSession(row.activity === 'unknown' || row.activity === 'idle', 'external.externalBusy');
}
export const interactive = ['cli', 'vscode', 'appServer'];
export function codexSessions(version?: string) {
    const current = version && parseVersion(version);
    return !!current && compareVersions(current, parseVersion(verifiedCli.codex)!) >= 0;
}
export function codexActivity(status: any): ExternalRow['activity'] {
    const flags = Array.isArray(status?.activeFlags) ? status.activeFlags : [];
    if (flags.includes('waitingOnApproval')) return 'approval';
    if (flags.includes('waitingOnUserInput')) return 'input';
    if (status?.type === 'active' || flags.length) return 'active';
    return status?.type === 'idle' ? 'idle' : 'unknown';
}
export function checkCodexThread(t: any, expected: string, root: string) {
    requireSession(validRemote(expected) && t?.id === expected && !t.parentThreadId && !t.ephemeral);
    requireSession(interactive.includes(t.source) && sameFolder(t.cwd, root), 'external.mismatch');
    checkIdle({ activity: codexActivity(t.status) });
    requireSession(t.status?.type !== 'systemError', 'external.unavailable');
}
export function checkCodexAccess(reply: any, root: string, policy: string, sandbox: string) {
    requireSession(sameFolder(reply.cwd, root), 'external.mismatch');
    const expected =
        sandbox === 'workspace-write'
            ? 'workspaceWrite'
            : sandbox === 'read-only'
              ? 'readOnly'
              : 'dangerFullAccess';
    const actual = reply.sandbox;
    requireSession(
        reply.approvalPolicy === policy && reply.approvalsReviewer === 'user' && actual?.type === expected,
        'external.unsafeMode',
    );
    if (expected !== 'dangerFullAccess') {
        requireSession(actual.networkAccess === false, 'external.unsafeMode');
        if (expected === 'workspaceWrite')
            requireSession(
                Array.isArray(actual.writableRoots) &&
                    actual.writableRoots.every((folder: unknown) => sameFolder(folder, root)),
                'external.unsafeMode',
            );
    }
}

// Only a complete, self-consistent counter can anchor subtraction. A partial or reset
// reading must not make the rest of the session look like one very expensive turn.
export function counter(raw: any): Counts | undefined {
    if (
        !raw ||
        ![
            raw.inputTokens,
            raw.cachedInputTokens,
            raw.cacheWriteInputTokens,
            raw.outputTokens,
            raw.reasoningOutputTokens,
            raw.totalTokens,
        ].every(n => Number.isSafeInteger(n) && n >= 0) ||
        raw.cachedInputTokens + raw.cacheWriteInputTokens > raw.inputTokens ||
        raw.reasoningOutputTokens > raw.outputTokens ||
        raw.inputTokens + raw.outputTokens !== raw.totalTokens
    )
        return;
    return codexCounts(raw);
}
export function increments(start: Counts | undefined, end: Counts | undefined) {
    return (
        !!start &&
        !!end &&
        keys.every(k => Number.isSafeInteger(start[k]) && start[k] >= 0 && end[k] >= start[k])
    );
}
