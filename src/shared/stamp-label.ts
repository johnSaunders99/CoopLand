import { t, type Lang } from './i18n';
import type { Stamp } from './flow';
export function stampLabel(lang: Lang, s: Stamp) {
    if ('error' in s) return t(lang, 'flow.' + (s.error === 'failed' ? 'stampFailed' : s.error));
    return t(lang, 'flow.version', {
        commit: s.commit ?? t(lang, 'flow.initial'),
        branch: s.branch ?? t(lang, 'flow.detached'),
        changes:
            !s.tracked && !s.untracked
                ? t(lang, 'flow.clean')
                : t(lang, 'flow.counts', { tracked: s.tracked, untracked: s.untracked }),
    });
}
