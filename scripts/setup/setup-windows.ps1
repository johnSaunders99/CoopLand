# CoopLand Self-Setup Check (Windows · PowerShell 5.1+ compatible)
# Read-only by default: does NOT download, install, elevate (RunAs), or read credentials.
# Re-run safely after installing tools or restarting your terminal / CoopLand.

param(
    [ValidateSet('all', 'pwsh', 'dsh', 'agy')]
    [string]$Target = 'all',
    [switch]$VerifyAcp,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'

# Optional stage markers for diagnosing slow hosts. No command, path or
# provider data is emitted, and stdout remains the original JSON or text.
function Write-SetupStage([string]$Stage) {
    if ($env:COOPLAND_SETUP_TRACE -eq '1') { [Console]::Error.WriteLine("setup:$Stage") }
}
Write-SetupStage 'entry'
# Load the built-ins from this PowerShell installation without scanning
# user-installed modules when Join-Path or ConvertTo-Json is first needed.
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Management" -Scope Local
Write-SetupStage 'management'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility" -Scope Local
Write-SetupStage 'utility'

function Get-SemVer {
    param([string]$Text)
    if (-not $Text) { return $null }
    $m = [regex]::Match($Text, '(?:^|[\s/v])(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?=$|[\s(),;+])')
    if (-not $m.Success) { return $null }
    $patch = 0
    if ($m.Groups[3].Value) { $patch = [int]$m.Groups[3].Value }
    return [ordered]@{
        raw   = if ($m.Groups[3].Value) { "$($m.Groups[1].Value).$($m.Groups[2].Value).$($m.Groups[3].Value)" + $(if ($m.Groups[4].Value) { "-$($m.Groups[4].Value)" } else { '' }) } else { "$($m.Groups[1].Value).$($m.Groups[2].Value)" }
        major = [int]$m.Groups[1].Value
        minor = [int]$m.Groups[2].Value
        patch = $patch
    }
}

function Compare-Triple {
    param($A, [int]$Maj, [int]$Min, [int]$Pat)
    if ($A.major -ne $Maj) { return $A.major - $Maj }
    if ($A.minor -ne $Min) { return $A.minor - $Min }
    return $A.patch - $Pat
}

function Invoke-VersionCheck {
    param(
        [string]$Exe,
        [string[]]$Arguments = @('--version'),
        [hashtable]$ExtraEnv = @{}
    )
    $ErrorActionPreference = 'Continue'
    $prev = @{}
    foreach ($k in $ExtraEnv.Keys) {
        $prev[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
        [Environment]::SetEnvironmentVariable($k, $ExtraEnv[$k], 'Process')
    }
    try {
        $global:LASTEXITCODE = 0
        $output = & $Exe @Arguments 2>&1 | Out-String
        $code = if ($null -eq $LASTEXITCODE) { 0 } else { [int]$LASTEXITCODE }
        return [ordered]@{ ok = ($code -eq 0); text = $output.Trim(); code = $code }
    } catch {
        return [ordered]@{ ok = $false; text = $_.Exception.Message; code = 1 }
    } finally {
        foreach ($k in $ExtraEnv.Keys) {
            [Environment]::SetEnvironmentVariable($k, $prev[$k], 'Process')
        }
    }
}

function Test-PermissionError {
    param([string]$Text)
    if (-not $Text) { return $false }
    return ($Text -match 'Access is denied|UnauthorizedAccess|permission denied|EACCES|EPERM')
}

function Find-SetupCli {
    param([string]$Name)
    # A missing executable must not import a same-named module or scan every
    # installed module. PowerShell 5.1 reads the script-scoped preference.
    $saved = $PSModuleAutoLoadingPreference
    try {
        $script:PSModuleAutoLoadingPreference = 'None'
        # Explicit command types can return multiple shims. Use PATH precedence.
        $matchesOnPath = @(Get-Command -Name $Name -CommandType Application,ExternalScript -ErrorAction SilentlyContinue)
        if ($matchesOnPath.Count) { return $matchesOnPath[0] }
    } finally {
        $script:PSModuleAutoLoadingPreference = $saved
    }
}

function Check-Pwsh {
    $programs = if ($env:ProgramFiles) { $env:ProgramFiles } else { 'C:\Program Files' }
    $candidates = @()
    if ($env:CODEX_POWERSHELL_PATH -and ($env:CODEX_POWERSHELL_PATH -match 'pwsh(\.exe)?$')) {
        $candidates += $env:CODEX_POWERSHELL_PATH
    }
    $candidates += (Join-Path $programs 'PowerShell\7\pwsh.exe')
    $candidates += (Join-Path $programs 'PowerShell\7-preview\pwsh.exe')

    $found = $null
    foreach ($p in $candidates) {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) {
            $found = $p
            break
        }
    }
    $pathCmd = Find-SetupCli pwsh
    $wingetCmd = Find-SetupCli winget
    $wingetAvailable = $null -ne $wingetCmd
    $installCmd = 'winget install --id Microsoft.PowerShell --source winget --installer-type wix'

    if (-not $found) {
        return [ordered]@{
            status            = 'missing'
            path              = $null
            version           = $null
            inPath            = ($null -ne $pathCmd)
            wingetAvailable   = $wingetAvailable
            installCommand    = if ($wingetAvailable) { $installCmd } else { $null }
            fallback          = 'Download official MSI or portable ZIP from https://github.com/PowerShell/PowerShell/releases (or set CODEX_POWERSHELL_PATH for portable ZIP without admin elevation).'
            officialDocs      = 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows'
            afterInstall      = 'Open a new terminal, confirm `pwsh --version`, restart CoopLand, and click Re-detect.'
        }
    }

    $probe = Invoke-VersionCheck -Exe $found -Arguments @('--version')
    $ver = Get-SemVer -Text $probe.text
    if (-not $probe.ok -or -not $ver) {
        $st = if (Test-PermissionError -Text $probe.text) { 'permission_denied' } else { 'unknown_version' }
        return [ordered]@{
            status          = $st
            path            = $found
            version         = $null
            raw             = $probe.text
            inPath          = ($null -ne $pathCmd)
            wingetAvailable = $wingetAvailable
            installCommand  = if ($wingetAvailable) { $installCmd } else { $null }
            officialDocs    = 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows'
        }
    }
    $state = if ($ver.major -lt 7) { 'old' } else { 'verified' }
    return [ordered]@{
        status          = $state
        path            = $found
        version         = $ver.raw
        inPath          = ($null -ne $pathCmd)
        pathNotUpdated  = ($state -eq 'verified' -and $null -eq $pathCmd)
        wingetAvailable = $wingetAvailable
        installCommand  = if ($state -ne 'verified' -and $wingetAvailable) { $installCmd } else { $null }
        officialDocs    = 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows'
    }
}

function Check-Dsh {
    $nodeCmd = Find-SetupCli node
    $nodeState = [ordered]@{ status = 'missing'; version = $null; minimum = '24.9.0'; path = $null }
    if ($nodeCmd) {
        $nodeState.path = $nodeCmd.Source
        $np = Invoke-VersionCheck -Exe $nodeCmd.Source -Arguments @('--version')
        $nv = Get-SemVer -Text $np.text
        if (-not $np.ok -or -not $nv) {
            $nodeState.status = if (Test-PermissionError -Text $np.text) { 'permission_denied' } else { 'unknown_version' }
        } elseif ((Compare-Triple -A $nv -Maj 24 -Min 9 -Pat 0) -lt 0) {
            $nodeState.status = 'old'
            $nodeState.version = $nv.raw
        } else {
            $nodeState.status = 'ok'
            $nodeState.version = $nv.raw
        }
    }

    $dshCmd = Find-SetupCli dsh
    $cliState = [ordered]@{ status = 'missing'; version = $null; path = $null }
    if ($dshCmd) {
        $cliState.path = $dshCmd.Source
        $dp = Invoke-VersionCheck -Exe $dshCmd.Source -Arguments @('--version')
        $dv = Get-SemVer -Text $dp.text
        if (-not $dp.ok -or -not $dv) {
            $cliState.status = if (Test-PermissionError -Text $dp.text) { 'permission_denied' } else { 'unknown_version' }
        } else {
            $cliState.status = 'installed'
            $cliState.version = $dv.raw
        }
    }

    $acpResult = [ordered]@{
        status    = 'not_run'
        command   = 'dsh --profile acp'
        stdinNote = 'Running `dsh --profile acp` directly waits silently for JSON-RPC on stdin; this is normal and not a hang.'
    }
    if ($VerifyAcp -and $nodeCmd) {
        $verifier = Join-Path $PSScriptRoot 'verify-acp.mjs'
        if (Test-Path -LiteralPath $verifier -PathType Leaf) {
            $vp = Invoke-VersionCheck -Exe $nodeCmd.Source -Arguments @($verifier, '--target', 'dsh', '--json')
            if ($vp.text) {
                try { $acpResult = ($vp.text | ConvertFrom-Json).checks.acp } catch { $acpResult.status = 'failed' }
            }
        }
    }

    return [ordered]@{
        node           = $nodeState
        cli            = $cliState
        installCommand = 'npm install -g @deepseek-ai/dsh'
        loginCommand   = 'dsh web'
        loginStatus    = 'not_checked'
        acp            = $acpResult
        liveConnection = 'not_verified'
        officialDocs   = 'https://github.com/deepseek-ai/deepseek-harness'
        nodeDocs       = 'https://nodejs.org/en/download'
    }
}

function Check-Agy {
    $candidates = @()
    if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe') }
    if ($env:USERPROFILE) { $candidates += (Join-Path $env:USERPROFILE '.local\bin\agy.exe') }
    $pathCmd = Find-SetupCli agy
    if ($pathCmd) { $candidates += $pathCmd.Source }

    $found = $null
    foreach ($p in $candidates) {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) {
            $found = $p
            break
        }
    }

    $cliState = [ordered]@{ status = 'missing'; version = $null; path = $null; minimum = '1.5.1'; recommended = '1.5.16' }
    if ($found) {
        $cliState.path = $found
        $ap = Invoke-VersionCheck -Exe $found -Arguments @('--version') -ExtraEnv @{ AGY_CLI_DISABLE_AUTO_UPDATE = 'true' }
        $av = Get-SemVer -Text $ap.text
        if (-not $ap.ok -or -not $av) {
            $cliState.status = if (Test-PermissionError -Text $ap.text) { 'permission_denied' } else { 'unknown_version' }
        } elseif ((Compare-Triple -A $av -Maj 1 -Min 5 -Pat 1) -lt 0) {
            $cliState.status = 'old'
            $cliState.version = $av.raw
        } elseif ((Compare-Triple -A $av -Maj 1 -Min 5 -Pat 16) -lt 0) {
            $cliState.status = 'warn_old'
            $cliState.version = $av.raw
        } else {
            $cliState.status = 'installed'
            $cliState.version = $av.raw
        }
    }

    $acpResult = [ordered]@{
        status    = 'not_run'
        command   = 'agy acp'
        stdinNote = 'Running `agy acp` directly waits silently for JSON-RPC on stdin; this is normal and not a hang.'
    }
    $nodeCmd = Find-SetupCli node
    if ($VerifyAcp -and $nodeCmd) {
        $verifier = Join-Path $PSScriptRoot 'verify-acp.mjs'
        if (Test-Path -LiteralPath $verifier -PathType Leaf) {
            $vp = Invoke-VersionCheck -Exe $nodeCmd.Source -Arguments @($verifier, '--target', 'antigravity', '--json')
            if ($vp.text) {
                try { $acpResult = ($vp.text | ConvertFrom-Json).checks.acp } catch { $acpResult.status = 'failed' }
            }
        }
    }

    return [ordered]@{
        cli            = $cliState
        installCommand = 'irm https://antigravity.google/cli/install.ps1 | iex'
        updateCommand  = 'agy update'
        loginCommand   = 'agy'
        loginStatus    = 'not_checked'
        acp            = $acpResult
        liveConnection = 'not_verified'
        officialDocs   = 'https://antigravity.google/docs/cli/tutorial'
        acpDocs        = 'https://antigravity.google/docs/ide/extensions/acp/'
    }
}

$report = [ordered]@{
    platform = 'win32'
    readOnly = $true
    target   = $Target
    checks   = [ordered]@{}
}

if ($Target -eq 'all' -or $Target -eq 'pwsh') { Write-SetupStage 'pwsh'; $report.checks['pwsh'] = Check-Pwsh }
if ($Target -eq 'all' -or $Target -eq 'dsh') { Write-SetupStage 'dsh'; $report.checks['dsh'] = Check-Dsh }
if ($Target -eq 'all' -or $Target -eq 'agy') { Write-SetupStage 'agy'; $report.checks['agy'] = Check-Agy }

if ($Json) {
    Write-SetupStage 'json'
    $report | ConvertTo-Json -Depth 6
    exit 0
}

Write-Output 'CoopLand Self-Setup Check (Windows · read-only)'
Write-Output 'Does not install software, elevate privileges, or read credentials.'
Write-Output '-------------------------------------------------------------------'

if ($report.checks.Contains('pwsh')) {
    $p = $report.checks['pwsh']
    Write-Output ("[PowerShell 7] status={0} version={1} path={2}" -f $p.status, $(if ($p.version) { $p.version } else { 'none' }), $(if ($p.path) { $p.path } else { 'not found' }))
    if ($p.status -ne 'verified') {
        if ($p.installCommand) {
            Write-Output ("  Install manually (PowerShell / Windows Terminal): {0}" -f $p.installCommand)
        } else {
            Write-Output ("  No winget fallback: {0}" -f $p.fallback)
        }
        Write-Output ("  Official docs: {0}" -f $p.officialDocs)
        Write-Output '  After installing: open a new terminal, check `pwsh --version`, restart CoopLand, and click Re-detect.'
    } elseif ($p.pathNotUpdated) {
        Write-Output '  Note: pwsh.exe exists in standard path, but current terminal PATH does not list it yet. Open a new terminal or restart CoopLand.'
    }
}

if ($report.checks.Contains('dsh')) {
    $d = $report.checks['dsh']
    Write-Output ("[DeepSeek Harness] node={0}({1}) dsh={2}({3}) login={4} acp={5} live={6}" -f $d.node.status, $(if ($d.node.version) { $d.node.version } else { 'none' }), $d.cli.status, $(if ($d.cli.version) { $d.cli.version } else { 'none' }), $d.loginStatus, $d.acp.status, $d.liveConnection)
    Write-Output ("  Install/Update: {0}  (requires Node >= 24.9.0: {1})" -f $d.installCommand, $d.nodeDocs)
    Write-Output ("  Login / API key: {0}  (Settings -> Models)" -f $d.loginCommand)
    Write-Output '  ACP handshake check: node scripts/setup/verify-acp.mjs --target dsh'
    Write-Output '  Note: `dsh --profile acp` waits on stdin; waiting quietly is normal, not a hang.'
}

if ($report.checks.Contains('agy')) {
    $a = $report.checks['agy']
    Write-Output ("[Antigravity] agy={0}({1}) login={2} acp={3} live={4}" -f $a.cli.status, $(if ($a.cli.version) { $a.cli.version } else { 'none' }), $a.loginStatus, $a.acp.status, $a.liveConnection)
    Write-Output ("  Install: {0}  |  Update: {1}" -f $a.installCommand, $a.updateCommand)
    Write-Output ("  Sign in: {0}  (or agy acp --login)" -f $a.loginCommand)
    Write-Output '  ACP handshake check: node scripts/setup/verify-acp.mjs --target agy'
    Write-Output '  Note: `agy acp` waits on stdin; waiting quietly is normal, not a hang.'
}
