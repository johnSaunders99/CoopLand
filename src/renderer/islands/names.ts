import { t, type Lang } from '../../shared/i18n';
import manifest from '../assets/island/island-manifest.json';

const names: Record<string, string> = {
    astra: 'Astra',
    opus: 'Opus',
    sol: 'Sol',
    fable: 'Fable',
    grok: 'Grok',
    glm: 'GLM',
    deepseek: 'DeepSeek Flash',
    deepseek_pro: 'DeepSeek Pro',
    kimi: 'Kimi',
    qwen: 'Qwen',
    mimo: 'MiMo',
    terra: 'Terra',
    luna: 'Luna',
    sonnet: 'Sonnet',
    haiku: 'Haiku',
    gemini_s: 'Hydrogen',
    carbon: 'Carbon',
    neon: 'Neon',
};
// Only skin names are localized; the persisted core keys still identify the same seats.
const skins = new Set<string>();
for (const { key, displayName, group } of manifest.characters) {
    if (group !== 'core') skins.add(key);
    else if (displayName) names[key] = displayName;
}
export function characterName(lang: Lang, key: string) {
    if (key === 'deepseek_s') return t(lang, 'arch.smallDeepSeek');
    return skins.has(key) ? t(lang, 'arch.skin.' + key) : names[key];
}
