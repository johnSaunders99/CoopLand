import type { Lang } from './index';
export function pickLanguage(list: readonly string[]): Lang {
    for (const entry of list) {
        const [base, ...parts] = entry.toLowerCase().replace(/_/g, '-').split('-');
        if (
            base === 'en' ||
            base === 'de' ||
            base === 'fr' ||
            base === 'es' ||
            base === 'ja' ||
            base === 'ko'
        )
            return base;
        if (base === 'zh') {
            if (parts.includes('hant')) return 'zh-TW';
            if (parts.includes('hans')) return 'zh-CN';
            if (parts.some(p => ['tw', 'hk', 'mo'].includes(p))) return 'zh-TW';
            if (!parts.length || parts.some(p => ['cn', 'sg'].includes(p))) return 'zh-CN';
        }
    }
    return 'en';
}
