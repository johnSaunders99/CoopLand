import {
    agentFor,
    installCommand,
    isAgy,
    nodeDocs,
    pwshDocs,
    pwshReleases,
    type AgentStatus,
} from './agents';
import { compareVersions, findVersion, parseVersion } from './cli-versions';
import { removalPending, type Island, type ShellInfo, type Snapshot } from './types';

export type SetupPlatform = 'win32' | 'darwin';
export type AcpSetupTarget = 'dsh' | 'antigravity';
export type CheckTone = 'verified' | 'action' | 'warn' | 'unknown' | 'pending';
export type PwshState = 'verified' | 'old' | 'unknown' | 'missing' | 'not_applicable';
export type AcpStageId = 'environment' | 'install' | 'login' | 'redetect' | 'handshake' | 'connect';

export interface GuideLink {
    url: string;
    labelKey: string;
}

export interface GuideCheck {
    id: string;
    labelKey: string;
    state: CheckTone;
    detailKey: string;
    detailParams?: Record<string, string>;
    command?: string;
    link?: GuideLink;
}

export interface GuideStep {
    id: AcpStageId;
    titleKey: string;
    state: CheckTone;
    summaryKey: string;
    summaryParams?: Record<string, string>;
    whereKey?: string;
    command?: string;
    commandKind?: 'agent-install' | 'dsh-web' | 'copy';
    extraCommand?: string;
    extraLabelKey?: string;
    noteKey?: string;
    link?: GuideLink;
    secondaryLink?: GuideLink;
}

export interface ScriptPreview {
    id: string;
    titleKey: string;
    shellKey: string;
    scopeKey: string;
    untouchedKey: string;
    rerunKey: string;
    scriptPath: string;
    body: string;
}

export interface FallbackNote {
    id: string;
    titleKey: string;
    detailKey: string;
    command?: string;
    link?: GuideLink;
}

export interface PwshAssessment {
    state: PwshState;
    version?: string;
    path?: string;
}

export interface PwshGuideModel {
    assessment: PwshAssessment;
    installCommand: string;
    checkCommand: string;
    whereKey: string;
    afterKey: string;
    script: ScriptPreview;
    fallbacks: FallbackNote[];
    docsLink: GuideLink;
    releasesLink: GuideLink;
}

export interface AcpAssessInput {
    target: AcpSetupTarget;
    platform: string;
    status?: AgentStatus;
    detectedText?: string;
    detectError?: string;
    snapshot?: Snapshot;
    island?: Island;
    saved?: boolean;
    hasExistingIsland?: boolean;
}

export interface AcpGuideModel {
    target: AcpSetupTarget;
    platform: SetupPlatform;
    nameKey: string;
    cliBin: string;
    acpCommand: string;
    version?: string;
    checks: GuideCheck[];
    stages: GuideStep[];
    script: ScriptPreview;
    fallbacks: FallbackNote[];
    links: GuideLink[];
    canProbeInApp: boolean;
    probeNeedsSave: boolean;
    probing: boolean;
    liveConnected: boolean;
    handshakeVerified: boolean;
    pathHintKey?: string;
}

export const PWSH_WINGET_COMMAND =
    'winget install --id Microsoft.PowerShell --source winget --installer-type wix';
export const PWSH_CHECK_COMMAND = 'pwsh --version';
export const DSH_NODE_MINIMUM = '24.9.0';
export const DSH_INSTALL_COMMAND = 'npm install -g @deepseek-ai/dsh';
export const DSH_WEB_COMMAND = 'dsh web';
export const DSH_ACP_COMMAND = 'dsh --profile acp';
export const AGY_MINIMUM = '1.5.1';
export const AGY_RECOMMENDED = '1.5.16';
export const AGY_UPDATE_COMMAND = 'agy update';
export const AGY_LOGIN_COMMAND = 'agy';
export const AGY_ACP_LOGIN_COMMAND = 'agy acp --login';
export const AGY_ACP_COMMAND = 'agy acp';

export function normalizeSetupPlatform(platform?: string): SetupPlatform {
    return platform === 'win32' ? 'win32' : 'darwin';
}

export function isPwshApplicable(platform?: string): boolean {
    return platform === 'win32';
}

export function acpTargetForIsland(
    island?: Pick<Island, 'provider' | 'preset' | 'args' | 'exe'>,
): AcpSetupTarget | undefined {
    if (!island || island.provider !== 'acp') return undefined;
    if (island.preset === 'dsh') return 'dsh';
    if (isAgy(island)) return 'antigravity';
    return undefined;
}

function parsePwshMajor(version?: string): number | null {
    if (!version) return null;
    const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-[0-9A-Za-z.-]+)?$/.exec(version.trim());
    return m ? Number(m[1]) : null;
}

export function versionBelow(version: string, floor: string): boolean | null {
    const seen = parseVersion(version),
        want = parseVersion(floor);
    if (!seen || !want) return null;
    return compareVersions(seen, want) < 0;
}

export function assessPwsh(info: ShellInfo | null | undefined, platform: string): PwshAssessment {
    if (!isPwshApplicable(platform)) return { state: 'not_applicable' };
    if (!info || !info.pwsh) return { state: 'missing' };
    const major = parsePwshMajor(info.pwsh.version);
    if (major === null) return { state: 'unknown', path: info.pwsh.path, version: info.pwsh.version };
    if (major < 7) return { state: 'old', path: info.pwsh.path, version: info.pwsh.version };
    return { state: 'verified', path: info.pwsh.path, version: info.pwsh.version };
}

export function pwshPreviewScript(): ScriptPreview {
    const body = [
        '# Read-only PowerShell 7 check (Windows PowerShell 5.1 compatible)',
        '# Does not install software, elevate privileges, or touch credentials.',
        '$paths = @(',
        '  $env:CODEX_POWERSHELL_PATH,',
        '  (Join-Path $env:ProgramFiles "PowerShell\\7\\pwsh.exe"),',
        '  (Join-Path $env:ProgramFiles "PowerShell\\7-preview\\pwsh.exe")',
        ') | Where-Object { $_ -and (Test-Path $_) }',
        'if ($paths) {',
        '  $exe = $paths[0]',
        '  Write-Output ("Found: " + $exe)',
        '  & $exe --version',
        '} else {',
        '  Write-Output "PowerShell 7 was not found in standard paths."',
        '  if (Get-Command winget -ErrorAction SilentlyContinue) {',
        '    Write-Output "Run manually: ' + PWSH_WINGET_COMMAND + '"',
        '  } else {',
        '    Write-Output "winget is unavailable. Download official MSI/ZIP: ' + pwshReleases + '"',
        '  }',
        '}',
        'if (Get-Command pwsh -ErrorAction SilentlyContinue) {',
        '  Write-Output ("PATH pwsh: " + (Get-Command pwsh).Source)',
        '} else {',
        '  Write-Output "pwsh is not in current PATH yet. Open a new terminal and restart CoopLand after installing."',
        '}',
    ].join('\n');
    return {
        id: 'pwsh-win32',
        titleKey: 'setup.scriptTitlePwsh',
        shellKey: 'setup.shellWindows',
        scopeKey: 'setup.scopeReadOnlyPwsh',
        untouchedKey: 'setup.untouchedGeneral',
        rerunKey: 'setup.rerunSafe',
        scriptPath: 'scripts/setup/setup-windows.ps1',
        body,
    };
}

export function buildPwshGuide(info: ShellInfo | null | undefined, platform: string): PwshGuideModel | null {
    const assessment = assessPwsh(info, platform);
    if (assessment.state === 'not_applicable') return null;
    return {
        assessment,
        installCommand: PWSH_WINGET_COMMAND,
        checkCommand: PWSH_CHECK_COMMAND,
        whereKey: 'setup.pwshWhere',
        afterKey: 'setup.pwshAfter',
        script: pwshPreviewScript(),
        docsLink: { url: pwshDocs, labelKey: 'shell.install' },
        releasesLink: { url: pwshReleases, labelKey: 'setup.pwshReleases' },
        fallbacks: [
            {
                id: 'no-winget',
                titleKey: 'setup.fbNoWingetTitle',
                detailKey: 'setup.fbNoWingetBody',
                link: { url: pwshReleases, labelKey: 'setup.pwshReleases' },
            },
            {
                id: 'permissions',
                titleKey: 'setup.fbPermTitle',
                detailKey: 'setup.fbPwshPermBody',
                command: '$env:CODEX_POWERSHELL_PATH = "C:\\path\\to\\pwsh.exe"',
            },
            {
                id: 'path-stale',
                titleKey: 'setup.fbPathTitle',
                detailKey: 'setup.fbPwshPathBody',
                command: PWSH_CHECK_COMMAND,
            },
            {
                id: 'offline-old',
                titleKey: 'setup.fbOfflineVersionTitle',
                detailKey: 'setup.fbPwshOfflineBody',
                link: { url: pwshDocs, labelKey: 'shell.install' },
            },
        ],
    };
}

export function hasCompletedTurn(snapshot: Snapshot | undefined, islandId: string | undefined): boolean {
    if (!snapshot || !islandId) return false;
    for (const thread of snapshot.state.threads) {
        if (thread.island !== islandId || removalPending(snapshot.state, thread.id)) continue;
        const events = snapshot.logs[thread.id];
        if (!events?.length) continue;
        if (events.some(e => e.kind === 'turn.ended' && e.data?.status === 'completed')) return true;
    }
    return false;
}

export function hasAuthFailure(snapshot: Snapshot | undefined, islandId: string | undefined): boolean {
    if (!snapshot || !islandId) return false;
    if (snapshot.loginBlocked?.includes(islandId)) return true;
    let latestCompleted = -1;
    let latestAuthError = -1;
    for (const thread of snapshot.state.threads) {
        if (thread.island !== islandId || removalPending(snapshot.state, thread.id)) continue;
        const events = snapshot.logs[thread.id] ?? [];
        for (const e of events) {
            if (e.kind === 'turn.ended' && e.data?.status === 'completed')
                latestCompleted = Math.max(latestCompleted, e.at);
            if (e.kind === 'error' && e.data?.category === 'auth')
                latestAuthError = Math.max(latestAuthError, e.at);
        }
    }
    return latestAuthError > latestCompleted;
}

export function acpPreviewScript(target: AcpSetupTarget, platform: SetupPlatform): ScriptPreview {
    if (target === 'dsh') {
        if (platform === 'win32') {
            return {
                id: 'dsh-win32',
                titleKey: 'setup.scriptTitleDsh',
                shellKey: 'setup.shellWindows',
                scopeKey: 'setup.scopeReadOnlyDsh',
                untouchedKey: 'setup.untouchedGeneral',
                rerunKey: 'setup.rerunSafe',
                scriptPath: 'scripts/setup/setup-windows.ps1',
                body: [
                    '# Read-only DeepSeek Harness check (Windows PowerShell 5.1+)',
                    '# Does not install packages, read ~/.dsh, or send prompts.',
                    'if (Get-Command node -ErrorAction SilentlyContinue) {',
                    '  Write-Output ("Node: " + (node -v))',
                    '} else {',
                    '  Write-Output "Node.js 24.9+ is missing: ' + nodeDocs + '"',
                    '}',
                    'if (Get-Command dsh -ErrorAction SilentlyContinue) {',
                    '  Write-Output ("dsh: " + (Get-Command dsh).Source)',
                    '  dsh --version',
                    '  Write-Output "Login/key UI: run `dsh web` manually (Settings -> Models)."',
                    '  Write-Output "ACP check (stdio): node scripts/setup/verify-acp.mjs --target dsh"',
                    '} else {',
                    '  Write-Output "dsh not found. Install manually: ' + DSH_INSTALL_COMMAND + '"',
                    '}',
                ].join('\n'),
            };
        }
        return {
            id: 'dsh-darwin',
            titleKey: 'setup.scriptTitleDsh',
            shellKey: 'setup.shellMac',
            scopeKey: 'setup.scopeReadOnlyDshMac',
            untouchedKey: 'setup.untouchedGeneral',
            rerunKey: 'setup.rerunSafe',
            scriptPath: 'scripts/setup/setup-macos.sh',
            body: [
                '#!/usr/bin/env sh',
                '# Read-only DeepSeek Harness check (macOS Terminal vs Finder/Dock PATH)',
                '# Does not install packages, read ~/.dsh, or send prompts.',
                'printf "Node: "; command -v node >/dev/null 2>&1 && node -v || echo "missing (need 24.9+)"',
                'if command -v dsh >/dev/null 2>&1; then',
                '  DSH_PATH="$(command -v dsh)"',
                '  echo "dsh: $DSH_PATH"',
                '  dsh --version',
                '  case "$DSH_PATH" in',
                '    "$HOME/.local/bin/"*|/opt/homebrew/bin/*|/usr/local/bin/*|"$HOME/.npm-global/bin/"*|"$HOME/.volta/bin/"*|"$HOME/.bun/bin/"*)',
                '      echo "Finder/Dock PATH: standard folder detected." ;;',
                '    *)',
                '      echo "Note: $DSH_PATH is outside standard Finder/Dock folders. Add it to login shell PATH or paste into Island Settings." ;;',
                '  esac',
                '  echo "Login/key UI: run `dsh web` manually (Settings -> Models)."',
                '  echo "ACP check (stdio): node scripts/setup/verify-acp.mjs --target dsh"',
                'else',
                '  echo "dsh not found. Install manually: ' + DSH_INSTALL_COMMAND + '"',
                'fi',
            ].join('\n'),
        };
    }

    if (platform === 'win32') {
        return {
            id: 'antigravity-win32',
            titleKey: 'setup.scriptTitleAgy',
            shellKey: 'setup.shellWindows',
            scopeKey: 'setup.scopeReadOnlyAgy',
            untouchedKey: 'setup.untouchedGeneral',
            rerunKey: 'setup.rerunSafe',
            scriptPath: 'scripts/setup/setup-windows.ps1',
            body: [
                '# Read-only Antigravity CLI check (Windows PowerShell 5.1+)',
                '# Does not download installers, auto-update agy, or read credentials.',
                '$env:AGY_CLI_DISABLE_AUTO_UPDATE = "true"',
                '$agy = (Get-Command agy -ErrorAction SilentlyContinue).Source',
                'if (-not $agy -and $env:LOCALAPPDATA) {',
                '  $fixed = Join-Path $env:LOCALAPPDATA "agy\\bin\\agy.exe"',
                '  if (Test-Path $fixed) { $agy = $fixed }',
                '}',
                'if ($agy) {',
                '  Write-Output ("agy: " + $agy)',
                '  & $agy --version',
                '  Write-Output "Sign in manually: run `agy` (or `agy acp --login`)."',
                '  Write-Output "ACP check (stdio): node scripts/setup/verify-acp.mjs --target agy"',
                '} else {',
                '  Write-Output "agy not found. Official install: ' +
                    installCommand(agentFor('antigravity')!, 'win32') +
                    '"',
                '}',
            ].join('\n'),
        };
    }
    return {
        id: 'antigravity-darwin',
        titleKey: 'setup.scriptTitleAgy',
        shellKey: 'setup.shellMac',
        scopeKey: 'setup.scopeReadOnlyAgyMac',
        untouchedKey: 'setup.untouchedGeneral',
        rerunKey: 'setup.rerunSafe',
        scriptPath: 'scripts/setup/setup-macos.sh',
        body: [
            '#!/usr/bin/env sh',
            '# Read-only Antigravity CLI check (macOS Terminal vs Finder/Dock PATH)',
            '# Does not download installers, auto-update agy, or read credentials.',
            'AGY_PATH="$(command -v agy 2>/dev/null || true)"',
            'if [ -z "$AGY_PATH" ] && [ -x "$HOME/.local/bin/agy" ]; then AGY_PATH="$HOME/.local/bin/agy"; fi',
            'if [ -n "$AGY_PATH" ]; then',
            '  echo "agy: $AGY_PATH"',
            '  AGY_CLI_DISABLE_AUTO_UPDATE=true "$AGY_PATH" --version',
            '  echo "Sign in manually: run `agy` (or `agy acp --login`)."',
            '  echo "ACP check (stdio): node scripts/setup/verify-acp.mjs --target agy"',
            'else',
            '  echo "agy not found. Official install: ' +
                installCommand(agentFor('antigravity')!, 'darwin') +
                '"',
            'fi',
        ].join('\n'),
    };
}

export function assessAcpSetup(input: AcpAssessInput): AcpGuideModel {
    const platform = normalizeSetupPlatform(input.platform);
    const agent = agentFor(input.target)!;
    const islandId = input.island?.id;
    const acp = islandId ? input.snapshot?.acp?.[islandId] : undefined;
    const modelStatus = islandId ? input.snapshot?.modelStatus?.[islandId] : undefined;
    const models = islandId ? (input.snapshot?.models?.[islandId] ?? []) : [];
    const seenVersion = islandId ? input.snapshot?.cliVersions?.[islandId]?.version : undefined;

    const detectedVersion = input.detectedText ? findVersion(input.detectedText) : undefined;
    const detectedUnparseable = !!input.detectedText && !detectedVersion;
    const liveVersion =
        input.status?.version || detectedVersion || (acp && !acp.cached ? acp.version : undefined);
    const cachedVersion = !liveVersion ? acp?.version || seenVersion : undefined;
    const rawVersion = liveVersion || cachedVersion;
    const parsedVersion = rawVersion ? parseVersion(rawVersion) : null;
    const version = parsedVersion ? rawVersion : undefined;
    const versionIsFresh = !!liveVersion && !!parsedVersion;

    const liveConnected = hasCompletedTurn(input.snapshot, islandId);
    const authFailed = hasAuthFailure(input.snapshot, islandId);
    const handshakeLive = !!acp && !acp.cached && !modelStatus?.failed && !modelStatus?.loading;
    const handshakeCached = !!acp && !!acp.cached;
    const probing = !!modelStatus?.loading;
    const probeFailed = !!modelStatus?.failed;
    const saved = input.saved ?? !!input.island;
    const hasIsland = !!input.island || !!input.hasExistingIsland;

    const macPathFallback: FallbackNote | undefined =
        platform === 'darwin'
            ? {
                  id: 'mac-path',
                  titleKey: 'setup.fbMacPathTitle',
                  detailKey: 'setup.fbMacPathBody',
                  command:
                      input.target === 'dsh'
                          ? 'which node && which dsh'
                          : 'which agy || ls -l ~/.local/bin/agy',
              }
            : undefined;

    const sharedFallbacks: FallbackNote[] = [
        ...(macPathFallback ? [macPathFallback] : []),
        {
            id: 'stdin-wait',
            titleKey: 'setup.fbStdinTitle',
            detailKey: input.target === 'dsh' ? 'setup.fbStdinBodyDsh' : 'setup.fbStdinBodyAgy',
            command:
                input.target === 'dsh'
                    ? 'node scripts/setup/verify-acp.mjs --target dsh'
                    : 'node scripts/setup/verify-acp.mjs --target agy',
        },
        {
            id: 'offline',
            titleKey: 'setup.fbOfflineTitle',
            detailKey: 'setup.fbOfflineBody',
        },
        {
            id: 'permissions',
            titleKey: 'setup.fbPermTitle',
            detailKey: platform === 'win32' ? 'setup.fbPermWinBody' : 'setup.fbPermMacBody',
        },
        {
            id: 'unknown-version',
            titleKey: 'setup.fbUnknownTitle',
            detailKey: 'setup.fbUnknownBody',
            command: input.target === 'dsh' ? 'node -v && dsh --version' : 'agy --version',
        },
    ];

    if (input.target === 'dsh') {
        const nodeOld = input.status?.reason === 'dsh.node';
        const nodeMissing = input.status?.reason === 'agents.node';
        const badShim = input.status?.reason === 'agents.badShim';
        const dshProbeUnknown =
            detectedUnparseable ||
            (input.status?.state === 'setup' && input.status.reason === 'agents.probeFailed') ||
            (!!rawVersion && !parsedVersion);

        const nodeCheck: GuideCheck = nodeOld
            ? {
                  id: 'node',
                  labelKey: 'setup.checkNode',
                  state: 'action',
                  detailKey: 'setup.nodeOld',
                  detailParams: { min: DSH_NODE_MINIMUM },
                  command: 'node -v',
                  link: { url: nodeDocs, labelKey: 'setup.nodeDocs' },
              }
            : nodeMissing
              ? {
                    id: 'node',
                    labelKey: 'setup.checkNode',
                    state: 'action',
                    detailKey: 'setup.nodeMissing',
                    detailParams: { min: DSH_NODE_MINIMUM },
                    command: 'node -v',
                    link: { url: nodeDocs, labelKey: 'setup.nodeDocs' },
                }
              : input.status?.state === 'installed' || versionIsFresh
                ? {
                      id: 'node',
                      labelKey: 'setup.checkNode',
                      state: 'verified',
                      detailKey: 'setup.nodeOk',
                      detailParams: { min: DSH_NODE_MINIMUM },
                      command: 'node -v',
                  }
                : {
                      id: 'node',
                      labelKey: 'setup.checkNode',
                      state: 'unknown',
                      detailKey: 'setup.nodeUnchecked',
                      detailParams: { min: DSH_NODE_MINIMUM },
                      command: 'node -v',
                      link: { url: nodeDocs, labelKey: 'setup.nodeDocs' },
                  };

        const dshCheck: GuideCheck = input.detectError
            ? {
                  id: 'dsh-cli',
                  labelKey: 'setup.checkDsh',
                  state: 'action',
                  detailKey: 'setup.detectFailed',
                  command: 'dsh --version',
              }
            : badShim
              ? {
                    id: 'dsh-cli',
                    labelKey: 'setup.checkDsh',
                    state: 'action',
                    detailKey: 'agents.badShim',
                    command: 'dsh --version',
                }
              : nodeOld || nodeMissing
                ? {
                      id: 'dsh-cli',
                      labelKey: 'setup.checkDsh',
                      state: 'warn',
                      detailKey: 'setup.dshBlockedByNode',
                      detailParams: { min: DSH_NODE_MINIMUM },
                      command: 'dsh --version',
                  }
                : dshProbeUnknown
                  ? {
                        id: 'dsh-cli',
                        labelKey: 'setup.checkDsh',
                        state: 'unknown',
                        detailKey: 'setup.versionUnknown',
                        command: 'dsh --version',
                    }
                  : versionIsFresh && version
                    ? {
                          id: 'dsh-cli',
                          labelKey: 'setup.checkDsh',
                          state: 'verified',
                          detailKey: 'setup.cliDetectedNotHandshaked',
                          detailParams: { version },
                          command: 'dsh --version',
                      }
                    : version
                      ? {
                            id: 'dsh-cli',
                            labelKey: 'setup.checkDsh',
                            state: 'warn',
                            detailKey: 'setup.cliCachedRedetect',
                            detailParams: { version },
                            command: 'dsh --version',
                        }
                      : input.status?.state === 'missing'
                        ? {
                              id: 'dsh-cli',
                              labelKey: 'setup.checkDsh',
                              state: 'action',
                              detailKey: 'setup.cliMissing',
                              detailParams: { cli: 'dsh' },
                              command: DSH_INSTALL_COMMAND,
                          }
                        : {
                              id: 'dsh-cli',
                              labelKey: 'setup.checkDsh',
                              state: 'pending',
                              detailKey: 'setup.cliUnchecked',
                              detailParams: { cli: 'dsh' },
                              command: 'dsh --version',
                          };

        const accountRouteSeen = handshakeLive && models.some(m => m.group === 'deepseek-account');
        const loginCheck: GuideCheck = authFailed
            ? {
                  id: 'dsh-web',
                  labelKey: 'setup.checkDshWeb',
                  state: 'action',
                  detailKey: 'dsh.auth',
                  command: DSH_WEB_COMMAND,
              }
            : liveConnected
              ? {
                    id: 'dsh-web',
                    labelKey: 'setup.checkDshWeb',
                    state: 'verified',
                    detailKey: 'setup.loginVerifiedByTurn',
                    command: DSH_WEB_COMMAND,
                }
              : accountRouteSeen
                ? {
                      id: 'dsh-web',
                      labelKey: 'setup.checkDshWeb',
                      state: 'warn',
                      detailKey: 'setup.dshRouteSeenNeedTurn',
                      command: DSH_WEB_COMMAND,
                  }
                : {
                      id: 'dsh-web',
                      labelKey: 'setup.checkDshWeb',
                      state: 'pending',
                      detailKey: 'setup.dshWebUnverified',
                      command: DSH_WEB_COMMAND,
                  };

        const acpCheck: GuideCheck = probing
            ? {
                  id: 'dsh-acp',
                  labelKey: 'setup.checkDshAcp',
                  state: 'pending',
                  detailKey: 'setup.acpProbing',
                  command: DSH_ACP_COMMAND,
              }
            : probeFailed
              ? {
                    id: 'dsh-acp',
                    labelKey: 'setup.checkDshAcp',
                    state: 'action',
                    detailKey: 'setup.acpFailed',
                    command: DSH_ACP_COMMAND,
                }
              : handshakeLive
                ? {
                      id: 'dsh-acp',
                      labelKey: 'setup.checkDshAcp',
                      state: 'verified',
                      detailKey: 'setup.acpVerifiedLive',
                      command: DSH_ACP_COMMAND,
                  }
                : handshakeCached
                  ? {
                        id: 'dsh-acp',
                        labelKey: 'setup.checkDshAcp',
                        state: 'warn',
                        detailKey: 'setup.acpCachedOnly',
                        command: DSH_ACP_COMMAND,
                    }
                  : {
                        id: 'dsh-acp',
                        labelKey: 'setup.checkDshAcp',
                        state: 'pending',
                        detailKey: 'setup.acpNotYetVerified',
                        detailParams: { cmd: DSH_ACP_COMMAND },
                        command: DSH_ACP_COMMAND,
                    };

        const connectCheck: GuideCheck = liveConnected
            ? {
                  id: 'live-turn',
                  labelKey: 'setup.checkLive',
                  state: 'verified',
                  detailKey: 'setup.liveVerified',
              }
            : authFailed
              ? {
                    id: 'live-turn',
                    labelKey: 'setup.checkLive',
                    state: 'action',
                    detailKey: 'setup.liveAuthNeeded',
                }
              : {
                    id: 'live-turn',
                    labelKey: 'setup.checkLive',
                    state: 'pending',
                    detailKey: 'setup.liveNotYetVerified',
                };

        const envState: CheckTone =
            nodeCheck.state === 'action' || dshCheck.state === 'action'
                ? 'action'
                : nodeCheck.state === 'unknown' || dshCheck.state === 'unknown'
                  ? 'unknown'
                  : nodeCheck.state === 'verified' && dshCheck.state === 'verified'
                    ? 'verified'
                    : 'pending';

        const stages: GuideStep[] = [
            {
                id: 'environment',
                titleKey: 'setup.stageEnv',
                state: envState,
                summaryKey: platform === 'win32' ? 'setup.dshEnvSummaryWin' : 'setup.dshEnvSummaryMac',
                summaryParams: { min: DSH_NODE_MINIMUM },
                whereKey: platform === 'win32' ? 'setup.whereWinTerminal' : 'setup.whereMacTerminal',
                command: 'node -v',
                commandKind: 'copy',
                extraCommand: 'dsh --version',
                extraLabelKey: 'setup.copyCheckCmd',
                link: { url: nodeDocs, labelKey: 'setup.nodeDocs' },
            },
            {
                id: 'install',
                titleKey: 'setup.stageInstall',
                state: dshCheck.state === 'verified' ? 'verified' : 'action',
                summaryKey: platform === 'win32' ? 'setup.dshInstallWin' : 'setup.dshInstallMac',
                summaryParams: { min: DSH_NODE_MINIMUM },
                whereKey: platform === 'win32' ? 'setup.whereWinTerminal' : 'setup.whereMacTerminal',
                command: DSH_INSTALL_COMMAND,
                commandKind: 'agent-install',
                noteKey: platform === 'darwin' ? 'setup.macRestartNote' : 'setup.winRestartNote',
                link: { url: agent.install, labelKey: 'agents.guide' },
            },
            {
                id: 'login',
                titleKey: 'setup.stageLogin',
                state: loginCheck.state,
                summaryKey: 'dsh.account',
                whereKey: platform === 'win32' ? 'setup.whereWinTerminal' : 'setup.whereMacTerminal',
                command: DSH_WEB_COMMAND,
                commandKind: 'dsh-web',
                noteKey: 'setup.noCredentialRead',
            },
            {
                id: 'redetect',
                titleKey: 'setup.stageRedetect',
                state: dshCheck.state,
                summaryKey: platform === 'darwin' ? 'setup.redetectMac' : 'setup.redetectWin',
            },
            {
                id: 'handshake',
                titleKey: 'setup.stageHandshake',
                state: acpCheck.state,
                summaryKey: 'setup.dshHandshakeSummary',
                command: 'node scripts/setup/verify-acp.mjs --target dsh',
                commandKind: 'copy',
                noteKey: 'setup.stdinWaitNote',
            },
            {
                id: 'connect',
                titleKey: 'setup.stageConnect',
                state: connectCheck.state,
                summaryKey: hasIsland ? 'setup.connectExisting' : 'setup.connectAddFirst',
                noteKey: 'setup.noTurboWorkaround',
            },
        ];

        return {
            target: 'dsh',
            platform,
            nameKey: 'dsh.name',
            cliBin: 'dsh',
            acpCommand: DSH_ACP_COMMAND,
            version,
            checks: [nodeCheck, dshCheck, loginCheck, acpCheck, connectCheck],
            stages,
            script: acpPreviewScript('dsh', platform),
            fallbacks: sharedFallbacks,
            links: [
                { url: nodeDocs, labelKey: 'setup.nodeDocs' },
                { url: agent.install, labelKey: 'agents.guide' },
            ],
            canProbeInApp: !!input.island && saved && !probing,
            probeNeedsSave: !!input.island && !saved,
            probing,
            liveConnected,
            handshakeVerified: handshakeLive,
            pathHintKey: platform === 'darwin' ? 'setup.macFinderPathShort' : undefined,
        };
    }

    // Antigravity (agy)
    const belowMin = version ? versionBelow(version, AGY_MINIMUM) === true : false;
    const belowRec = version ? versionBelow(version, AGY_RECOMMENDED) === true : false;
    const agyUnknown =
        detectedUnparseable ||
        (input.status?.state === 'setup' && input.status.reason === 'agents.probeFailed') ||
        (!!rawVersion && !parsedVersion);
    const agyInstall = installCommand(agent, platform) || '';

    const cliCheck: GuideCheck = input.detectError
        ? {
              id: 'agy-cli',
              labelKey: 'setup.checkAgy',
              state: 'action',
              detailKey: 'setup.detectFailed',
              command: 'agy --version',
          }
        : agyUnknown
          ? {
                id: 'agy-cli',
                labelKey: 'setup.checkAgy',
                state: 'unknown',
                detailKey: 'setup.versionUnknown',
                command: 'agy --version',
            }
          : belowMin || input.status?.state === 'old'
            ? {
                  id: 'agy-cli',
                  labelKey: 'setup.checkAgy',
                  state: 'action',
                  detailKey: 'setup.agyTooOld',
                  detailParams: { version: version || rawVersion || '?', min: AGY_MINIMUM },
                  command: AGY_UPDATE_COMMAND,
              }
            : belowRec
              ? {
                    id: 'agy-cli',
                    labelKey: 'setup.checkAgy',
                    state: 'warn',
                    detailKey: 'settings.olderAgyVersionVRunAgyUpdate',
                    detailParams: { v: version! },
                    command: AGY_UPDATE_COMMAND,
                }
              : versionIsFresh && version
                ? {
                      id: 'agy-cli',
                      labelKey: 'setup.checkAgy',
                      state: 'verified',
                      detailKey: 'setup.cliDetectedNotHandshaked',
                      detailParams: { version },
                      command: 'agy --version',
                  }
                : version
                  ? {
                        id: 'agy-cli',
                        labelKey: 'setup.checkAgy',
                        state: 'warn',
                        detailKey: 'setup.cliCachedRedetect',
                        detailParams: { version },
                        command: 'agy --version',
                    }
                  : input.status?.state === 'missing'
                    ? {
                          id: 'agy-cli',
                          labelKey: 'setup.checkAgy',
                          state: 'action',
                          detailKey: 'setup.cliMissing',
                          detailParams: { cli: 'agy' },
                          command: agyInstall,
                      }
                    : {
                          id: 'agy-cli',
                          labelKey: 'setup.checkAgy',
                          state: 'pending',
                          detailKey: 'setup.cliUnchecked',
                          detailParams: { cli: 'agy' },
                          command: 'agy --version',
                      };

    const loginCheck: GuideCheck = authFailed
        ? {
              id: 'agy-login',
              labelKey: 'setup.checkAgyLogin',
              state: 'action',
              detailKey: 'provider.antigravityIsNotSignedInRunAgy',
              command: AGY_LOGIN_COMMAND,
          }
        : liveConnected
          ? {
                id: 'agy-login',
                labelKey: 'setup.checkAgyLogin',
                state: 'verified',
                detailKey: 'setup.loginVerifiedByTurn',
                command: AGY_LOGIN_COMMAND,
            }
          : {
                id: 'agy-login',
                labelKey: 'setup.checkAgyLogin',
                state: 'pending',
                detailKey: 'setup.agyLoginUnverified',
                command: AGY_LOGIN_COMMAND,
            };

    // Important: for Antigravity, refreshModels runs `agy models`, NOT `agy acp`.
    // Never mark `agy acp` handshake verified just because models were listed or agy is installed.
    const acpCheck: GuideCheck = handshakeLive
        ? {
              id: 'agy-acp',
              labelKey: 'setup.checkAgyAcp',
              state: 'verified',
              detailKey: 'setup.acpVerifiedLive',
              command: AGY_ACP_COMMAND,
          }
        : handshakeCached
          ? {
                id: 'agy-acp',
                labelKey: 'setup.checkAgyAcp',
                state: 'warn',
                detailKey: 'setup.acpCachedOnly',
                command: AGY_ACP_COMMAND,
            }
          : {
                id: 'agy-acp',
                labelKey: 'setup.checkAgyAcp',
                state: 'pending',
                detailKey: models.length > 0 ? 'setup.agyModelsNotAcp' : 'setup.acpNotYetVerified',
                detailParams: { cmd: AGY_ACP_COMMAND },
                command: AGY_ACP_COMMAND,
            };

    const connectCheck: GuideCheck = liveConnected
        ? {
              id: 'live-turn',
              labelKey: 'setup.checkLive',
              state: 'verified',
              detailKey: 'setup.liveVerified',
          }
        : authFailed
          ? {
                id: 'live-turn',
                labelKey: 'setup.checkLive',
                state: 'action',
                detailKey: 'setup.liveAuthNeeded',
            }
          : {
                id: 'live-turn',
                labelKey: 'setup.checkLive',
                state: 'pending',
                detailKey: 'setup.liveNotYetVerified',
            };

    const stages: GuideStep[] = [
        {
            id: 'environment',
            titleKey: 'setup.stageEnv',
            state: cliCheck.state,
            summaryKey: platform === 'win32' ? 'setup.agyEnvSummaryWin' : 'setup.agyEnvSummaryMac',
            summaryParams: { min: AGY_MINIMUM, rec: AGY_RECOMMENDED },
            whereKey: platform === 'win32' ? 'setup.whereWinTerminal' : 'setup.whereMacTerminal',
            command: 'agy --version',
            commandKind: 'copy',
        },
        {
            id: 'install',
            titleKey: 'setup.stageInstall',
            state: cliCheck.state === 'verified' ? 'verified' : 'action',
            summaryKey: platform === 'win32' ? 'setup.agyInstallWin' : 'setup.agyInstallMac',
            whereKey: platform === 'win32' ? 'setup.whereWinPowerShell' : 'setup.whereMacTerminal',
            command: agyInstall,
            commandKind: 'agent-install',
            extraCommand: AGY_UPDATE_COMMAND,
            extraLabelKey: 'setup.copyUpdateCmd',
            noteKey: platform === 'darwin' ? 'setup.macRestartNote' : 'setup.winRestartNote',
            link: { url: agent.install, labelKey: 'agents.guide' },
            secondaryLink: { url: agent.source, labelKey: 'agents.reference' },
        },
        {
            id: 'login',
            titleKey: 'setup.stageLogin',
            state: loginCheck.state,
            summaryKey: 'setup.agyLoginStep',
            whereKey: platform === 'win32' ? 'setup.whereWinTerminal' : 'setup.whereMacTerminal',
            command: AGY_LOGIN_COMMAND,
            commandKind: 'copy',
            extraCommand: AGY_ACP_LOGIN_COMMAND,
            extraLabelKey: 'setup.copyAcpLoginCmd',
            noteKey: 'setup.noCredentialRead',
        },
        {
            id: 'redetect',
            titleKey: 'setup.stageRedetect',
            state: cliCheck.state,
            summaryKey: platform === 'darwin' ? 'setup.redetectMac' : 'setup.redetectWin',
        },
        {
            id: 'handshake',
            titleKey: 'setup.stageHandshake',
            state: acpCheck.state,
            summaryKey: 'setup.agyHandshakeSummary',
            command: 'node scripts/setup/verify-acp.mjs --target agy',
            commandKind: 'copy',
            noteKey: 'setup.stdinWaitNote',
        },
        {
            id: 'connect',
            titleKey: 'setup.stageConnect',
            state: connectCheck.state,
            summaryKey: hasIsland ? 'setup.connectExisting' : 'setup.connectAddFirst',
            noteKey: 'setup.noTurboWorkaround',
        },
    ];

    return {
        target: 'antigravity',
        platform,
        nameKey: 'settings.antigravityIsland',
        cliBin: 'agy',
        acpCommand: AGY_ACP_COMMAND,
        version,
        checks: [cliCheck, loginCheck, acpCheck, connectCheck],
        stages,
        script: acpPreviewScript('antigravity', platform),
        fallbacks: sharedFallbacks,
        links: [
            { url: agent.install, labelKey: 'agents.guide' },
            { url: agent.source, labelKey: 'agents.reference' },
        ],
        // In-app refreshModels runs `agy models`, not `agy acp`; handshake verification uses the script or a real turn.
        canProbeInApp: false,
        probeNeedsSave: false,
        probing: false,
        liveConnected,
        handshakeVerified: handshakeLive,
        pathHintKey: platform === 'darwin' ? 'setup.macFinderPathShort' : undefined,
    };
}
