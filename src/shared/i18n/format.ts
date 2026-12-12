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
    if (lang.startsWith('zh') || lang === 'ja' || lang === 'ko')
        return `${Number((n / 10000).toFixed(2))}${lang.startsWith('zh') ? ' ' : ''}${t(lang, 'unit.tenThousand')}`;
    const million = n >= 1000000;
    return (
        new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 2 }).format(n / (million ? 1e6 : 1000)) +
        (lang === 'en' ? '' : ' ') +
        (million ? 'M' : 'k')
    );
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
