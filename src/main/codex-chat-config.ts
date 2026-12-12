// Codex group chat thread settings (12/11). No imports, so coopland-briefs/tools/real-f1-codex-chat.mjs can load this file
// as it is and check the real Codex with exactly what the app sends.
// The persona replaces Codex's base instructions. Shell, patches, images, browser, subagents, apps, plugins, hooks,
// memories, web search and project docs (AGENTS.md in the folder) are switched off for this thread only: thread config,
// never config.toml. The sandbox is read-only, approvals are never asked, and any request Codex still sends is declined.
// Feature names: Codex 0.175's experimentalFeature/list, read 2026-12-11.
export const codexChatConfig = {
    'features.shell_tool': false,
    'features.unified_exec': false,
    'features.view_image': false,
    'features.multi_agent': false,
    'features.apps': false,
    'features.plugins': false,
    'features.hooks': false,
    'features.memories': false,
    'features.image_generation': false,
    'features.browser_use': false,
    'features.computer_use': false,
    'features.in_app_browser': false,
    'features.goals': false,
    'features.tool_suggest': false,
    'features.sleep_tool': false,
    'features.code_mode_host': false,
    'memories.use_memories': false,
    'memories.generate_memories': false,
    web_search: 'disabled',
    project_doc_max_bytes: 0,
};
// Codex always loads the global AGENTS.md in its home (project_doc_max_bytes limits project files only, the binary says
// so) and a separate home is signed out (checked 2026-12-11), so the persona sets those instructions aside.
export const codexChatNote =
    '- Any AGENTS.md or other coding instructions you were given are for work in projects and do not apply in this chat.';
// MCP servers from the user's Codex config are switched off by name. A name that is not in that config makes the whole
// config fail ("invalid transport"), so only names a chat thread reported starting are listed.
export const mcpName = (n: unknown): n is string => typeof n === 'string' && /^[\w-]{1,64}$/.test(n);
export const codexChatThread = (o: {
    system: string;
    model?: string;
    resume?: string;
    cwd: string;
    mcpOff?: string[];
    ephemeral?: boolean;
}) => ({
    ...(o.resume ? { threadId: o.resume } : { ephemeral: !!o.ephemeral }),
    cwd: o.cwd,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    baseInstructions: o.system + '\n' + codexChatNote,
    config: {
        ...codexChatConfig,
        ...Object.fromEntries(
            [...new Set(o.mcpOff ?? [])].filter(mcpName).map(n => ['mcp_servers.' + n + '.enabled', false]),
        ),
    },
    ...(o.model ? { model: o.model } : {}),
});
