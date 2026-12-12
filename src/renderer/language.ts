import { createContext, useContext } from 'react';
import { t, type Lang, type Msg } from '../shared/i18n';
export const LanguageContext = createContext<Lang>('zh-TW');
export function useT() {
    const lang = useContext(LanguageContext);
    return (key: string, args?: Msg['args']) => t(lang, key, args);
}
