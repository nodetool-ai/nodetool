[CmdletBinding()]
param(
    [string]$InstallRoot = "",
    [string]$Branch = "raidan/desktop-build",
    [switch]$SkipBuild,
    [switch]$TranslateArabic,
    [ValidateSet("agy", "gemini")]
    [string]$ArabicEngine = "agy",
    [switch]$SkipMcpRegistration,
    [switch]$Install
)

$ErrorActionPreference = "Stop"
$RepoUrl = "https://github.com/raidanstudio/nodetool.git"
$NodeVersion = "24.22.1"
$NodeArchive = "node-v$NodeVersion-win-x64.zip"

if ([string]::IsNullOrWhiteSpace($InstallRoot)) {
    if (Test-Path "D:\") {
        $InstallRoot = "D:\CreativeStudio\NodeTool"
    }
    else {
        $InstallRoot = Join-Path $HOME "CreativeStudio\NodeTool"
    }
}

$InstallRoot = [System.IO.Path]::GetFullPath($InstallRoot)
$ToolsRoot = Join-Path $env:LOCALAPPDATA "RaidanStudio\NodeTool\tools"
$NodeHome = Join-Path $ToolsRoot "node-v$NodeVersion-win-x64"
$NodeExe = Join-Path $NodeHome "node.exe"
$NpmCmd = Join-Path $NodeHome "npm.cmd"
$RepoRoot = $InstallRoot
$CreativeRoot = Split-Path -Parent $InstallRoot
$DataRoot = Join-Path $CreativeRoot "NodeToolData"

function Write-Step([string]$Message) {
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Invoke-Checked([string]$FilePath, [string[]]$Arguments, [string]$WorkingDirectory) {
    Push-Location $WorkingDirectory
    try {
        & $FilePath @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "Command failed ($LASTEXITCODE): $FilePath $($Arguments -join ' ')"
        }
    }
    finally {
        Pop-Location
    }
}

function Get-PortableNode {
    if ((Test-Path $NodeExe) -and (Test-Path $NpmCmd)) {
        return
    }

    New-Item -ItemType Directory -Path $ToolsRoot -Force | Out-Null
    $archivePath = Join-Path $env:TEMP $NodeArchive
    $checksumUrl = "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt"
    $archiveUrl = "https://nodejs.org/dist/v$NodeVersion/$NodeArchive"

    Write-Step "Downloading isolated Node.js $NodeVersion (does not replace your system Node.js)"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $archiveUrl -OutFile $archivePath -UseBasicParsing
    $checksums = (Invoke-WebRequest -Uri $checksumUrl -UseBasicParsing).Content
    $checksumLine = $checksums -split '\r?\n' | Where-Object {
        $_ -match ("\s+" + [regex]::Escape($NodeArchive) + "\s*$")
    } | Select-Object -First 1

    if (-not $checksumLine) {
        throw "Could not find the official SHA-256 checksum for $NodeArchive"
    }

    $expectedHash = ($checksumLine.Trim() -split "\s+")[0].ToLowerInvariant()
    $actualHash = (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expectedHash -ne $actualHash) {
        Remove-Item $archivePath -Force -ErrorAction SilentlyContinue
        throw "Node.js archive checksum mismatch. The archive was not extracted."
    }

    Expand-Archive -Path $archivePath -DestinationPath $ToolsRoot -Force
    Remove-Item $archivePath -Force -ErrorAction SilentlyContinue

    if (-not (Test-Path $NodeExe) -or -not (Test-Path $NpmCmd)) {
        throw "Portable Node.js extraction did not produce node.exe and npm.cmd."
    }
}

function ConvertTo-TomlString([string]$Value) {
    $escaped = $Value.Replace("\", "\\").Replace('"', '\"')
    return '"' + $escaped + '"'
}

function Add-ChatGptMcpConfig {
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }
    New-Item -ItemType Directory -Path $codexHome -Force | Out-Null
    $configPath = Join-Path $codexHome "config.toml"
    $current = if (Test-Path $configPath) { Get-Content -Path $configPath -Raw } else { "" }

    $begin = "# BEGIN NODETOOL MCP"
    $end = "# END NODETOOL MCP"
    $nodeValue = ConvertTo-TomlString $NodeExe
    $entryValue = ConvertTo-TomlString $McpEntry
    $cwdValue = ConvertTo-TomlString $RepoRoot
    $block = @"
# BEGIN NODETOOL MCP
[mcp_servers.nodetool]
command = $nodeValue
args = [$entryValue, "serve"]
cwd = $cwdValue
env = { NODETOOL_API_URL = "http://127.0.0.1:7777" }
startup_timeout_sec = 120
tool_timeout_sec = 900
# END NODETOOL MCP
"@

    if ($current -match '(?m)^\[mcp_servers\.nodetool\]\s*$' -and
        ($current -notmatch [regex]::Escape($begin) -or $current -notmatch [regex]::Escape($end))) {
        Write-Warning "A NodeTool MCP section already exists in $configPath without installer markers. It was left unchanged."
        return
    }

    if ($current -match [regex]::Escape($begin)) {
        $pattern = '(?ms)^# BEGIN NODETOOL MCP\r?\n.*?^# END NODETOOL MCP\r?\n?'
        $current = [regex]::Replace($current, $pattern, "")
    }

    if (Test-Path $configPath) {
        Copy-Item $configPath "$configPath.bak.$(Get-Date -Format yyyyMMdd-HHmmss)"
    }

    $prefix = $current.TrimEnd()
    $newline = [Environment]::NewLine
    $content = if ([string]::IsNullOrWhiteSpace($prefix)) {
        $block + $newline
    }
    else {
        $prefix + $newline + $newline + $block + $newline
    }

    [System.IO.File]::WriteAllText(
        $configPath,
        $content,
        [System.Text.UTF8Encoding]::new($false)
    )
    Write-Host "Registered NodeTool in $configPath (shared by ChatGPT Desktop and Codex)." -ForegroundColor Green
}
function Add-JsonMcpConfig([string]$ConfigPath, [string]$ServerName, [object]$Entry) {
    $configDirectory = Split-Path -Parent $ConfigPath
    New-Item -ItemType Directory -Path $configDirectory -Force | Out-Null

    if (Test-Path $ConfigPath) {
        try {
            $config = Get-Content -Path $ConfigPath -Raw | ConvertFrom-Json
        }
        catch {
            Write-Warning "Could not parse $ConfigPath as JSON. It was left untouched."
            return
        }
    }
    else {
        $config = [pscustomobject]@{}
    }

    if (-not $config.PSObject.Properties["mcpServers"]) {
        $config | Add-Member -NotePropertyName "mcpServers" -NotePropertyValue ([pscustomobject]@{})
    }

    $servers = $config.mcpServers
    if ($servers.PSObject.Properties.Name -contains $ServerName) {
        Write-Warning "$ServerName already exists in $ConfigPath; leaving the existing entry unchanged."
        return
    }

    $servers | Add-Member -NotePropertyName $ServerName -NotePropertyValue $Entry

    if (Test-Path $ConfigPath) {
        Copy-Item $ConfigPath "$ConfigPath.bak.$(Get-Date -Format yyyyMMdd-HHmmss)"
    }

    $json = $config | ConvertTo-Json -Depth 80
    [System.IO.File]::WriteAllText(
        $ConfigPath,
        $json,
        [System.Text.UTF8Encoding]::new($false)
    )
    Write-Host "Registered NodeTool in $ConfigPath." -ForegroundColor Green
}

Write-Step "Checking Windows and prerequisites"
if ($env:OS -ne "Windows_NT") {
    throw "This bootstrap script is for Windows."
}

$git = Get-Command git -ErrorAction SilentlyContinue
if (-not $git) {
    throw "Git for Windows is required. Install Git, then run this script again."
}

Write-Step "Preparing the RaidanStudio NodeTool source"
if (Test-Path (Join-Path $RepoRoot ".git")) {
    $origin = (& git -C $RepoRoot remote get-url origin 2>$null).Trim()
    if ($origin -notmatch "raidanstudio/nodetool") {
        throw "The existing folder is a Git repository, but its origin is not raidanstudio/nodetool. No files were changed."
    }

    $dirty = & git -C $RepoRoot status --porcelain
    if ($dirty) {
        throw "The existing NodeTool checkout has uncommitted changes. Commit or back them up before updating; this script will not overwrite them."
    }

    & git -C $RepoRoot fetch origin $Branch
    if ($LASTEXITCODE -ne 0) { throw "Could not fetch branch $Branch." }
    & git -C $RepoRoot checkout $Branch
    if ($LASTEXITCODE -ne 0) { throw "Could not check out branch $Branch." }
    & git -C $RepoRoot pull --ff-only origin $Branch
    if ($LASTEXITCODE -ne 0) { throw "Could not fast-forward branch $Branch." }
}
elseif (Test-Path $RepoRoot) {
    throw "InstallRoot exists but is not a Git checkout. Choose another folder or move the existing folder; nothing was overwritten."
}
else {
    $parent = Split-Path -Parent $RepoRoot
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
    & git clone --branch $Branch --single-branch --depth 1 $RepoUrl $RepoRoot
    if ($LASTEXITCODE -ne 0) { throw "Git clone failed for $RepoUrl ($Branch)." }
}

Write-Step "Preparing isolated Node.js $NodeVersion"
Get-PortableNode
$env:PATH = "$NodeHome;$env:PATH"
$nodeReported = (& $NodeExe --version).Trim()
if ($nodeReported -ne "v$NodeVersion") {
    throw "Expected Node.js v$NodeVersion but found $nodeReported."
}
Write-Host "Using $nodeReported from $NodeHome"

Write-Step "Creating data folders"
foreach ($folder in @("Projects", "Exports", "Backups", "References", "Logs")) {
    New-Item -ItemType Directory -Path (Join-Path $DataRoot $folder) -Force | Out-Null
}
Write-Host "Project data root: $DataRoot"

if (-not $SkipBuild) {
    Write-Step "Installing locked dependencies"
    if (-not (Test-Path (Join-Path $RepoRoot "package-lock.json"))) {
        throw "package-lock.json is missing; refusing an unpinned dependency install."
    }
    Invoke-Checked $NpmCmd @("ci", "--no-audit", "--no-fund") $RepoRoot

    if ($TranslateArabic) {
        $translator = Join-Path $RepoRoot "scripts\translate-arabic-catalog.mjs"
        if (-not (Test-Path $translator)) {
            throw "Arabic catalog translator is missing from this branch."
        }

        $cliAvailable = Get-Command $ArabicEngine -ErrorAction SilentlyContinue
        if (-not $cliAvailable) {
            throw "$ArabicEngine CLI was not found in PATH. Authenticate it interactively first, then rerun with -TranslateArabic."
        }

        $confirmation = Read-Host "Arabic localization will use your $ArabicEngine account quota. No Flow credits are used. Continue? (y/N)"
        if ($confirmation -notmatch '^(y|yes)$') {
            throw "Arabic translation was not started because consent was not given."
        }

        Invoke-Checked $NodeExe @($translator, "--engine", $ArabicEngine, "--resume") $RepoRoot
    }

    Write-Step "Building NodeTool packages"
    Invoke-Checked $NpmCmd @("run", "build:packages") $RepoRoot

    Write-Step "Building the web application"
    Write-Step "Building the web application"
    Invoke-Checked $NpmCmd @("run", "build", "--workspace=web") $RepoRoot

    Write-Step "Building native desktop helpers"
    Invoke-Checked $NodeExe @("electron\scripts\build-vst-host.mjs", "--test") $RepoRoot
    Invoke-Checked $NodeExe @("electron\scripts\build-account-helper.mjs", "--test") $RepoRoot

    $ElectronRoot = Join-Path $RepoRoot "electron"
    Write-Step "Preparing the Electron desktop shell and Chrome extension"
    Invoke-Checked $NpmCmd @("run", "vite:build") $ElectronRoot
    Invoke-Checked $NpmCmd @("run", "prepare-backend") $ElectronRoot
    Invoke-Checked $NpmCmd @("run", "prepare-mcpb") $ElectronRoot
    Invoke-Checked $NpmCmd @("run", "prepare-chrome-extension") $ElectronRoot

    Write-Step "Building the Windows x64 installer"
    Invoke-Checked $NpmCmd @("exec", "--", "electron-builder", "--config", "electron-builder.json", "--win", "--x64", "--publish", "never") $ElectronRoot

    Write-Step "Smoke-checking the packaged backend"
    $packedBackend = Join-Path $RepoRoot "electron\dist\win-unpacked\resources\backend"
    if (-not (Test-Path $packedBackend)) {
        throw "Packaged backend was not found at $packedBackend."
    }
    Invoke-Checked $NodeExe @("scripts\smoke-backend-bundle.mjs", $packedBackend) $RepoRoot
}
else {
    Write-Warning "Build was skipped. MCP registration requires the built cli-mcp package."
}

$McpEntry = Join-Path $RepoRoot "packages\cli-mcp\dist\nodetool.js"
if (-not $SkipMcpRegistration) {
    if (-not (Test-Path $McpEntry)) {
        throw "NodeTool MCP entrypoint is missing at $McpEntry. Build packages before registering MCP."
    }

    Write-Step "Registering NodeTool MCP with ChatGPT Desktop, Gemini CLI, and Antigravity CLI"
    Add-ChatGptMcpConfig

    $geminiConfig = Join-Path $HOME ".gemini\settings.json"
    $geminiEntry = [pscustomobject]@{
        command = $NodeExe
        args = @($McpEntry, "serve")
        cwd = $RepoRoot
        env = [pscustomobject]@{ NODETOOL_API_URL = "http://127.0.0.1:7777" }
        timeout = 900000
        trust = $false
    }
    Add-JsonMcpConfig $geminiConfig "nodetool" $geminiEntry

    $antigravityConfig = Join-Path $HOME ".gemini\config\mcp_config.json"
    $antigravityEntry = [pscustomobject]@{
        command = $NodeExe
        args = @($McpEntry, "serve")
        env = [pscustomobject]@{ NODETOOL_API_URL = "http://127.0.0.1:7777" }
        timeoutSeconds = 900
        disabled = $false
    }
    Add-JsonMcpConfig $antigravityConfig "nodetool" $antigravityEntry
}

Write-Step "Checking optional Google CLIs"
foreach ($cliName in @("agy", "gemini")) {
    $cli = Get-Command $cliName -ErrorAction SilentlyContinue
    if ($cli) {
        Write-Host "$cliName found: $($cli.Source)" -ForegroundColor Green
    }
    else {
        Write-Warning "$cliName was not found in PATH. NodeTool can still use its built-in Google Flow and Gemini Web browser providers."
    }
}

if (-not $SkipBuild) {
    $installer = Get-ChildItem -Path (Join-Path $RepoRoot "electron\dist") -Filter "*Setup*.exe" -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1

    if (-not $installer) {
        throw "Electron build completed but no Windows Setup EXE was found in electron\dist."
    }

    Write-Host ""
    Write-Host "Windows installer: $($installer.FullName)" -ForegroundColor Green
    if ($Install) {
        Write-Step "Launching the NodeTool installer"
        Start-Process -FilePath $installer.FullName -Wait
    }
}

Write-Host ""
Write-Host "Bootstrap preparation finished." -ForegroundColor Green
Write-Host "Restart ChatGPT Desktop, Gemini CLI, and Antigravity CLI to load the NodeTool MCP server."
Write-Host "In NodeTool Settings, set PROJECTS DIR to: $(Join-Path $DataRoot 'Projects')"
Write-Host "Connect the NodeTool Chrome extension to the Chrome profile signed into Google Flow."
Write-Host "No API keys or browser credentials were read, copied, or written by this script."
