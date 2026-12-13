import type { Island, Permission } from './types';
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
export const workerAccessLabel = (permission: Permission, provider?: Island['provider']) =>
    permission === 'full'
        ? provider === 'acp'
            ? 'models.turbo'
            : 'chat.fullAccess'
        : permission === 'read'
          ? 'collab.read'
          : 'collab.ask';
export const islandPurpose = (i: Island) =>
    i.purpose ??
    (i.provider === 'acp' && i.preset !== 'dsh' && !isAgy(i)
        ? ''
        : tr('collab.purpose.' + (['dsh', 'deepseek'].includes(i.preset ?? '') ? 'deepseek' : i.provider)));
