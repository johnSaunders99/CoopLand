import type { Island } from './types';
import { isAgy } from './agents';
import { tr } from './i18n';
export const collabDefaults = {
    enabled: true,
    maxWorkers: 3,
    nested: false,
    autoResume: true,
    pairs: [] as string[],
};
export type CollabSettings = typeof collabDefaults;
export const islandPurpose = (i: Island) =>
    i.purpose ??
    (i.provider === 'acp' && i.preset !== 'dsh' && !isAgy(i)
        ? ''
        : tr('collab.purpose.' + (['dsh', 'deepseek'].includes(i.preset ?? '') ? 'deepseek' : i.provider)));
