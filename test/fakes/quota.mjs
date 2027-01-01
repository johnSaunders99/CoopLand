import fs from 'node:fs';
import path from 'node:path';
import { rows } from './tape.mjs';
const file = () => path.join(process.env.COOPLAND_DATA, 'fake-quota.json');
const data = () =>
    fs.existsSync(file()) ? JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^\uFEFF/, '')) : {};
export function exhaust(provider, mode) {
    if (!['limit-reset', 'limit-unknown'].includes(mode)) return false;
    const all = data();
    if (all[provider]?.once) return false;
    all[provider] = {
        usedPct: 100,
        allowed: false,
        resetsAt: Date.now() + (Number(process.env.COOPLAND_FAKE_RESET_MS) || 5000),
        once: mode,
    };
    fs.writeFileSync(file(), JSON.stringify(all));
    return true;
}
function state(p) {
    const x = data()[p] ?? {};
    return x.once && Date.now() >= x.resetsAt
        ? { usedPct: 10, allowed: x.once === 'limit-reset' ? true : null, resetsAt: Date.now() + 604800000 }
        : {
              usedPct: p === 'codex' ? 23 : 22.9,
              allowed: true,
              resetsAt: (Math.floor(Date.now() / 604800000) + 1) * 604800000,
              ...x,
          };
}
export function codexQuota() {
    const x = state('codex'),
        v = rows('codex-appserver-plain').find(r => r.msg.result?.rateLimits).msg.result;
    Object.assign(v.rateLimits.primary, { usedPercent: x.usedPct, resetsAt: x.resetsAt / 1000 });
    v.rateLimitsByLimitId.codex = v.rateLimits;
    v.ordinaryUsageAllowed = x.allowed;
    delete v.accountId;
    v.rateLimitResetCredits = { availableCount: 1 };
    return v;
}
export function claudeQuota() {
    const x = state('claude');
    return Object.hasOwn(x, 'getUsage') ? x.getUsage : namedUsage(x);
}
function namedUsage(x) {
    const v = rows('claude-get-usage').at(-1).msg.response.response;
    v.rate_limits_available = x.allowed !== null;
    v.rate_limits.five_hour.resets_at = new Date(
        x.fiveHourResetsAt ?? (Math.floor(Date.now() / 18000000) + 1) * 18000000,
    ).toISOString();
    Object.assign(v.rate_limits.seven_day, {
        utilization: x.usedPct,
        utilization_precise: x.usedPct,
        resets_at: new Date(x.resetsAt).toISOString(),
        locked_reason: x.allowed === false ? 'quota' : null,
    });
    return v;
}
export function claudeEvent() {
    const q = namedUsage(state('claude')),
        w = q.rate_limits.seven_day;
    return {
        type: 'rate_limit_event',
        rate_limit_info: {
            status: w.locked_reason ? 'rejected' : 'allowed',
            resetsAt: Date.parse(w.resets_at) / 1000,
            unifiedWindows: Object.fromEntries(
                ['five_hour', 'seven_day'].map(k => [
                    k,
                    {
                        utilization: q.rate_limits[k].utilization_precise / 100,
                        resetsAt: Date.parse(q.rate_limits[k].resets_at) / 1000,
                    },
                ]),
            ),
        },
    };
}
