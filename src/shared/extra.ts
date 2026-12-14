// Extra folders: a project's own list of folders the AI may read and write as part of the project, without the user
// naming them every time. Claude Code gets them as --add-dir (it lists them in its own system prompt); Codex gets them
// as writable roots; Codex and ACP islands are also told once per conversation, and again when the list changes.
export const extraLimit = 10;

// What a conversation was last told, so it is told again only after the list changes.
export const extraSignature = (dirs: readonly string[]) => dirs.join('\n');

export function extraNote(dirs: readonly string[]) {
    return dirs.length
        ? 'CoopLand: besides the project folder, this project has extra folders. Treat them as part of the project: ' +
              'read and write them when the work needs it, without asking the user for their paths. ' +
              'Your usual permission rules still apply.\n' +
              dirs.map(d => '- ' + d).join('\n')
        : 'CoopLand: this project no longer has extra folders. Work only in the project folder unless the user says otherwise.';
}

// The note to send with this turn, if the conversation has not been told this list yet.
export function extraNotice(dirs: readonly string[], told: string | undefined) {
    const signature = extraSignature(dirs);
    return signature === (told ?? '') ? undefined : { text: extraNote(dirs), signature };
}
