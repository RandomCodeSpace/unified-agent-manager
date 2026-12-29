# UAM on your computer: runs the PowerShell commands that UAM sends, as you,
# while this window is open. Close the window, or press Ctrl+C, to end the access.
#
# It listens on localhost only. In your tunnel, forward the port to the server:
#   ssh -R 9223:localhost:9223 you@server
# It needs no administrator, changes no setting of Windows and starts only when
# you start it. Each command shows here and in %LOCALAPPDATA%\UAM\commands.log
# before it runs.
param([int]$Port = 9223, [int]$MaxSeconds = 600)

$ErrorActionPreference = 'Stop'
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    throw 'PowerShell is restricted on this computer (LanguageMode). This script cannot run here.'
}
$folder = Join-Path $env:LOCALAPPDATA 'UAM'
$null = New-Item -ItemType Directory -Force $folder
$keyFile = Join-Path $folder 'key.txt'
$logFile = Join-Path $folder 'commands.log'
# So that the output of programs keeps its characters. For this window only.
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

# The key: without it no other program and no web page can send a command.
if (-not (Test-Path $keyFile)) {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [IO.File]::WriteAllText($keyFile, [BitConverter]::ToString($bytes).Replace('-', '').ToLower())
    Write-Host 'New key. Paste it in UAM: Settings, My computer.'
    Write-Host ([IO.File]::ReadAllText($keyFile)) -ForegroundColor Cyan
}
$key = [IO.File]::ReadAllText($keyFile).Trim()
if ($key -notmatch '^[0-9a-f]{64}$') { throw "The key in $keyFile is damaged. Delete the file and start this script again." }

function Send-Answer($context, [int]$status, $answer) {
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $answer -Compress))
        $context.Response.StatusCode = $status
        $context.Response.ContentType = 'application/json; charset=utf-8'
        $context.Response.Close($bytes, $false)
    } catch { Write-Host 'UAM did not wait for the answer.' -ForegroundColor Yellow }
}

# Shows a text here and adds it to the log. A character that could hide a part of
# the text shows as its number, and each line after the first is moved in.
function Write-Line($text, $color) {
    $text = [regex]::Replace($text.Replace("`r`n", "`n"), '[\p{Cc}\p{Cf}\u2028\u2029-[\n\t]]', { param($found) '\u{0:x4}' -f [int]$found.Value[0] })
    $text = $text.TrimEnd().Replace("`n", "`n    ")
    Add-Content -LiteralPath $logFile -Value ('{0:yyyy-MM-dd HH:mm:ss}  {1}' -f (Get-Date), $text) -Encoding UTF8
    Write-Host $text -ForegroundColor $color
}

# At most 200 KB of a text: its start and its end.
function Limit-Text([string]$text) {
    if ($text.Length -le 200KB) { return $text }
    $text.Substring(0, 100KB) + "`n... cut ...`n" + $text.Substring($text.Length - 100KB)
}

function Send-End($job, $ended, [int]$exit, $failure, $errors) {
    # A command that does not stop can still write.
    [Threading.Monitor]::Enter($job.text)
    try { $text = $job.text.ToString() } finally { [Threading.Monitor]::Exit($job.text) }
    Send-Answer $job.context 200 @{ output = (Limit-Text $text).TrimEnd(); exit = $exit; error = (Limit-Text $failure); errors = $errors; ended = $ended }
    $job.context = $null
}

# What runs around each command: it starts in your home folder, and all that the
# command says becomes text, errors and warnings too. The command's own
# PowerShell keeps that text, so nothing piles up in memory when a command
# writes fast. Of a long one only the start and the end stay: one character more
# than Limit-Text gives, so that the cut shows.
$around = 'param($command, $UamText)
    Set-Location -LiteralPath $HOME
    try { $command = [ScriptBlock]::Create($command) } catch { throw $_.Exception.InnerException.Message }
    & $command *>&1 | ForEach-Object {
        if ($_ -isnot [Management.Automation.ErrorRecord]) { $_ }
        elseif ($_.FullyQualifiedErrorId -like "NativeCommandError*") { "$_" }
        else { $global:UamErrors = $true; $_ }
    } | Out-String -Stream -Width 250 | ForEach-Object {
        $held = $false
        try {
            [Threading.Monitor]::Enter($UamText, [ref]$held)
            $null = $UamText.Append($_).Append("`n")
            if ($UamText.Length -gt 400KB) { $null = $UamText.Remove(100KB, $UamText.Length - 200KB - 1) }
        } finally { if ($held) { [Threading.Monitor]::Exit($UamText) } }
    }
    $global:UamEnd = $true'

$running = @{}
$listener = New-Object Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "UAM can run commands on this computer as $([Environment]::UserName). Close this window to end the access." -ForegroundColor Green
Write-Host "Each command shows here and in $logFile"
try {
    $next = $listener.GetContextAsync()
    while ($true) {
        foreach ($id in @($running.Keys)) {
            $job = $running[$id]
            $over = $job.task.IsCompleted
            # Nothing that a command leaves behind can end this script.
            try {
                if (-not $over) {
                    if (-not $job.why -and (Get-Date) -gt $job.end) { $job.why = 'timeout' }
                    if ($job.why -and -not $job.stopping) {
                        $job.stopping = $true
                        $job.end = (Get-Date).AddSeconds(5)
                        $null = $job.shell.BeginStop($null, $null)
                    }
                    # One that does not stop stays here until it ends.
                    if ($job.stopping -and $job.context -and (Get-Date) -gt $job.end) {
                        Send-End $job 'running' 0 '' $false
                        Write-Line '  does not stop. It can still run.' 'Yellow'
                    }
                    continue
                }
                $failure = ''
                try { $null = $job.shell.EndInvoke($job.task) } catch {
                    $failure = $_.Exception.Message
                    if ($_.Exception.InnerException) { $failure = $_.Exception.InnerException.Message }
                }
                $values = $job.shell.Runspace.SessionStateProxy
                $exit = $values.GetVariable('LASTEXITCODE')
                if ($null -eq $exit) { $exit = 0 } elseif ($exit -isnot [int]) { $exit = 1 }
                $errors = [bool]$values.GetVariable('UamErrors')
                if ($job.why) { $failure = '' }
                elseif (-not $failure -and -not $values.GetVariable('UamEnd')) { $failure = 'The command ended itself with exit. Its exit code is not known.' }
                if ($job.context) { Send-End $job $job.why $exit $failure $errors }
                if ($job.why) { Write-Line "  $($job.why)" 'Yellow' }
                elseif ($failure) { Write-Line "  failed: $($failure.Substring(0, [Math]::Min($failure.Length, 1000)))" 'Yellow' }
                elseif ($errors) { Write-Line "  finished with errors, exit $exit" 'Yellow' }
                elseif ($exit) { Write-Line "  exit $exit" 'Yellow' }
            } catch {
                Write-Host "The end of a command: $($_.Exception.Message)" -ForegroundColor Yellow
                if ($over -and $job.context) { Send-End $job $job.why 1 'The end of the command cannot be read.' $true }
            } finally {
                if ($over) {
                    $running.Remove($id)
                    try { $job.shell.Dispose() } catch { }
                }
            }
        }
        if ($running.Count) { $wait = 40 } else { $wait = 500 }
        if ($next.AsyncWaitHandle.WaitOne($wait)) {
            $context = $next.Result
            $next = $listener.GetContextAsync()
            $request = $context.Request
            # A web page always says its origin. UAM does not.
            if (-not $request.IsLocal -or $request.Headers['Origin'] -or $request.Headers['Authorization'] -cne "Bearer $key") {
                Send-Answer $context 401 @{ error = 'wrong key' }
                continue
            }
            if ($request.HttpMethod -eq 'GET') {
                Send-Answer $context 200 @{ computer = [Environment]::MachineName; user = [Environment]::UserName; powershell = $PSVersionTable.PSVersion.ToString() }
                continue
            }
            try {
                if ($request.ContentLength64 -lt 1 -or $request.ContentLength64 -gt 256KB) { throw 'send at most 256 KB' }
                $reader = New-Object IO.StreamReader($request.InputStream, [Text.Encoding]::UTF8)
                $body = $reader.ReadToEndAsync()
                if (-not $body.Wait(2000)) { throw 'the command did not arrive within 2 seconds' }
                $order = $body.Result | ConvertFrom-Json
                $id = [string]$order.id
                if ($order.stop) {
                    $known = $running.ContainsKey($id)
                    if ($known -and -not $running[$id].why) { $running[$id].why = 'stopped' }
                    Send-Answer $context 200 @{ known = $known }
                    continue
                }
                if ($order.command -isnot [string] -or -not $order.command.Trim() -or -not $id -or $running.ContainsKey($id)) { throw 'send a command and a new id' }
                $seconds = [Math]::Min([Math]::Max([int]$order.seconds, 1), $MaxSeconds)
                Write-Line "> $($order.command)" 'White' # without the log, no command runs
            } catch {
                Send-Answer $context 400 @{ error = $_.Exception.Message }
                continue
            }
            # Each command has a PowerShell of its own.
            $shell = [PowerShell]::Create()
            $text = New-Object Text.StringBuilder
            $null = $shell.AddScript($around).AddArgument($order.command).AddArgument($text)
            $none = New-Object 'Management.Automation.PSDataCollection[PSObject]'
            $none.Complete()
            $job = @{ shell = $shell; context = $context; end = (Get-Date).AddSeconds($seconds); why = ''; stopping = $false; text = $text }
            $job.task = $shell.BeginInvoke($none)
            $running[$id] = $job
        }
    }
} finally {
    foreach ($job in $running.Values) { try { $null = $job.shell.BeginStop($null, $null) } catch { } }
    $listener.Close()
}
