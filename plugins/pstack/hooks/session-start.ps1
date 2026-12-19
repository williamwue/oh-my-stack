param([string] $Runtime)
$ErrorActionPreference = 'Stop'

function ReadHookFile([string] $name) {
    [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot $name), [System.Text.Encoding]::UTF8)
}

# -ccontains, -ceq, and EndsWith(string) compare by culture, which skips
# zero-width characters, so sheet text is compared ordinally, as sh and awk
# compare bytes. The runtime argument comes from the hooks files, not the
# sheet, so its switch and -ceq stay as they are.
function HasOrdinal([string[]] $list, [string] $item) {
    $null -ne $list -and [Array]::IndexOf($list, $item) -ge 0
}

# muse-context.awk prints each file one line at a time, so its last line ends
# with a newline even when the file's does not.
function AsLines([string] $text) {
    if ($text -and -not $text.EndsWith("`n", [System.StringComparison]::Ordinal)) { $text + "`n" } else { $text }
}

# Resolve an environment home override that expands a leading ~ and accepts
# drive, UNC, or drive-root paths, falling back to $defaultDir under
# $userProfile for empty or other relative values (since hooks run in the
# plugin root, not the harness's launch directory).
function Resolve-HomeDir([string] $value, [string] $defaultDir, [string] $userProfile) {
    if ($value -cmatch '^~(?:$|[\\/])') { return $userProfile + $value.Substring(1) }
    if ($value -match '^(?:[A-Za-z]:)?[\\/]') { return $value }
    return (Join-Path $userProfile $defaultDir)
}

# copilot-context.awk's text() drops only the file's final newline.
function AsText([string] $text) {
    if ($text.EndsWith("`n", [System.StringComparison]::Ordinal)) { $text.Substring(0, $text.Length - 1) } else { $text }
}

function ReadModelValues([string[]] $lines) {
    $values = [System.Collections.Generic.Dictionary[string, string]]::new([System.StringComparer]::Ordinal)
    $anyVendor = $false
    foreach ($line in $lines) {
        $colon = $line.IndexOf(':')
        if ($colon -lt 0 -or $line -cmatch '^[ \t]') { continue }
        $key = $line.Substring(0, $colon).Trim([char[]]" `t")
        $values[$key] = $line.Substring($colon + 1).Trim([char[]]" `t")
        if ($key.Equals('panel vendors', [System.StringComparison]::Ordinal) -and $values[$key].Equals('any', [System.StringComparison]::Ordinal)) { $anyVendor = $true }
    }
    [pscustomobject]@{ Values = $values; AnyVendor = $anyVendor }
}

function ReadModels {
    [System.IO.File]::ReadAllText((Join-Path (Split-Path $PSScriptRoot -Parent) 'models.json'), [System.Text.Encoding]::UTF8) | ConvertFrom-Json
}

# sheet.awk's sheet_problems(), in its order and wording, and the role lines
# whose entries are all model IDs or aliases, each with an optional known
# effort, then a usable default effort, in models.json order. Muse keeps each
# usable line. Copilot takes the lines only from a sheet with no problems. A
# problem quotes no unchecked sheet text, since both reach the session context.
function ModelSheet([string[]] $lines) {
    $models = ReadModels
    $efforts = @($models.efforts)
    $sheetState = ReadModelValues $lines
    $value = $sheetState.Values
    $anyVendor = $sheetState.AnyVendor
    $problems = ''
    foreach ($role in $models.roles.role) {
        if (-not $value.ContainsKey($role)) { $problems += "; missing role ``$role``" }
    }
    if ($value.ContainsKey('default effort') -and -not (HasOrdinal (@('session') + $efforts) $value['default effort'])) {
        $problems += '; default effort is not session or a level'
    }
    $roleLines = @()
    foreach ($role in $models.roles) {
        $name = $role.role
        if (-not $value.ContainsKey($name)) { continue }
        if ($value[$name].Length -eq 0) {
            $problems += "; no model in ``$name``"
            continue
        }
        $vendors = [System.Collections.Generic.List[string]]::new()
        $real = $false
        $usable = $true
        foreach ($raw in $value[$name].Split(',')) {
            $entry = $raw.Trim([char[]]" `t")
            if ($entry -cmatch '[ \t]+@([a-z]+)$' -and (HasOrdinal $efforts $Matches[1])) {
                $entry = $entry.Substring(0, $entry.Length - $Matches[0].Length)
            }
            if ($entry.Length -eq 0) {
                $problems += "; an empty entry in ``$name``"
                $usable = $false
                continue
            }
            if (HasOrdinal @('inherit-parent', 'auto') $entry) { continue }
            if ($entry -cnotmatch '^[a-z0-9][a-z0-9.-]*$') {
                $problems += "; ``$name`` has an entry that is not a model ID"
                $usable = $false
                continue
            }
            $real = $true
            $vendor = $entry -replace '-.*$', ''
            if (-not $vendors.Contains($vendor)) { $vendors.Add($vendor) }
        }
        if ($usable) { $roleLines += "$($name): $($value[$name])" }
        if ($role.models -ceq 'panel' -and $real -and $vendors.Count -lt 2 -and -not $anyVendor) {
            $problems += "; ``$name`` has models from one vendor ($($vendors -join ', '))"
        }
    }
    $effort = $value['default effort']
    if (HasOrdinal (@('session') + $efforts) $effort) { $roleLines += "default effort: $effort" }
    [pscustomobject]@{ Problems = $(if ($problems) { $problems.Substring(2) } else { '' }); RoleLines = $roleLines }
}

# Match the native Antigravity choice and ignored-role notes from agy-context.awk.
function AgyModelNotes([string[]] $lines) {
    $models = ReadModels
    $values = (ReadModelValues $lines).Values
    $allowed = @('inherit', 'inherit-parent', 'auto', 'flash_lite', 'flash', 'pro')
    $chosen = @()
    $ignored = @()
    foreach ($role in $models.roles.role) {
        if (-not $values.ContainsKey($role)) { continue }
        $entries = @($values[$role].Split(',') | ForEach-Object {
            $entry = $_.Trim([char[]]" `t")
            if ($entry -cmatch '[ \t]+@([a-z]+)$' -and (HasOrdinal $models.efforts $Matches[1])) {
                $entry = $entry.Substring(0, $entry.Length - $Matches[0].Length)
            }
            $entry
        })
        if (@($entries | Where-Object { -not (HasOrdinal $allowed $_) }).Count) { $ignored += $role }
        else { $chosen += "$($role): $($entries -join ', ')" }
    }
    $notes = ''
    if ($chosen.Count) { $notes += "`n`n" + (AsText (ReadHookFile 'session-start-agy-sheet.md')) + "`n" + ($chosen -join "`n") }
    if ($ignored.Count) { $notes += "`n`n" + (AsText (ReadHookFile 'session-start-agy-ignored.md')) + "`n" + ($ignored -join "`n") }
    $notes
}

function ReadSheetLines([string] $sheet) {
    if (Test-Path -LiteralPath $sheet -PathType Leaf) {
        try {
            $bytes = [System.IO.File]::ReadAllBytes($sheet)
            # Windows PowerShell 5.1's `>` writes UTF-16 LE with a byte-order mark.
            # The decoder throws where iconv in read-sheet.sh fails: on an odd byte
            # count or an unpaired surrogate.
            $encoding = if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) { [System.Text.UnicodeEncoding]::new($false, $false, $true) } else { [System.Text.UTF8Encoding]::new($false) }
            ($encoding.GetString($bytes) -replace '^\uFEFF', '') -split "`n" | ForEach-Object { $_ -replace "`r$", '' }
        } catch { }
    }
}

function T3SheetPath {
    $t3 = $env:T3CODE_THREAD_ID -or $env:T3_ACP_MCP_ENDPOINT -or
        $env:CLAUDE_CODE_ENTRYPOINT -ceq 't3-code' -or
        $env:CODEX_INTERNAL_ORIGINATOR_OVERRIDE -ceq 'T3 Code' -or
        $env:GEMINI_HOME -cmatch '[\\/]providers[\\/]antigravity[\\/]'
    if (-not $t3) { return '' }

    $config = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $env:USERPROFILE '.config' }
    Join-Path $config 't3-pstack/models.md'
}

function T3ModelContext([string] $path, [string[]] $lines) {
    $roles = @($lines | Where-Object { $_ -cmatch '^[a-z][a-z ,-]*: ' -and $_ -cnotmatch '^session hook: ' })
    if ($roles.Count -eq 0) { return '' }
    $headers = @($lines | Where-Object { $_ -cmatch '^# (defaults|budget):' })
    $note = AsText (ReadHookFile 'session-start-t3-models.md')
    $body = ($headers + $roles) -join [char]10
    [string]::Join([char]10, @('', ('<T3_PSTACK_MODELS path="' + $path + '">'), $note, $body, '</T3_PSTACK_MODELS>', ''))
}

# Each runtime's hooks file passes its own name, as for session-start.sh.
switch -CaseSensitive ($Runtime) {
    'agy' {
        $sheet = Join-Path $env:USERPROFILE '.gemini/config/pstack-models.md'
        $context = 'session-start-agy.md'
    }
    'codex' {
        $sheetRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
        $sheet = Join-Path $sheetRoot 'pstack-models.md'
        $context = 'session-start-context.md'
    }
    'muse' {
        # A Linux Muse under WSL can reach powershell.exe through interop, and
        # the sh hook owns that session. Interop should run this script from a
        # \\wsl UNC path, and passes MUSE_PLUGIN_ROOT only when WSLENV shares
        # it; neither signal has been run under WSL.
        if ($PSScriptRoot -like '\\wsl*' -or $env:MUSE_PLUGIN_ROOT -like '/*') {
            exit 0
        }
        # Muse drops USERPROFILE from the hook environment.
        $userProfile = if ($env:USERPROFILE) { $env:USERPROFILE } else { [System.Environment]::GetFolderPath('UserProfile') }
        $sheetRoot = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $userProfile '.config' }
        $sheet = Join-Path (Join-Path $sheetRoot 'muse') 'pstack-models.md'
        $context = 'session-start-muse.md'
    }
    'copilot' {
        $sheetRoot = if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $env:USERPROFILE '.copilot' }
        $sheet = Join-Path $sheetRoot 'pstack-models.md'
        $context = 'session-start-context.md'
    }
    'vibe' {
        # Vibe reads VIBE_HOME as Path(value).expanduser().resolve(). The sheet
        # path is joined as text, since Join-Path fails on a drive that is not
        # mapped.
        $sheetRoot = Resolve-HomeDir $env:VIBE_HOME '.vibe' $env:USERPROFILE
        $sheet = [System.IO.Path]::Combine($sheetRoot, 'pstack-models.md')
        $context = 'session-start-context.md'
    }
    default {
        [Console]::Error.WriteLine("session-start.ps1: unknown runtime '$Runtime' (expected agy, codex, copilot, muse, or vibe)")
        exit 2
    }
}

# A missing, unreadable, or undecodable sheet leaves $sheetLines null and the
# hook on, as session-start.sh does.
$sheetLines = ReadSheetLines $sheet
$t3Lines = $null
if ($Runtime -ceq 'codex' -or $Runtime -ceq 'agy') {
    $t3Path = T3SheetPath
    if ($t3Path) { $t3Lines = ReadSheetLines $t3Path }
}
# Off drops the mandate. The Antigravity, Copilot, and Muse hooks go on to
# inject the sheet's checked role lines without it, as session-start.sh does.
$off = 'off'.Equals($env:PSTACK_SESSION_HOOK, [System.StringComparison]::Ordinal) -or
    (HasOrdinal $sheetLines 'session hook: off') -or (HasOrdinal $t3Lines 'session hook: off')
if ($off -and $Runtime -cne 'agy' -and $Runtime -cne 'muse' -and $Runtime -cne 'copilot') {
    exit 0
}

$output = if ($off) { '' } else { ReadHookFile $context }
$t3 = if (!$off -and $t3Lines) { T3ModelContext $t3Path $t3Lines } else { '' }
if ($Runtime -ceq 'codex') {
    $output += $t3
}
if ($Runtime -ceq 'agy') {
    $output = if ($off) { '' } else { AsText $output }
    if ($sheetLines) {
        $notes = (AgyModelNotes $sheetLines).TrimStart([char]10)
        if ($notes) { $output = if ($output) { $output + "`n`n" + $notes } else { $notes } }
    }
    if ($t3) {
        if (-not $output) { $t3 = $t3.TrimStart([char]10) }
        $output += $t3
    }
    if (-not $output) {
        [Console]::WriteLine('{}')
        exit 0
    }
    $message = @{ systemMessage = @{ systemMessage = $output.TrimEnd([char]10) } }
    $output = (ConvertTo-Json -InputObject @{ injectSteps = @($message) } -Depth 4 -Compress) + [char]10
}
# Muse reads stdout as plain context, so the sheet's checked role lines follow
# the mandate, as muse-context.awk prints them.
if ($Runtime -ceq 'muse') {
    $output = AsLines $output
    $roleLines = if ($null -eq $sheetLines) { @() } else { @((ModelSheet $sheetLines).RoleLines) }
    if ($roleLines.Count -gt 0) {
        if (-not $off) { $output += "`n" }
        $output += (AsLines (ReadHookFile 'session-start-muse-sheet.md')) + (($roleLines -join "`n") + "`n")
    }
}
# Copilot reads one JSON object, as copilot-context.awk prints it: the mandate
# with the Copilot notes and the sheet's role lines or setup's note before its
# closing tag. With the hook off, it is a valid sheet's note and role lines
# without the mandate, or nothing.
if ($Runtime -ceq 'copilot') {
    $state = if ($null -eq $sheetLines) { $null } else { ModelSheet $sheetLines }
    $valid = $null -ne $state -and $state.Problems.Length -eq 0
    if ($valid) { $saved = (AsText (ReadHookFile 'session-start-copilot-sheet.md')) + "`n`n" + ($state.RoleLines -join "`n") }
    if ($off) {
        if (-not $valid) { exit 0 }
        $output = $saved
    } else {
        $notes = AsText (ReadHookFile 'session-start-copilot.md')
        if ($valid) {
            $notes += "`n`n" + $saved
        } else {
            if ($null -ne $state) { $notes += "`n`nsheet invalid: $($state.Problems)" }
            $notes += "`n`n" + (AsText (ReadHookFile 'session-start-copilot-setup.md'))
        }
        $output = AsText $output
        $close = $output.IndexOf('</EXTREMELY_IMPORTANT>', [System.StringComparison]::Ordinal)
        if ($close -ge 0) { $output = $output.Substring(0, $close) + "`n" + $notes + "`n" + $output.Substring($close) } else { $output += "`n" + $notes }
    }
    $output = (ConvertTo-Json -InputObject @{ additionalContext = $output + "`n" } -Compress) + "`n"
}
# Vibe reads one JSON object and adds hook_specific_output.additional_context
# to the session's next user message: the mandate without its final newline,
# as vibe-context.awk joins its lines.
if ($Runtime -ceq 'vibe') {
    $text = AsText $output
    $output = (ConvertTo-Json -InputObject @{ hook_specific_output = @{ additional_context = $text } } -Compress) + "`n"
}
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::Write($output)
