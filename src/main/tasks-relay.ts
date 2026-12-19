import { tr } from '../shared/i18n';
import { cleanPath, type Input } from '../shared/tasks';

type Paths = Pick<Input, 'writeScope' | 'deliverables' | 'brief'>;

// There is no separate report field. Highlight conventional report files without turning a
// reference in the brief into permission to write it, or adding a new required deliverable.
function reportPaths(a: Paths) {
    const reports = new Set(
        [...a.deliverables, ...a.writeScope].filter(
            p => !p.endsWith('/') && /^docs\/reports\/|(?:^|[\/_.-])report\.(?:md|html?)$/i.test(p),
        ),
    );
    // Older briefs sometimes named the report only in prose. Keep project-relative references
    // even if the user shortened the editable summary, but never copy the entire conversation.
    const refs =
        /([`"'])(docs\/reports\/[^\r\n`"']+)\1|(?<![\w/:.-])docs\/reports\/[\p{L}\p{N}._/-]+\.(?:md|html?)\b/giu;
    for (const [raw, , quoted] of a.brief.replaceAll('\\', '/').matchAll(refs)) {
        const ref = quoted ?? raw;
        try {
            const p = cleanPath(ref, true);
            if (p === ref) reports.add(p);
        } catch {
            // Not a project path.
        }
    }
    return [...reports];
}

// Attach the approved paths at delivery, after edits and outside the clipped conversation history.
export function assignmentHandoff(a: Paths, message: string) {
    const reports = reportPaths(a);
    if (!a.writeScope.length && !a.deliverables.length && !reports.length) return message;
    const section = [
        '## ' + tr('relay.assignmentPaths'),
        '- ' + tr('task.writablePaths') + ' (writeScope)' + tr('punct.colon') + JSON.stringify(a.writeScope),
        '- ' +
            tr('task.deliverables') +
            ' (deliverables)' +
            tr('punct.colon') +
            JSON.stringify(a.deliverables),
        reports.length ? '- ' + tr('relay.reportPaths') + tr('punct.colon') + JSON.stringify(reports) : '',
    ]
        .filter(Boolean)
        .join('\n');
    return message.endsWith(section) ? message : message + '\n\n' + section;
}
