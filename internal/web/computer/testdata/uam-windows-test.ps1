# Tests uam-windows.ps1 with the PowerShell that runs this file. The CI runs it
# with Windows PowerShell 5.1 (.github/workflows/ci.yml, job windows-script).
param([int]$Port = 19223)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
[Net.ServicePointManager]::DefaultConnectionLimit = 10
$script = Join-Path (Split-Path (Split-Path $MyInvocation.MyCommand.Path)) 'uam-windows.ps1'
$folder = Join-Path ([IO.Path]::GetTempPath()) ('uam test ' + [Guid]::NewGuid())
$null = New-Item -ItemType Directory $folder
$env:LOCALAPPDATA = $folder
$program = (Get-Process -Id $PID).Path
$keyFile = Join-Path (Join-Path $folder 'UAM') 'key.txt'
$logFile = Join-Path (Join-Path $folder 'UAM') 'commands.log'
$client = New-Object Net.Http.HttpClient
$script:failed = 0
$script:last = 0

function Send($method, $body, $headers) {
    $request = New-Object Net.Http.HttpRequestMessage((New-Object Net.Http.HttpMethod $method), "http://localhost:$Port/")
    foreach ($name in $headers.Keys) { $null = $request.Headers.TryAddWithoutValidation($name, $headers[$name]) }
    if ($body) { $request.Content = New-Object Net.Http.StringContent($body, [Text.Encoding]::UTF8, 'application/json') }
    $client.SendAsync($request)
}

# Starts a command. Its answer comes with Receive.
function Start-Order($command, [int]$seconds = 20) {
    $script:last++
    $body = @{ id = "t$script:last"; command = $command; seconds = $seconds } | ConvertTo-Json
    Send 'POST' $body @{ Authorization = "Bearer $key" }
}

function Receive($task) { $task.Result.Content.ReadAsStringAsync().Result | ConvertFrom-Json }

function Check($name, $ok, $got) {
    if ($ok) { Write-Host "ok      $name" } else { $script:failed++; Write-Host "FAILED  $name`: $($got | ConvertTo-Json -Compress)" }
}

$process = Start-Process $program -ArgumentList '-NoProfile', '-File', "`"$script`"", '-Port', $Port -PassThru
try {
    for ($i = 0; $i -lt 100 -and -not (Test-Path $keyFile); $i++) { Start-Sleep -Milliseconds 200 }
    Start-Sleep 2
    $key = [IO.File]::ReadAllText($keyFile)
    Check 'a key of 32 random bytes' ($key -cmatch '^[0-9a-f]{64}$') $key.Length

    $right = @{ Authorization = "Bearer $key" }
    foreach ($case in @(
            @('no key', @{}), @('a wrong key', @{ Authorization = 'Bearer ' + '0' * 64 }), @('an empty key', @{ Authorization = 'Bearer ' }),
            @('a web page', @{ Authorization = "Bearer $key"; Origin = 'https://example.com' }),
            @('a different host name', @{ Authorization = "Bearer $key"; Host = "example.com:$Port" }))) {
        $status = [int](Send 'GET' $null $case[1]).Result.StatusCode
        Check "refuses $($case[0])" ($status -ge 400 -and $status -lt 500) $status
    }
    $answer = Receive (Send 'GET' $null $right)
    Check 'says who it is' ($answer.computer -eq [Environment]::MachineName -and $answer.user -and $answer.powershell -eq "$($PSVersionTable.PSVersion)") $answer
    foreach ($body in 'no json', '{"id":"x"}', '{"id":"x","command":7}', '{"id":"x","command":"1","seconds":"z"}') {
        $status = [int](Send 'POST' $body $right).Result.StatusCode
        Check "refuses $body" ($status -eq 400) $status
    }

    $answer = Receive (Start-Order 'Write-Host one; "two"; Write-Warning three; Get-Item nothing-here; "four"')
    Check 'all output in its order' ($answer.output -match '(?s)^one\s+two\s+three\s.*nothing-here.*four$' -and $answer.exit -eq 0 -and -not $answer.error) $answer
    $answer = Receive (Start-Order "& '$program' -NoProfile -Command '[Console]::Error.WriteLine(5); exit 3'")
    Check 'exit code and the error text of a program' ($answer.exit -eq 3 -and $answer.output.Trim() -eq '5') $answer
    $answer = Receive (Start-Order '"a"; throw "bad luck"; "b"')
    Check 'an error that ends the command' ($answer.output -eq 'a' -and $answer.error -eq 'bad luck') $answer
    $answer = Receive (Start-Order 'if (')
    Check 'a syntax error' ($answer.error -and -not $answer.output) $answer
    $answer = Receive (Start-Order 'exit 4')
    Check 'exit is no success' ($answer.error -like '*exit*') $answer
    $answer = Receive (Start-Order '(Get-Location).Path -eq $HOME; $secret; $key')
    Check 'starts in the home folder and does not see the script' ($answer.output -eq 'True') $answer

    $word = -join [char[]](0xE9, 0x4E2D, 0x20AC)
    $answer = Receive (Start-Order "'$word'; & '$program' -NoProfile -Command '[Console]::OutputEncoding = [Text.Encoding]::UTF8; [string][char]0x4E2D'")
    Check 'Unicode' ($answer.output -match "^$word\s+$([char]0x4E2D)$") $answer

    $watch = [Diagnostics.Stopwatch]::StartNew()
    $slow = 1..4 | ForEach-Object { Start-Order "Start-Sleep 2; $_" }
    $answers = $slow | ForEach-Object { (Receive $_).output }
    Check 'several at a time' (($answers -join ',') -eq '1,2,3,4' -and $watch.Elapsed.TotalSeconds -lt 6) @($answers, $watch.Elapsed.TotalSeconds)

    $answer = Receive (Start-Order '"start"; Start-Sleep 60' 1)
    Check 'the limit, with the output until then' ($answer.ended -eq 'timeout' -and $answer.output -eq 'start') $answer
    $task = Start-Order '"start"; Start-Sleep 60' 50
    Start-Sleep 1
    $stop = Receive (Send 'POST' "{`"id`":`"t$script:last`",`"stop`":true}" $right)
    $answer = Receive $task
    Check 'stop' ($stop.known -and $answer.ended -eq 'stopped' -and $answer.output -eq 'start') $answer
    $stop = Receive (Send 'POST' '{"id":"none","stop":true}' $right)
    Check 'stop of a command that it does not know' ($stop.known -eq $false) $stop
    $answer = Receive (Start-Order '[Threading.Thread]::Sleep(9000)' 1)
    Check 'a command that does not stop' ($answer.ended -eq 'timeout' -and $answer.error -like '*still run*') $answer

    $answer = Receive (Start-Order '"first"; "x" * 900000; "last"')
    Check 'long output keeps its start and its end' ($answer.output -match '(?s)^first.*\.\.\. cut \.\.\..*last$' -and $answer.output.Length -lt 210KB) $answer.output.Length

    $null = Receive (Start-Order "'shown'`r'hidden'`n'next'")
    $log = [IO.File]::ReadAllText($logFile)
    Check 'the log shows each command and each hidden character' ($log -match "> 'shown'\\u000d'hidden'\r?\n    'next'" -and $log -match '> exit 4' -and $log -match 'failed: bad luck') $log
    Check 'the script still runs' (-not $process.HasExited) $process.ExitCode
} finally {
    if (-not $process.HasExited) { Stop-Process -Id $process.Id }
    $process.WaitForExit()
    Remove-Item -Recurse -Force $folder -ErrorAction SilentlyContinue
}
if ($script:failed) { throw "$script:failed checks failed" }
Write-Host "All checks passed with PowerShell $($PSVersionTable.PSVersion)."
