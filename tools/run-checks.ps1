# tools/run-checks.ps1 -- run the check scripts (parallel by default)
# Usage (from repo root):
#   .\tools\run-checks.ps1                      # 27 automatic checks, parallel
#   .\tools\run-checks.ps1 -Serial              # one at a time
#   .\tools\run-checks.ps1 -Detail              # also print the count line of every passing check
#   .\tools\run-checks.ps1 -Only netlobby,netutil
#   .\tools\run-checks.ps1 -Human               # human-only checks (client, host-equiv, session); prints last 2 lines, no judgement
# Exit code: 0 = all OK, 1 = some NG, 2 = bad argument
# Keep this file ASCII only (Windows PowerShell 5.1 reads BOM-less files as ANSI).
param(
    [switch]$Serial,
    [switch]$Detail,
    [switch]$Human,
    [string[]]$Only
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot

$auto = @('faults','host-net','input','kick','match','netguest','netguestlobby','netjoin','netlobby','netmux','netsession','netutil','peerlink','peerlink-reconnect','peertransport','roomlink','snapshot','transport','turn-invariants','validate','client-net','roomui','ice','gas-users','api','users','usersui')
$humanOnly = @('client','host-equiv','session')

if ($Human) { $files = $humanOnly } else { $files = $auto }
if ($Only) {
    $known = $auto + $humanOnly
    foreach ($o in $Only) {
        if ($known -notcontains $o) { Write-Host ("unknown check name: " + $o); exit 2 }
    }
    $files = @($Only)
}

# the Japanese word for "violations" (2 chars), built from code points to keep this file ASCII
$viol = [string][char]0x9055 + [string][char]0x53CD
$pattern = $viol + '=0(\D|$)'

$block = {
    param($name, $dir)
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Set-Location $dir
    $o = node ("tools\check-" + $name + ".js")
    $code = $LASTEXITCODE
    [pscustomobject]@{ name = $name; code = $code; out = @($o | Select-Object -Last 2) }
}

$sw = [Diagnostics.Stopwatch]::StartNew()
if ($Serial) {
    Push-Location
    try { $res = foreach ($f in $files) { & $block $f $root } }
    finally { Pop-Location }
} else {
    $jobs = foreach ($f in $files) { Start-Job -ScriptBlock $block -ArgumentList $f, $root }
    $res = $jobs | Wait-Job | Receive-Job
    $jobs | Remove-Job
}
$res = @($res | Sort-Object { [array]::IndexOf([string[]]$files, $_.name) })

$ng = 0
foreach ($f in $files) {
    if (-not (@($res | Where-Object { $_.name -eq $f }).Count)) {
        $ng++
        Write-Host ("== NG: " + $f + " (no result; run: node tools\check-" + $f + ".js)")
    }
}
foreach ($r in $res) {
    $lines = @($r.out | ForEach-Object { [string]$_ })
    $text = $lines -join ' '
    if ($humanOnly -contains $r.name) {
        Write-Host ("[human] " + $r.name + " (exit=" + $r.code + ")")
        foreach ($l in $lines) { Write-Host ("    " + $l) }
        continue
    }
    $ok = ($r.code -eq 0) -and ($text -match $pattern)
    if (-not $ok) {
        $ng++
        Write-Host ("== NG: " + $r.name + " (exit=" + $r.code + ")")
        if ($lines.Count -eq 0) { Write-Host ("    (no output; run: node tools\check-" + $r.name + ".js)") }
        foreach ($l in $lines) { Write-Host ("    " + $l) }
    } elseif ($Detail) {
        Write-Host ("ok  " + $r.name + " : " + $lines[0])
    }
}
$sec = [int]$sw.Elapsed.TotalSeconds
Write-Host ("DONE (" + $sec + " sec)  checks=" + @($res).Count + "  NG=" + $ng)
if ($ng -gt 0) { exit 1 } else { exit 0 }
