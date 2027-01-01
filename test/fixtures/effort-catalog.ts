import type { Service } from '../../src/main/service';
import type { ModelList } from '../../src/shared/types';

export const acpEffort = { effort: { state: 'available', source: 'acp-config' } } as const;

// For synthetic task engines whose fresh() rows request high. Opt in per fixture;
// never install a provider fallback or renew a production cache.
export function taskCatalog(s: Service, efforts = ['high']) {
    for (const i of s.db.settings.islands) {
        const row: ModelList[number] = { model: 'fixture', default: true, efforts: [...efforts] };
        if (i.provider === 'acp') row.capabilities = acpEffort;
        s.models[i.id] = [row];
    }
}
