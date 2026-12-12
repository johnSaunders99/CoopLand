import type { State } from '../types';
import type { Thread } from '../types';
import { t, say, concat, msg, type Msg, type Lang } from './index';
const old: Record<string, string> = {
    草稿: 'draft',
    完成: 'done',
    額度暫停: 'paused',
    進行中: 'running',
    待驗收: 'review',
    缺交付物: 'missing',
    失敗: 'failed',
    已停止: 'stopped',
    排隊中: 'queued',
    可派工: 'ready',
};
export function legacySignature(s: string) {
    try {
        const rows = JSON.parse(s);
        if (
            !Array.isArray(rows) ||
            !rows.every(r => Array.isArray(r) && r.length === 3 && typeof r[2] === 'string')
        )
            return s;
        let changed = false;
        for (const r of rows) {
            const v = r[2].startsWith('等 ') ? 'blocked' : old[r[2]];
            if (typeof v === 'string') {
                changed = true;
                r[2] = v;
            }
        }
        return changed ? JSON.stringify(rows) : s;
    } catch {
        return s;
    }
}
export const legacyInboxKey = (s: string) =>
    s.replace(/^(taskDone:[^:]+:)(.*)$/s, (_, prefix, sig) => prefix + legacySignature(sig));
export function migrateState(s: State) {
    let changed = false;
    for (const task of s.tasks ?? []) {
        for (const f of ['finishedReport', 'reportedSignature'] as const) {
            const v = task[f];
            if (v && legacySignature(v) !== v) {
                task[f] = legacySignature(v);
                changed = true;
            }
        }
        for (const a of task.assignments)
            for (const r of a.attempts)
                if (!r.errorMsg && r.error === '中斷（App 關閉）') {
                    r.errorMsg = { code: 'appClosed' };
                    changed = true;
                }
    }
    for (const th of s.threads) {
        const task = s.tasks?.find(q => q.id === th.task);
        if (th.titleIsCustom || th.titleMsg) continue;
        if (
            th.title === '新對話' ||
            (th.role === 'coordinator' && task && th.title === task.title + ' · 協調者')
        ) {
            th.title = '';
            changed = true;
        }
    }
    return changed;
}
export const threadTitle = (lang: Lang, state: State, th: Thread) =>
    th.titleMsg
        ? say(lang, th.titleMsg)
        : th.title ||
          (th.role === 'coordinator'
              ? (state.tasks.find(q => q.id === th.task)?.title ?? '') + t(lang, 'engine.coordinator')
              : t(lang, 'thread.new'));

// M5 stored no provenance for these specific App-owned labels. Never translate a prefix or guess a bucket name.
const fixedQuota = new Map([
    ['每週', 'quota.weekly'],
    ['5 小時', 'quota.5Hours'],
]);
export function legacyQuotaWindow(w: { label: string; labelMsg?: import('./index').Msg }) {
    const code = fixedQuota.get(w.label);
    if (!w.labelMsg && code) w.labelMsg = { code };
}
const fixedActivity = new Map([
    ['完成', 'chat.done'],
    ['已停止', 'inbox.stopped'],
    ['中斷（App 關閉）', 'appClosed'],
    ['待命', 'activity.idle'],
    ['等待回應', 'provider.waitingForResponse'],
    ['正在回覆', 'activity.replying'],
    ['思考中', 'activity.thinking'],
    ['正在搜尋', 'activity.searching'],
    ['正在查資料', 'activity.lookingUpInformation'],
    ['正在啟動 Codex', 'provider.startingCodex'],
    ['連線中…', 'provider.connecting'],
    ['正在跑測試', 'activity.runningTests'],
    ['建立檢查點…', 'activity.checkpoint'],
]);
// Activity.apply in M5 formed these terminal labels solely from an App-owned prefix and a fixed category.
const fixedFailure = new Map<string, Msg>(
    Object.entries({
        '出錯：額度': 'kind.quota',
        '出錯：登入': 'kind.signIn',
        '出錯：網路': 'kind.network',
        '出錯：異常結束': 'relay.unexpectedExit',
        '出錯：協定': 'kind.protocol',
        '出錯：其他': 'inbox.other',
    }).map(([raw, code]) => [raw, concat(msg('chat.error'), { code })]),
);
export function activityMessage(d: { label: string; labelMsg?: import('./index').Msg }) {
    if (d.labelMsg) return d.labelMsg;
    const code = fixedActivity.get(d.label);
    return code ? { code } : (fixedFailure.get(d.label) ?? d.label);
}
