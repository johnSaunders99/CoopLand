import { t, type Lang } from './index';
export const locale = (lang: Lang) =>
    ({
        'zh-TW': 'zh-TW',
        'zh-CN': 'zh-CN',
        en: 'en-US',
        fr: 'fr-FR',
        de: 'de-DE',
        es: 'es-ES',
        ja: 'ja-JP',
        ko: 'ko-KR',
    })[lang];
export const num = (lang: Lang, n: number) => new Intl.NumberFormat(locale(lang)).format(n);
export function compact(lang: Lang, n: number) {
    if (n < 10000) return num(lang, n);
    // Keep the existing small units, but choose the next one if rounding would yield 10,000 萬 or 1,000k.
    const scaled = (unit: number) => Math.round(n / (unit / 100)) / 100;
    if (lang.startsWith('zh') || lang === 'ja' || lang === 'ko') {
        const value = scaled(1e4);
        if (value < 1e4) return `${value}${lang.startsWith('zh') ? ' ' : ''}${t(lang, 'unit.tenThousand')}`;
    } else {
        const million = scaled(1e3) >= 1000,
            value = scaled(million ? 1e6 : 1e3);
        if (value < 1000) return num(lang, value) + (lang === 'en' ? '' : ' ') + (million ? 'M' : 'k');
    }
    // Beyond those units use the locale's own scale and spelling, including its rounding at each boundary.
    const fmt = new Intl.NumberFormat(locale(lang), { notation: 'compact', maximumFractionDigits: 2 });
    if (!lang.startsWith('zh')) return fmt.format(n);
    return fmt
        .formatToParts(n)
        .map(p => (p.type === 'compact' ? ' ' : '') + p.value)
        .join('');
}

// Summary-only presentation: keep the exact count in a tooltip; never abbreviate the underlying ledger.
export function tokenSummary(lang: Lang, n: number | undefined, label = (value: string) => value) {
    const exact = label(n == null ? '—' : num(lang, n));
    return n != null && n >= 1e8
        ? { text: label(compact(lang, n)), title: exact }
        : { text: exact, title: undefined };
}
export function duration(lang: Lang, ms: number) {
    ms = Math.max(0, ms);
    const h = Math.floor(ms / 3600000),
        m = Math.floor(ms / 60000);
    return h >= 24
        ? t(lang, 'quota.value1DValue2H', { value1: Math.floor(h / 24), value2: h % 24 })
        : h
          ? t(lang, 'quota.hoursHValue2Min', { hours: h, value2: m % 60 })
          : t(lang, 'quota.minutesMin', { minutes: Math.ceil(ms / 60000) });
}
export const date = (lang: Lang, ms: number, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale(lang), { ...options, hour12: false }).format(ms);
