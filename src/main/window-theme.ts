import { nativeTheme } from 'electron';
import type { Theme } from '../shared/types';

// Match the renderer's light default for older settings without appearance.
export function applyWindowTheme(theme: Theme = 'light') {
    // Island green is a content palette, not a native override. Let Electron track OS changes.
    const source = theme === 'island' ? 'system' : theme;
    if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;

    // Match --paper in chat.css / style.css while the main window waits for its first paint.
    const dark = nativeTheme.shouldUseDarkColors;
    if (theme === 'island') return dark ? '#18231e' : '#f8f8f3';
    return dark ? '#121212' : '#ffffff';
}
