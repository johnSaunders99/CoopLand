import { compact, num, duration, date } from './format';
import { zhTW } from './zh-TW';
import { zhCN } from './zh-CN';
import { en } from './en';
import { fr } from './fr';
import { de } from './de';
import { es } from './es';
import { ja } from './ja';
import { ko } from './ko';
export const languages = ['zh-TW', 'zh-CN', 'en', 'fr', 'de', 'es', 'ja', 'ko'] as const;
export type Lang = (typeof languages)[number];
export const languageNames: Record<Lang, string> = {
    'zh-TW': '繁體中文',
    'zh-CN': '简体中文',
    en: 'English',
    fr: 'Français',
    de: 'Deutsch',
    es: 'Español',
    ja: '日本語',
    ko: '한국어',
};
export const catalogs = { 'zh-TW': zhTW, 'zh-CN': zhCN, en, fr, de, es, ja, ko };
export type Msg = { code: string; args?: Record<string, string | number | Msg> };
const authored = new WeakSet<Msg>();
export const isAuthored = (m: unknown): m is Msg => !!m && typeof m === 'object' && authored.has(m as Msg);
export const msg = (code: keyof typeof zhTW, args?: Msg['args']): Msg => {
    const m = args ? { code, args } : { code };
    authored.add(m);
    return m;
};
export function t(lang: Lang, key: string, args?: Msg['args']): string {
    if (typeof args?.value === 'number') {
        const n = args.value;
        if (key === 'format.compact') return compact(lang, n);
        if (key === 'format.number') return num(lang, n);
        if (key === 'format.duration') return duration(lang, n);
        if (key === 'format.date')
            return date(lang, n, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }
    const template = (catalogs[lang] as Record<string, string>)[key] ?? key;
    return template.replace(/\{(\w+)\}/g, (whole, k) => {
        const v = args?.[k];
        return v == null ? whole : typeof v === 'object' ? say(lang, v) : String(v);
    });
}
export const tn = (lang: Lang, key: string, n: number, args?: Msg['args']) =>
    t(lang, key + '.' + (new Intl.PluralRules(lang).select(n) === 'one' ? 'one' : 'other'), { ...args, n });
export function say(lang: Lang, m: Msg | string): string {
    if (typeof m === 'string') return m;
    return typeof m.args?.n === 'number' && Object.hasOwn(catalogs[lang], m.code + '.other')
        ? tn(lang, m.code, m.args.n, m.args)
        : t(lang, m.code, m.args);
}
export function text(lang: Lang, obj: object, field: string): string {
    const v = obj as Record<string, unknown>;
    const m = v[field + 'Msg'];
    return m && typeof m === 'object' && 'code' in m ? say(lang, m as Msg) : String(v[field] ?? '');
}
export function fields<F extends string>(field: F, m: Msg | string) {
    return (
        typeof m === 'string' ? { [field]: m } : { [field]: say('zh-TW', m), [field + 'Msg']: m }
    ) as Record<F, string> & Partial<Record<`${F}Msg`, Msg>>;
}
// Each Electron process has one workspace and one active interface language.
let active: Lang = 'zh-TW';
export const setLanguage = (lang: Lang) => {
    active = lang;
};
export const language = () => active;
export const tr = (key: string, args?: Msg['args']) => t(active, key, args);
// Protocol IDs stay unchanged in selections, records and provider requests.
export const effortMessage = (value: string) => (value === 'persistent' ? msg('effort.persistent') : value);
export const effortLabel = (value: string, lang: Lang = active) => say(lang, effortMessage(value));
export const resumeMessage = (lang: Lang, s: string) =>
    languages.some(l => t(l, 'quota.resumeText') === s) ? t(lang, 'quota.resumeText') : s;
export const htmlLanguage = (l: Lang) => (l === 'zh-TW' ? 'zh-Hant-TW' : l === 'zh-CN' ? 'zh-Hans-CN' : l);

export const concat = (first: string | number | Msg, ...tail: (string | number | Msg)[]): Msg =>
    tail.reduce<Msg>(
        (a, b) => msg('message.concat', { first: a, second: b }),
        typeof first === 'object' ? first : msg('message.literal', { value: first }),
    );
export function listText(lang: Lang, obj: object, field: string): string[] {
    const v = obj as Record<string, unknown>;
    return (
        (v[field + 'Msg'] as Msg[] | undefined)?.map(m => say(lang, m)) ??
        (v[field] as string[] | undefined) ??
        []
    );
}

export class MessageError extends Error {
    constructor(readonly messageMsg: Msg) {
        super(say(language(), messageMsg));
    }
}
export const errorValue = (e: unknown): Msg | string =>
    e instanceof MessageError ? e.messageMsg : e instanceof Error ? e.message : String(e);

// Preserve the count, not the grammatical form of the language used at write time.
type PluralKeys<K> = K extends `${infer Base}.other` ? Base : never;
export type PluralKey = PluralKeys<keyof typeof zhTW>;
export const counted = (code: PluralKey, n: number, args?: Msg['args']): Msg => {
    const m = { code, args: { ...args, n } };
    authored.add(m);
    return m;
};
export const countText = (key: PluralKey, n: number, args?: Msg['args']) => tn(language(), key, n, args);
export const tokens = (n: number | null | undefined, value: string) =>
    countText('count.tokens', n ?? 2, { value });
export function trayTip(lang: Lang, open: number, running: number) {
    const active = tn(lang, 'count.active', running);
    return open
        ? t(lang, 'tray.tipAttention', { attention: tn(lang, 'attention', open), active })
        : t(lang, 'tray.tip', { active });
}
