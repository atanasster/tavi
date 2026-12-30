# Installs a prebuilt Tavi from a GitHub Release on Windows 11 (x64 or ARM64),
# for people who are not building it from source:
#
#   irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
#
# It takes the release's archive for this processor: Tavi with every pack and a
# Node.js of its own, so nothing has to be there before. It is checked against
# the release's SHA256SUMS and unpacked into one private tree
# (%LOCALAPPDATA%\Programs\tavi\app, its Node.js in ...\tavi\node), and `tavi.cmd` is written into
# $TAVI_BIN_DIR. With npm instead, on your own Node.js 24.15.0 or later: when you
# ask for it (TAVI_USE_NODE=1), where the release has no archive, and over an
# install made that way. Packs chosen with the settings below are installed with
# the archive's Node.js and npm. No package's install script runs.
#
# Settings, from the environment:
#   TAVI_INSTALL_PROFILE  device (Tavi's core alone) or full (every pack; the default)
#   TAVI_PACKS            a comma-separated list of packs to add, such as pdf,telegram; core is always installed
#   TAVI_VERSION          a release such as 0.1.0 (default: the latest)
#   TAVI_HOME             where the app is kept (default: %LOCALAPPDATA%\Programs\tavi)
#   TAVI_BIN_DIR          where `tavi.cmd` is written (default: $TAVI_HOME\bin)
#   TAVI_USE_NODE         1 installs with npm on your own Node.js; 0 takes the archive, over an install made with npm too
#   TAVI_SKIP_CHROMIUM    1 skips the browser tools' Chromium, and with npm Playwright too (implied when the browser pack is not installed)
#   TAVI_RELEASE_BASE     a URL or local folder to install from instead of GitHub
#   TAVI_ROLLBACK         1 goes back to the install before the last one ($TAVI_HOME\app.old), downloading nothing
#   TAVI_NO_PROMPT        1 disables interactive prerequisite prompts
#   TAVI_NO_START         1 does not start Tavi at the end of a first install; without a terminal, or with TAVI_NO_PROMPT, it never is
#   TAVI_NO_PATH          1 leaves your user PATH as it is (by default $TAVI_BIN_DIR is added when no PATH has it)

$scriptFile = $MyInvocation.MyCommand.Path
$exitCode = 0

try {
  & {
    $ErrorActionPreference = "Stop"
    Set-StrictMode -Version Latest

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13
    } catch {
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    }

    $NODE_FLOOR = "24.15.0"
    $REPOSITORY = "atanasster/tavi"

    function Say([string]$Message) {
      Write-Host "tavi: $Message"
    }

    function Fail([string]$Message) {
      throw [System.InvalidOperationException]::new("tavi: $Message")
    }

    # What a program prints, or nothing when it fails or cannot start. In Windows PowerShell a line it writes to stderr
    # is an error once that is redirected, which would stop this script.
    function Read-Program([string]$Program, [string[]]$Arguments) {
      $prevEap = $ErrorActionPreference
      $ErrorActionPreference = "Continue"
      try {
        $said = @(& $Program @Arguments 2>$null)
        if ($LASTEXITCODE -ne 0) { return "" }
        return "$($said | Select-Object -Last 1)".Trim()
      } catch {
        return ""
      } finally {
        $ErrorActionPreference = $prevEap
      }
    }

    # Moves a folder, trying for a while: a virus scanner may still hold a file that was just written.
    function Move-Folder([string]$From, [string]$To) {
      for ($attempt = 1; ; $attempt++) {
        try {
          Move-Item -LiteralPath $From -Destination $To
          return
        } catch {
          if ($attempt -ge 10) { throw }
          Start-Sleep -Milliseconds 500
        }
      }
    }

    function Is-Interactive {
      if ($env:TAVI_NO_PROMPT -eq "1") { return $false }
      try {
        return [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
      } catch {
        return $false
      }
    }

    function Refresh-ProcessPath {
      $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
      $user = [Environment]::GetEnvironmentVariable("Path", "User")
      $parts = @(@($machine, $user) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
      if ($parts.Count -gt 0) {
        $env:PATH = ($parts -join ";")
      }
    }

    function Resolve-NpmCli {
      $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
      if ($null -ne $nodeCmd) {
        $candidate = Join-Path (Split-Path -Parent $nodeCmd.Source) "node_modules\npm\bin\npm-cli.js"
        if (Test-Path -LiteralPath $candidate) { return $candidate }
      }
      return $null
    }

    function Test-NodeFloor([string]$Floor) {
      $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
      $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
      $npmCli = Resolve-NpmCli
      if ($null -eq $nodeCmd -or ($null -eq $npmCmd -and $null -eq $npmCli)) { return $null }
      $ver = Read-Program "node" @("-p", "process.versions.node")
      if ($ver -eq "") { return $null }
      $a = @($ver.Split(".") | ForEach-Object { [int]$_ })
      $b = @($Floor.Split(".") | ForEach-Object { [int]$_ })
      $diff = ($a[0] - $b[0])
      if ($diff -eq 0) { $diff = $a[1] - $b[1] }
      if ($diff -eq 0) { $diff = $a[2] - $b[2] }
      return @{ Version = $ver; Ok = ($diff -ge 0) }
    }

    # Asks for the Node.js that npm needs, with winget where a person can answer; stops without one.
    function Confirm-Node([string]$Why) {
      $nodeCheck = Test-NodeFloor $NODE_FLOOR
      if ($null -eq $nodeCheck -or -not $nodeCheck.Ok) {
        $reason = if ($null -eq $nodeCheck) {
          "Node.js $NODE_FLOOR or later (with npm) is needed."
        } else {
          "Node.js $($nodeCheck.Version) is too old: Tavi needs $NODE_FLOOR or later."
        }
        $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
        if ($null -ne $wingetCmd -and (Is-Interactive)) {
          Say $reason
          $reply = Read-Host "Install Node.js 24 now with winget? [Y/n]"
          if ([string]::IsNullOrWhiteSpace($reply) -or $reply -match "^[Yy]") {
            Say "installing Node.js 24 with winget"
            & winget install --id OpenJS.NodeJS.24 --exact --accept-package-agreements --accept-source-agreements
            if ($LASTEXITCODE -ne 0) {
              Fail "winget install OpenJS.NodeJS.24 failed; install Node.js $NODE_FLOOR+ from https://nodejs.org and re-run"
            }
            Refresh-ProcessPath
            $nodeCheck = Test-NodeFloor $NODE_FLOOR
          }
        }
        if ($null -eq $nodeCheck -or -not $nodeCheck.Ok) {
          Fail "$reason$Why Install with: winget install OpenJS.NodeJS.24 (or from https://nodejs.org)"
        }
      }
    }

    # Check Visual C++ Redistributable (needed by native addons such as MXC)
    $vcDll = Join-Path $env:SystemRoot "System32\vcruntime140.dll"
    if (-not (Test-Path -LiteralPath $vcDll)) {
      Say "Visual C++ 2015-2022 Redistributable (vcruntime140.dll) was not found in System32."
      $archId = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "Microsoft.VCRedist.2015+.arm64" } else { "Microsoft.VCRedist.2015+.x64" }
      $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
      if ($null -ne $wingetCmd -and (Is-Interactive)) {
        $reply = Read-Host "Install $archId now with winget? [Y/n]"
        if ([string]::IsNullOrWhiteSpace($reply) -or $reply -match "^[Yy]") {
          & winget install --id $archId --exact --accept-package-agreements --accept-source-agreements | Out-Null
        }
      } else {
        Say "if the sandbox fails to load, install it with: winget install $archId"
      }
    }

    $version = if ($null -ne $env:TAVI_VERSION) { $env:TAVI_VERSION.Trim() -replace "^v", "" } else { "" }
    if (-not [string]::IsNullOrWhiteSpace($env:TAVI_RELEASE_BASE)) {
      $releaseBase = $env:TAVI_RELEASE_BASE.Trim().TrimEnd("/", "\")
    } elseif (-not [string]::IsNullOrWhiteSpace($version)) {
      $releaseBase = "https://github.com/$REPOSITORY/releases/download/v$version"
    } else {
      $releaseBase = "https://github.com/$REPOSITORY/releases/latest/download"
    }

    $defaultHome = Join-Path $env:LOCALAPPDATA "Programs\tavi"
    $taviHome = if (-not [string]::IsNullOrWhiteSpace($env:TAVI_HOME)) { $env:TAVI_HOME.Trim() } else { $defaultHome }
    $taviBin = if (-not [string]::IsNullOrWhiteSpace($env:TAVI_BIN_DIR)) { $env:TAVI_BIN_DIR.Trim() } else { Join-Path $taviHome "bin" }
    $marker = ".tavi-install.json"

    function Write-TaviShim([string]$BinDir, [string]$HomeDir) {
      New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
      $exePath = Join-Path $HomeDir "app\node_modules\@tavi\cli\dist\executable.mjs"
      $escapedExe = $exePath.Replace("%", "%%")
      $shimPath = Join-Path $BinDir "tavi.cmd"
      # On the Node.js an archive came with, else on yours: whichever app is in place. It is beside the app: Windows cannot move a folder a program in it runs from,
      # and a change of packs moves the app.
      # With goto, not a block: a ")" among the arguments would end one.
      $ownNode = (Join-Path $HomeDir "node\node.exe").Replace("%", "%%")
      $shimContent = "@echo off`r`nsetlocal`r`nchcp 65001 >nul 2>nul`r`nif exist `"$ownNode`" goto own`r`nnode `"$escapedExe`" %*`r`nexit /b`r`n:own`r`n`"$ownNode`" `"$escapedExe`" %*`r`n"
      [System.IO.File]::WriteAllText($shimPath, $shimContent, $utf8NoBom)
      return $shimPath
    }

    # The user PATH is changed only when it is needed: when neither it, the machine's PATH nor this session's has $Dir
    # already, and TAVI_NO_PATH is not set. What it adds is said, with how to take it out again.
    function Add-UserPath([string]$Dir) {
      $current = [Environment]::GetEnvironmentVariable("Path", "User")
      $entries = @()
      if (-not [string]::IsNullOrWhiteSpace($current)) {
        $entries = @($current.Split(";") | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
      }
      $normalized = $Dir.TrimEnd("\")
      $onPath = {
        param([string]$List)
        if ([string]::IsNullOrWhiteSpace($List)) { return $false }
        $found = @($List.Split(";") | Where-Object { $_.TrimEnd("\").Equals($normalized, [System.StringComparison]::OrdinalIgnoreCase) })
        return $found.Count -gt 0
      }
      $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
      $noPath = if ($null -ne $env:TAVI_NO_PATH) { $env:TAVI_NO_PATH.Trim() } else { "" }
      if ((& $onPath $current) -or (& $onPath $machine) -or (& $onPath $env:PATH)) {
        # Already found: nothing to change.
      } elseif ($noPath -ne "" -and $noPath -ne "0" -and $noPath -ne "false") {
        Say "your user PATH is left as it is (TAVI_NO_PATH); run $(Join-Path $Dir 'tavi.cmd'), or add $Dir to your PATH"
      } else {
        Say "adding $Dir to your user PATH ('tavi uninstall' takes it out again; TAVI_NO_PATH=1 leaves PATH alone)"
        $updated = (@($entries) + @($Dir)) -join ";"
        [Environment]::SetEnvironmentVariable("Path", $updated, "User")
        try {
          if (-not ("TaviInstaller.NativeMethods" -as [type])) {
            Add-Type -Namespace TaviInstaller -Name NativeMethods -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Auto)]
public static extern System.IntPtr SendMessageTimeout(
  System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam,
  uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);
"@ -ErrorAction SilentlyContinue
          }
          $result = [UIntPtr]::Zero
          [void][TaviInstaller.NativeMethods]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, "Environment", 0x0002, 5000, [ref]$result)
        } catch {
          # Non-fatal if WM_SETTINGCHANGE cannot be broadcast (e.g. headless session)
        }
      }
      $procEntries = @(($env:PATH -split ";") | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
      $inProc = @($procEntries | Where-Object { $_.TrimEnd("\").Equals($normalized, [System.StringComparison]::OrdinalIgnoreCase) })
      if ($inProc.Count -eq 0) {
        $env:PATH = "$Dir;$env:PATH"
      }
    }

    New-Item -ItemType Directory -Force -Path $taviHome | Out-Null
    # One install into a home at a time. The lock holds the installer's process id, as install.sh's does, so a lock
    # whose installer is gone (its window or SSH session closed, the machine down) is taken over.
    $lockDir = Join-Path $taviHome ".install.lock"
    try {
      New-Item -ItemType Directory -Path $lockDir -ErrorAction Stop | Out-Null
    } catch {
      $holder = (Get-Content -LiteralPath (Join-Path $lockDir "pid") -Raw -ErrorAction SilentlyContinue)
      $holder = if ($null -ne $holder) { $holder.Trim() } else { "" }
      if ($holder -notmatch "^[0-9]+$" -or $null -ne (Get-Process -Id ([int]$holder) -ErrorAction SilentlyContinue)) {
        Fail "another install into $taviHome is running (if none is, remove $lockDir)"
      }
      # Moved aside in one step, then checked: of two runs that saw the same dead holder only one moves its lock, and
      # a lock a live run made meanwhile is put back rather than removed.
      $aside = "$lockDir.stale-$PID"
      try {
        Move-Item -LiteralPath $lockDir -Destination $aside -ErrorAction Stop
      } catch {
        Fail "another install into $taviHome is running (if none is, remove $lockDir)"
      }
      $moved = (Get-Content -LiteralPath (Join-Path $aside "pid") -Raw -ErrorAction SilentlyContinue)
      if ($null -eq $moved -or $moved.Trim() -ne $holder) {
        Move-Item -LiteralPath $aside -Destination $lockDir -ErrorAction SilentlyContinue
        Fail "another install into $taviHome is running (if none is, remove $lockDir)"
      }
      Say "an install that stopped left its lock; taking it over"
      Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue
      try {
        New-Item -ItemType Directory -Path $lockDir -ErrorAction Stop | Out-Null
      } catch {
        Fail "another install into $taviHome is running (if none is, remove $lockDir)"
      }
    }
    [System.IO.File]::WriteAllText((Join-Path $lockDir "pid"), "$PID`n", $utf8NoBom)

    $work = $null
    $startShim = $null
    $ownPath = "$(Join-Path $taviHome 'app.new\node');"
    try {
      $appDir = Join-Path $taviHome "app"
      $appNew = Join-Path $taviHome "app.new"
      $appOld = Join-Path $taviHome "app.old"
      $nodeDir = Join-Path $taviHome "node"
      $nodeOld = Join-Path $taviHome "node.old"

      # Crash recovery between renames
      if (-not (Test-Path -LiteralPath $nodeDir) -and (Test-Path -LiteralPath $nodeOld)) { Move-Folder $nodeOld $nodeDir }
      if (-not (Test-Path -LiteralPath $appDir)) {
        if (Test-Path -LiteralPath (Join-Path $appNew $marker)) {
          Say "finishing an install that stopped while swapping in the new one"
          Move-Item -LiteralPath $appNew -Destination $appDir
          if (Test-Path -LiteralPath $appOld) { Remove-Item -LiteralPath $appOld -Recurse -Force }
        } elseif (Test-Path -LiteralPath $appOld) {
          Say "an install stopped while swapping in the new one: the one before it is back"
          Move-Item -LiteralPath $appOld -Destination $appDir
          if (Test-Path -LiteralPath $appNew) { Remove-Item -LiteralPath $appNew -Recurse -Force }
        }
      }

      # The programs running from the app: Windows cannot move a folder a program in it runs from.
      $running = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object {
          $line = "$($_.ExecutablePath) $($_.CommandLine)"
          @("$appDir\", "$nodeDir\") | Where-Object { $line.IndexOf($_, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }
        })
      if ($running.Count -gt 0) {
        Fail "Tavi is running from $appDir (process $(@($running | ForEach-Object { $_.ProcessId }) -join ', ')): stop it, then run this again; nothing was changed"
      }

      # Rollback mode (TAVI_ROLLBACK=1)
      $rollback = if ($null -ne $env:TAVI_ROLLBACK) { $env:TAVI_ROLLBACK.Trim() } else { "" }
      if ($rollback -ne "" -and $rollback -ne "0" -and $rollback -ne "false") {
        # A complete tree: its marker written, or an install from before packs (0.5.0 and earlier wrote none) with its CLI.
        $oldCli = Join-Path $appOld "node_modules\@tavi\cli\package.json"
        if (-not (Test-Path -LiteralPath (Join-Path $appOld $marker)) -and -not (Test-Path -LiteralPath $oldCli)) {
          Fail "there is no earlier install in $appOld to go back to"
        }
        if (Test-Path -LiteralPath $appNew) { Remove-Item -LiteralPath $appNew -Recurse -Force }
        Move-Folder $appDir $appNew
        Move-Folder $appOld $appDir
        Move-Folder $appNew $appOld
        $shim = Write-TaviShim $taviBin $taviHome
        $verOut = Read-Program $shim @("--version")
        if ($verOut -eq "") { $verOut = "the install before" }
        Say "back to $verOut in $appDir; restart tavi serve"
        return
      }

      function Fetch-ReleaseFile([string]$Name, [string]$Dest) {
        if ($releaseBase -match "^https?://") {
          $url = "$releaseBase/$Name"
          $attempt = 0
          while ($attempt -lt 3) {
            $attempt += 1
            try {
              Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $Dest
              return
            } catch {
              if ($attempt -ge 3) { Fail "could not download $url`: $($_.Exception.Message)" }
              Start-Sleep -Seconds $attempt
            }
          }
        } else {
          $src = Join-Path $releaseBase $Name
          if (-not (Test-Path -LiteralPath $src)) { Fail "$src is not there" }
          Copy-Item -LiteralPath $src -Destination $Dest -Force
        }
      }

      function Verify-Checksums([string]$ListPath) {
        $lines = @(Get-Content -LiteralPath $ListPath | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        foreach ($line in $lines) {
          if ($line -notmatch "^([0-9a-fA-F]{64})\s+\*?(.+)$") {
            Fail "unexpected checksum line in $ListPath`: $line"
          }
          $expected = $Matches[1].ToLowerInvariant()
          $fileName = $Matches[2].Trim()
          $target = Join-Path $work $fileName
          if (-not (Test-Path -LiteralPath $target)) { return $false }
          $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
          if ($actual -ne $expected) { return $false }
        }
        return $true
      }

      # An archive with curl, which Windows has: Invoke-WebRequest takes minutes over one, and says nothing meanwhile.
      function Fetch-Archive([string]$Name, [string]$Dest) {
        $curl = Join-Path $env:SystemRoot "System32\curl.exe"
        if ($releaseBase -notmatch "^https?://" -or -not (Test-Path -LiteralPath $curl)) {
          $ProgressPreference = "SilentlyContinue"
          Fetch-ReleaseFile $Name $Dest
          return
        }
        $how = if (Is-Interactive) { "--progress-bar" } else { "-sS" }
        & $curl -fL $how --retry 3 -o $Dest "$releaseBase/$Name"
        if ($LASTEXITCODE -ne 0) { Fail "could not download $releaseBase/$Name (curl said $LASTEXITCODE)" }
      }

      $work = Join-Path ([System.IO.Path]::GetTempPath()) ("tavi-install-" + [System.Guid]::NewGuid().ToString("N"))
      New-Item -ItemType Directory -Force -Path $work | Out-Null

      Say "downloading the release from $releaseBase"
      $sumsPath = Join-Path $work "SHA256SUMS"
      Fetch-ReleaseFile "SHA256SUMS" $sumsPath

      $sumLines = @(Get-Content -LiteralPath $sumsPath | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
      $manifestLine = $null
      $lockLine = $null
      $archive = $null
      $archiveLine = $null
      # The processor's own, whichever this PowerShell was built for.
      $target = if ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq "Arm64") { "win32-arm64" } else { "win32-x64" }
      foreach ($line in $sumLines) {
        if ($line -notmatch "^[0-9a-fA-F]{64}\s+\*?(.+)$") {
          Fail "the release's SHA256SUMS has an unexpected line: $line"
        }
        $name = $Matches[1].Trim()
        if ($name.Contains("/") -or $name.Contains("\") -or $name.StartsWith(".")) {
          Fail "the release's SHA256SUMS names an unexpected file: $name"
        }
        if ($name -eq "packs.json") { $manifestLine = $line }
        if ($name -eq "tavi-lock.json") { $lockLine = $line }
        if ($name.EndsWith("-$target.tar.gz")) {
          $archive = $name
          $archiveLine = $line
        }
      }
      if ($null -eq $manifestLine) {
        Fail "the release at $releaseBase has no packs.json: it is older than pack selection"
      }
      $manifestSha = Join-Path $work "manifest.sha256"
      [System.IO.File]::WriteAllText($manifestSha, "$manifestLine`n", $utf8NoBom)
      Fetch-ReleaseFile "packs.json" (Join-Path $work "packs.json")
      if (-not (Verify-Checksums $manifestSha)) {
        Fail "the release's packs.json does not match SHA256SUMS; nothing was installed"
      }

      # The archive for this processor, unless the npm on the computer is to do it.
      $useNode = if ($null -ne $env:TAVI_USE_NODE) { $env:TAVI_USE_NODE.Trim() } else { "" }
      $noArchive = " This release has no archive for $target."
      if ($useNode -eq "0" -or $useNode -eq "false") {
        if ($null -eq $archive) { Fail $noArchive.Trim() }
      } elseif ($useNode -ne "") {
        $archive = $null
        $noArchive = ""
      } elseif ($null -ne $archive -and (Test-Path -LiteralPath $appDir) -and -not (Test-Path -LiteralPath $nodeDir)) {
        $yours = Test-NodeFloor $NODE_FLOOR
        if ($null -ne $yours -and $yours.Ok) {
          Say "installing with npm on your Node.js, as before (TAVI_USE_NODE=0 changes to a Node.js of Tavi's own)"
          $archive = $null
        }
      }

      if (Test-Path -LiteralPath $appNew) { Remove-Item -LiteralPath $appNew -Recurse -Force }
      New-Item -ItemType Directory -Force -Path $appNew | Out-Null
      if ($null -ne $archive) {
        Say "downloading $archive (Tavi with its own Node.js)"
        $archivePath = Join-Path $work $archive
        Fetch-Archive $archive $archivePath
        $archiveSha = Join-Path $work "archive.sha256"
        [System.IO.File]::WriteAllText($archiveSha, "$archiveLine`n", $utf8NoBom)
        if (-not (Verify-Checksums $archiveSha)) {
          Fail "$archive does not match SHA256SUMS; nothing was installed"
        }
        Say "unpacking it"
        & (Join-Path $env:SystemRoot "System32\tar.exe") -xzf $archivePath -C $appNew
        if ($LASTEXITCODE -ne 0) {
          Fail "$archive could not be unpacked; the Tavi installed before, if any, is unchanged"
        }
        Remove-Item -LiteralPath $archivePath -Force
        # First on PATH from here on: this script's own Node.js, and npm's.
        $env:PATH = "$ownPath$env:PATH"
        if ((Read-Program (Join-Path $appNew "node\node.exe") @("--version")) -eq "") {
          Fail "the Node.js in $archive does not run here; with Node.js $NODE_FLOOR or later installed, TAVI_USE_NODE=1 uses that one"
        }
      } else {
        Confirm-Node $noArchive
      }

      # Resolve packs, tarballs, external deps, and marker via Node (identical semantics to install.sh)
      $resolverScript = @'
const fs = require("node:fs");
const path = require("node:path");
const [work, previous, hadApp, releaseBase] = process.argv.slice(2);
const note = (message) => console.log(`tavi: ${message}`);
const stop = (message) => {
  console.error(`tavi: ${message}`);
  process.exit(1);
};
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(work, "packs.json"), "utf8"));
} catch {
  stop("the release's packs.json could not be read; nothing was installed");
}
if (manifest?.schema !== 1 || !Array.isArray(manifest.packs) || typeof manifest.profiles !== "object")
  stop("the release's packs.json is not one this installer reads (schema 1); nothing was installed");
const byId = new Map(manifest.packs.map((pack) => [pack.id, pack]));
if (!byId.has("core")) stop("the release's packs.json has no core pack; nothing was installed");
const ids = [...byId.keys()];
const words = (value) => (value ?? "").split(",").map((word) => word.trim()).filter((word) => word !== "");
if ((process.env.TAVI_PROFILE ?? "").trim() !== "")
  note("TAVI_PROFILE is the runtime's setting and does not choose packs; TAVI_INSTALL_PROFILE does");
const profile = (process.env.TAVI_INSTALL_PROFILE ?? "").trim();
const asked = words(process.env.TAVI_PACKS);
const profiles = Object.keys(manifest.profiles);
if (profile !== "" && !profiles.includes(profile))
  stop(`TAVI_INSTALL_PROFILE=${profile} is no profile; the profiles are: ${profiles.join(", ")}`);
const unknown = asked.filter((id) => !byId.has(id));
if (unknown.length > 0) stop(`TAVI_PACKS names no pack ${unknown.join(", ")}; the packs are: ${ids.join(", ")}`);
let base;
if (profile !== "") base = manifest.profiles[profile];
else if (fs.existsSync(previous)) {
  let before;
  try {
    before = JSON.parse(fs.readFileSync(previous, "utf8")).packs;
  } catch {}
  if (Array.isArray(before) && before.every((id) => typeof id === "string")) {
    const gone = before.filter((id) => !byId.has(id));
    if (gone.length > 0) note(`no longer in this release, so left out: ${gone.join(", ")}`);
    base = before.filter((id) => byId.has(id));
    note("keeping the packs installed before (TAVI_PACKS adds to them; TAVI_INSTALL_PROFILE starts again from a profile)");
  } else if (asked.length > 0) {
    // The packs asked for repair it: core and those, as on a fresh install with TAVI_PACKS.
    note(`${previous} could not be read: installing core and TAVI_PACKS's packs, which repairs it`);
    base = [];
  } else stop(`${previous} could not be read; set TAVI_INSTALL_PROFILE (${profiles.join(" or ")}) or TAVI_PACKS to choose the packs`);
} else if (hadApp === "1") {
  note("the install before kept every pack: so does this one");
  base = manifest.profiles.full;
} else base = asked.length > 0 ? [] : manifest.profiles.full;
const chosen = [...base, ...asked];
// Core and every pack one of `ids` needs, then less the packs that do not run here and those needing one of them.
const runsHere = (pack) => pack.platforms == null || pack.platforms.includes(process.platform);
const withNeeds = (ids, leftOut) => {
  const wanted = new Set(["core", ...ids]);
  for (const id of wanted) for (const need of byId.get(id).needs ?? []) wanted.add(need);
  const kept = new Set();
  for (const pack of manifest.packs.filter((pack) => wanted.has(pack.id)))
    if (runsHere(pack)) kept.add(pack.id);
    else leftOut(`${pack.id} runs only on ${pack.platforms.join(", ")}: left out`);
  for (let dropped = true; dropped; ) {
    dropped = false;
    for (const id of kept) {
      const missing = (byId.get(id).needs ?? []).filter((need) => !kept.has(need));
      if (missing.length === 0) continue;
      kept.delete(id);
      dropped = true;
      leftOut(`${id} needs ${missing.join(", ")}, which does not run here: left out`);
    }
  }
  return kept;
};
const kept = withNeeds(chosen, note);
if (!kept.has("core")) stop(`Tavi's core does not run on ${process.platform}`);
const packs = manifest.packs.filter((pack) => kept.has(pack.id));
const sums = new Map(
  fs.readFileSync(path.join(work, "SHA256SUMS"), "utf8").split(/\r?\n/).filter((line) => line.trim() !== "")
    .map((line) => line.trim().split(/\s+\*?/))
    .map(([digest, file]) => [file, digest.toLowerCase()]),
);
const tarballs = new Map();
const names = new Map();
const external = new Map();
let playwright = "";
for (const pack of packs) {
  for (const entry of pack.packages) {
    if (typeof entry.file !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/.test(entry.file))
      stop(`the release's packs.json names an unexpected file: ${entry.file}`);
    if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256))
      stop(`the release's packs.json has no digest for ${entry.file}`);
    if (sums.get(entry.file) !== entry.sha256)
      stop(`packs.json and SHA256SUMS disagree about ${entry.file}; nothing was installed`);
    if (typeof entry.name !== "string" || !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(entry.name))
      stop(`the release's packs.json names an unexpected package: ${entry.name}`);
    tarballs.set(entry.file, entry.sha256);
    names.set(entry.name, entry.sha256);
  }
  for (const { name, range } of pack.external) {
    if (typeof name !== "string" || !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name))
      stop(`the release's packs.json names an unexpected package: ${name}`);
    if (typeof range !== "string" || !/^[0-9A-Za-z.^~<>=|*+][0-9A-Za-z.^~<>=|*+ -]*$/.test(range))
      stop(`the release's packs.json names an unexpected range for ${name}: ${range}`);
    if (name === "playwright") playwright = range;
    else external.set(name, range);
  }
}
const lines = (entries) => entries.map((entry) => `${entry}\n`).join("");
fs.writeFileSync(path.join(work, "packs.txt"), lines(packs.map((pack) => pack.id)));
fs.writeFileSync(path.join(work, "packages.sha256"), lines([...tarballs].map(([file, digest]) => `${digest}  ${file}`)));
fs.writeFileSync(path.join(work, "external.txt"), lines([...external].map(([name, range]) => `${name}@${range}`)));
const dependencies = Object.fromEntries(
  [...[...names].map(([name, digest]) => [name, `file:../cache/${digest}.tgz`]), ...external].sort(([a], [b]) => a.localeCompare(b)),
);
fs.writeFileSync(path.join(work, "dependencies.json"), JSON.stringify(dependencies));
fs.writeFileSync(path.join(work, "playwright.txt"), playwright);
const installed = { schema: 1, version: manifest.version, releaseBase, packs: packs.map((pack) => pack.id) };
// Whether these are the packs an archive has: the full profile's.
const full = withNeeds(manifest.profiles.full, () => {});
if (full.size === kept.size && [...full].every((id) => kept.has(id))) fs.writeFileSync(path.join(work, "as-archived"), "");
fs.writeFileSync(path.join(work, "marker.json"), `${JSON.stringify(installed, null, 2)}\n`);
note(`packs: ${packs.map((pack) => pack.id).join(", ")}`);
'@
      $resolverFile = Join-Path $work "resolve.cjs"
      [System.IO.File]::WriteAllText($resolverFile, $resolverScript, $utf8NoBom)
      $hadApp = if (Test-Path -LiteralPath $appDir) { "1" } else { "0" }
      & node $resolverFile $work (Join-Path $appDir $marker) $hadApp $releaseBase
      # The resolver has said why; nothing was installed.
      if ($LASTEXITCODE -ne 0) { Fail "nothing was installed" }

      $cacheDir = Join-Path $taviHome "cache"
      New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
      foreach ($meta in @("SHA256SUMS", "packs.json")) {
        $tmp = Join-Path $cacheDir "$meta.tmp"
        $dest = Join-Path $cacheDir $meta
        Copy-Item -LiteralPath (Join-Path $work $meta) -Destination $tmp -Force
        Move-Item -LiteralPath $tmp -Destination $dest -Force
      }

      function Invoke-NpmInstall([string[]]$ExtraArgs) {
        Push-Location $appNew
        $prevNotifier = $env:npm_config_update_notifier
        $prevEap = $ErrorActionPreference
        $env:npm_config_update_notifier = "false"
        $ErrorActionPreference = "Continue"
        try {
          $npmCli = Resolve-NpmCli
          if ($null -ne $npmCli) {
            & node $npmCli install --no-audit --no-fund --ignore-scripts --loglevel=error @ExtraArgs 2>&1 | Out-Host
          } else {
            & npm.cmd install --no-audit --no-fund --ignore-scripts --loglevel=error @ExtraArgs 2>&1 | Out-Host
          }
          return $LASTEXITCODE
        } finally {
          $ErrorActionPreference = $prevEap
          $env:npm_config_update_notifier = $prevNotifier
          Pop-Location
        }
      }

      if ($null -ne $archive -and (Test-Path -LiteralPath (Join-Path $work "as-archived"))) {
        Say "every pack chosen is in the archive"
      } else {
        $packagesSha = Join-Path $work "packages.sha256"
        $pkgLines = @(Get-Content -LiteralPath $packagesSha | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        foreach ($line in $pkgLines) {
          $parts = $line.Trim() -split "\s+"
          $tarName = $parts[1]
          Fetch-ReleaseFile $tarName (Join-Path $work $tarName)
        }
        if (-not (Verify-Checksums $packagesSha)) {
          Fail "a downloaded package does not match SHA256SUMS; nothing was installed"
        }

        $lockfile = $null
        if ($null -ne $lockLine) {
          $lockSha = Join-Path $work "lock.sha256"
          [System.IO.File]::WriteAllText($lockSha, "$lockLine`n", $utf8NoBom)
          Fetch-ReleaseFile "tavi-lock.json" (Join-Path $work "tavi-lock.json")
          if (-not (Verify-Checksums $lockSha)) {
            Fail "the release's tavi-lock.json does not match SHA256SUMS; nothing was installed"
          }
          $lockfile = Join-Path $work "tavi-lock.json"
        }

        foreach ($line in $pkgLines) {
          $parts = $line.Trim() -split "\s+"
          $digest = $parts[0]
          $tarName = $parts[1]
          $tmp = Join-Path $cacheDir "$digest.tgz.tmp"
          $dest = Join-Path $cacheDir "$digest.tgz"
          Copy-Item -LiteralPath (Join-Path $work $tarName) -Destination $tmp -Force
          Move-Item -LiteralPath $tmp -Destination $dest -Force
        }
        # An archive's Node.js stays; its packages make room for the packs chosen.
        foreach ($name in @("node_modules", "package.json", "package-lock.json")) {
          $there = Join-Path $appNew $name
          if (Test-Path -LiteralPath $there) { Remove-Item -LiteralPath $there -Recurse -Force }
        }
        Say "installing (npm install; this takes a minute or two)"
        if ($null -ne $lockfile) {
          $depsJson = Get-Content -LiteralPath (Join-Path $work "dependencies.json") -Raw
          $pkgJson = "{`"name`":`"tavi-app`",`"private`":true,`"version`":`"0.0.0`",`"dependencies`":$depsJson}"
          [System.IO.File]::WriteAllText((Join-Path $appNew "package.json"), $pkgJson, $utf8NoBom)
          Copy-Item -LiteralPath $lockfile -Destination (Join-Path $appNew "package-lock.json") -Force
          if ((Invoke-NpmInstall @()) -ne 0) {
            Remove-Item -LiteralPath $appNew -Recurse -Force -ErrorAction SilentlyContinue
            Fail "npm install failed; the Tavi installed before, if any, is unchanged"
          }
        } else {
          [System.IO.File]::WriteAllText((Join-Path $appNew "package.json"), "{ `"name`": `"tavi-app`", `"private`": true, `"version`": `"0.0.0`" }`n", $utf8NoBom)
          $specs = New-Object System.Collections.Generic.List[string]
          foreach ($line in $pkgLines) {
            $digest = ($line.Trim() -split "\s+")[0]
            $specs.Add((Join-Path $cacheDir "$digest.tgz"))
          }
          $extLines = @(Get-Content -LiteralPath (Join-Path $work "external.txt") -ErrorAction SilentlyContinue | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
          foreach ($ext in $extLines) { $specs.Add($ext.Trim()) }
          if ((Invoke-NpmInstall $specs.ToArray()) -ne 0) {
            Remove-Item -LiteralPath $appNew -Recurse -Force -ErrorAction SilentlyContinue
            Fail "npm install failed; the Tavi installed before, if any, is unchanged"
          }
        }
      }

      $stagingExe = Join-Path $appNew "node_modules\@tavi\cli\dist\executable.mjs"
      if (-not (Test-Path -LiteralPath $stagingExe)) {
        Remove-Item -LiteralPath $appNew -Recurse -Force -ErrorAction SilentlyContinue
        Fail "the installed packages have no tavi executable; the Tavi installed before, if any, is unchanged"
      }

      # Browser tools (Playwright + Chromium): never fatal
      $packIds = @(Get-Content -LiteralPath (Join-Path $work "packs.txt"))
      if ($packIds -contains "browser") {
        $rawPw = Get-Content -LiteralPath (Join-Path $work "playwright.txt") -Raw
        $wantedPw = if ($null -ne $rawPw) { $rawPw.Trim() } else { "" }
        $pwSpec = if ([string]::IsNullOrWhiteSpace($wantedPw)) { "playwright" } else { "playwright@$wantedPw" }
        $havePw = Test-Path -LiteralPath (Join-Path $appNew "node_modules\playwright")
        # An archive has its Playwright already, and its Node.js is on no PATH.
        if ($null -ne $archive -and $havePw) {
          $chromiumLater = "& `"$nodeDir\node.exe`" `"$appDir\node_modules\playwright\cli.js`" install chromium"
          $browserLater = $chromiumLater
        } else {
          $first = if ($null -ne $archive) { "`$env:PATH = `"$nodeDir;`$env:PATH`"; " } else { "" }
          $chromiumLater = "${first}cd `"$appDir`"; npx playwright install chromium"
          $browserLater = "${first}cd `"$appDir`"; npm install --ignore-scripts $pwSpec; npx playwright install chromium"
        }
        $skipChromium = if ($null -ne $env:TAVI_SKIP_CHROMIUM) { $env:TAVI_SKIP_CHROMIUM.Trim() } else { "" }
        if ($skipChromium -eq "" -or $skipChromium -eq "0" -or $skipChromium -eq "false") {
          # Downloaded with the install where TAVI_PACKS asks for it, or an install before this one has one, whose newer
          # Playwright wants a newer. Any other install leaves it to the first chat that opens a page.
          $browsers = if ($env:PLAYWRIGHT_BROWSERS_PATH) { $env:PLAYWRIGHT_BROWSERS_PATH } else { Join-Path $env:LOCALAPPDATA "ms-playwright" }
          $askedBrowser = ("$env:TAVI_PACKS" -split "," | ForEach-Object { $_.Trim() }) -contains "browser"
          $hadBrowser = (Test-Path -LiteralPath $appDir) -and (Test-Path -Path (Join-Path $browsers "chromium-*") -ErrorAction SilentlyContinue)
          $pwReady = $havePw -or (-not [string]::IsNullOrWhiteSpace($wantedPw) -and (Invoke-NpmInstall @($pwSpec)) -eq 0)
          if ($pwReady -and -not ($askedBrowser -or $hadBrowser)) {
            Say "the browser (about 300 MB) is downloaded when a chat first opens a page"
          } elseif ($pwReady) {
            Say "downloading Chromium for the browser tools"
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = "Continue"
            try {
              $pwOutput = @(& node (Join-Path $appNew "node_modules\playwright\cli.js") install chromium 2>&1 | ForEach-Object { "$_" })
              $pwExit = $LASTEXITCODE
            } finally {
              $ErrorActionPreference = $prevEap
            }
            if ($pwExit -ne 0) {
              # Its last line says why, such as a PLAYWRIGHT_BROWSERS_PATH on a drive this session does not have.
              $pwReason = @($pwOutput | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and $_ -notmatch "^\s*at " } | Select-Object -Last 1)
              $pwWhy = if ($pwReason.Count -gt 0) { " ($($pwReason[0].Trim()))" } else { "" }
              Say "Chromium could not be downloaded now$pwWhy; the first chat that opens a page tries again, or: $chromiumLater"
            }
          } else {
            Say "Playwright could not be installed now; the browser tools stay off until: $browserLater"
          }
        } else {
          if ($havePw) {
            Say "Chromium is not downloaded now (TAVI_SKIP_CHROMIUM); the first chat that opens a page does, unless TAVI_BROWSER_DOWNLOAD=0 is set for tavi serve; by hand: $chromiumLater"
          } else {
            Say "browser tools skipped (TAVI_SKIP_CHROMIUM); later: $browserLater"
          }
        }
      }

      # Binaries for another operating system go: npm installs every platform's. node-pty keeps only Windows' prebuilt
      # addons; only its own prebuilds folder is touched.
      $nodeModules = Join-Path $appNew "node_modules"
      foreach ($where in @("node-pty", "*\node_modules\node-pty", "@*\*\node_modules\node-pty")) {
        Get-Item -Path (Join-Path $nodeModules "$where\prebuilds\*") -ErrorAction SilentlyContinue |
          Where-Object { $_.PSIsContainer -and -not $_.Name.StartsWith("win32-") } |
          ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
      }

      # Write marker last (atomic rename)
      $markerTmp = Join-Path $appNew "$marker.tmp"
      $markerDest = Join-Path $appNew $marker
      Copy-Item -LiteralPath (Join-Path $work "marker.json") -Destination $markerTmp -Force
      Move-Item -LiteralPath $markerTmp -Destination $markerDest -Force

      # Swap node -> node.old, app.new\node -> node, then app -> app.old, app.new -> app. Node.js first: an app runs on
      # a newer one, and a run stopped here leaves both in place.
      $newNode = Join-Path $appNew "node"
      $moved = (Test-Path -LiteralPath $nodeDir) -and -not (Test-Path -LiteralPath $newNode)
      if (Test-Path -LiteralPath $newNode) {
        if (Test-Path -LiteralPath $nodeOld) { Remove-Item -LiteralPath $nodeOld -Recurse -Force }
        if (Test-Path -LiteralPath $nodeDir) { Move-Folder $nodeDir $nodeOld }
        Move-Folder $newNode $nodeDir
      }
      if (Test-Path -LiteralPath $appOld) { Remove-Item -LiteralPath $appOld -Recurse -Force }
      $hadBefore = Test-Path -LiteralPath $appDir
      if ($hadBefore) { Move-Folder $appDir $appOld }
      try {
        Move-Folder $appNew $appDir
      } catch {
        if ($hadBefore) { Move-Folder $appOld $appDir }
        Remove-Item -LiteralPath (Join-Path $appNew $marker) -Force -ErrorAction SilentlyContinue
        Fail "the new install could not be moved to $appDir ($($_.Exception.Message)); the Tavi installed before, if any, is unchanged"
      }
      foreach ($gone in @($nodeOld) + @(if ($moved) { $nodeDir })) {
        if (Test-Path -LiteralPath $gone) { Remove-Item -LiteralPath $gone -Recurse -Force -ErrorAction SilentlyContinue }
      }
      if ($moved) {
        Say "Tavi's own Node.js is gone: if Tavi runs as a service, make its task again (tavi service unit), which names it"
      }

      # Prune cached tarballs referenced by neither app nor app.old
      $keptText = ""
      foreach ($pkgFile in @((Join-Path $appDir "package.json"), (Join-Path $appOld "package.json"))) {
        if (Test-Path -LiteralPath $pkgFile) { $keptText += (Get-Content -LiteralPath $pkgFile -Raw) }
      }
      Get-ChildItem -LiteralPath $cacheDir -Filter "*.tgz" -File -ErrorAction SilentlyContinue | ForEach-Object {
        $digest = [System.IO.Path]::GetFileNameWithoutExtension($_.Name)
        if (-not $keptText.Contains($digest)) { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
      }

      $shim = Write-TaviShim $taviBin $taviHome
      Add-UserPath $taviBin

      $verOut = Read-Program $shim @("--version")
      if ($verOut -eq "") { $verOut = "tavi" }
      Say "installed $verOut in $appDir"
      # A first install ends with Tavi running and its page open, where somebody is there to see it and the page came with it.
      $next = if ($packIds -contains "web-ui") { "tavi start" } else { "tavi setup" }
      $here = (Is-Interactive) -and -not [Console]::IsOutputRedirected
      $noStart = if ($null -ne $env:TAVI_NO_START) { $env:TAVI_NO_START.Trim() } else { "" }
      if ($next -ne "tavi start" -or $hadBefore -or -not $here -or $noStart -notin @("", "0", "false")) {
        Say "next: $next"
      } else {
        $startShim = $shim
      }
    } finally {
      # What a stopped run leaves goes: app.new unless it is complete (its marker written, which the next run's
      # recovery then finishes), the download folder and the lock.
      if ((Test-Path -LiteralPath $appNew) -and -not (Test-Path -LiteralPath (Join-Path $appNew $marker))) {
        Remove-Item -LiteralPath $appNew -Recurse -Force -ErrorAction SilentlyContinue
      }
      # `irm | iex` runs in the person's own session, whose PATH this one's Node.js is not to stay on.
      if ($env:PATH.StartsWith($ownPath)) { $env:PATH = $env:PATH.Substring($ownPath.Length) } else { $env:PATH = $env:PATH.Replace(";$ownPath", ";") }
      if (Test-Path -LiteralPath $lockDir) { Remove-Item -LiteralPath $lockDir -Recurse -Force -ErrorAction SilentlyContinue }
      if ($null -ne $work -and (Test-Path -LiteralPath $work)) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    }
    # The install is done and its lock is gone.
    if ($null -ne $startShim) {
      & $startShim start
      if ($LASTEXITCODE -ne 0) { Say "to start it: tavi start" }
      $global:LASTEXITCODE = 0
    }
  }
} catch {
  # The message alone, as install.sh says it: not PowerShell's error record with its script position.
  [Console]::Error.WriteLine($_.Exception.Message)
  $exitCode = 1
}

if ($exitCode -ne 0 -and -not [string]::IsNullOrEmpty($scriptFile)) {
  exit $exitCode
}
