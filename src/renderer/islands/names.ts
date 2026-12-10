import {t,type Lang} from '../../shared/i18n';
const names:Record<string,string>={astra:'Astra',opus:'Opus',gemini:'Gemini',sol:'Sol',fable:'Fable',grok:'Grok',glm:'GLM',deepseek:'DeepSeek',kimi:'Kimi',qwen:'Qwen',mimo:'MiMo',terra:'Terra',luna:'Luna',sonnet:'Sonnet',haiku:'Haiku'};
export const characterName=(lang:Lang,key:string)=>key==='gemini_s'?t(lang,'arch.smallGemini'):key==='deepseek_s'?t(lang,'arch.smallDeepSeek'):names[key];
