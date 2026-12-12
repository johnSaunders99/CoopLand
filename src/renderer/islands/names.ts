import { t, type Lang } from '../../shared/i18n';
const names: Record<string, string> = {
    astra: 'Astra',
    opus: 'Opus',
    gemini: 'Gemini',
    sol: 'Sol',
    fable: 'Fable',
    grok: 'Grok',
    glm: 'GLM',
    deepseek: 'DeepSeek',
    kimi: 'Kimi',
    qwen: 'Qwen',
    mimo: 'MiMo',
    terra: 'Terra',
    luna: 'Luna',
    sonnet: 'Sonnet',
    haiku: 'Haiku',
    // 2026-12-11: Gemini's big form is Carbon and the small one Hydrogen; plain Gemini stays for models not named yet.
    gemini_s: 'Hydrogen',
    carbon: 'Carbon',
    neon: 'Neon',
};
export const characterName = (lang: Lang, key: string) =>
    key === 'deepseek_s' ? t(lang, 'arch.smallDeepSeek') : names[key];
