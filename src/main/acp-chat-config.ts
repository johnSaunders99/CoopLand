// F1 group chat over ACP (12/11). Import-free, so the briefs tools can load it.
//
// DeepSeek Harness takes a patch list for one run (`--patch <file>`, never saved to the user's dsh setup). The chat patch
// switches its tool plugins and AGENTS.md loading off and replaces the coding-agent identity with the persona card.
// Plugin ids from `dsh --profile acp --dump-default-config` (12/11). dsh refuses a patch for an id its profile lacks
// ('patch: entry "…" not found'), so a later dsh that renames a plugin makes the chat reply fail with that message
// instead of running with tools on.
export const dshChatTools = [
    'tool-bash',
    'tool-pwsh',
    'tool-jobs',
    'tool-fs',
    'tool-fs-search',
    'tool-skill',
    'tool-agent-team',
    'tool-subagent-control',
    'tool-subagent',
    'tool-subagent-fork',
    'tool-workflow',
    'tool-todo',
    'tool-goal',
    'tool-web',
    'mcp-resources',
    'agent-instructions',
];
// JSON is valid YAML, so the patch file is plain JSON.
export const dshChatPatch = (system: string) =>
    JSON.stringify(
        [
            {
                id: 'system-prompt',
                config: {
                    includeHarnessIdentity: false,
                    includeRuntimeContext: false,
                    personaPrefix: system,
                },
            },
            ...dshChatTools.map(id => ({ id, disabled: true })),
        ],
        null,
        1,
    );
// Antigravity and other ACP agents have no switch for their system prompt or tools over ACP. The persona opens the
// session's first message; the chat runs in an empty folder, every permission request is turned down, and a reply that
// starts any tool is cancelled (group-chat.ts runAcpChat).
export const acpChatNote =
    '- This is a group chat, not a work session. Reply with text only: never use tools, read or write files, run commands or start subagents.';
export const acpChatOpening = (system: string, prompt: string) =>
    `# Who you are in this chat\n${system}\n${acpChatNote}\n\n${prompt}`;
// Tool kinds that are only thinking out loud; anything else is a tool.
export const acpChatThinking = (kind: unknown) => kind === 'think';
