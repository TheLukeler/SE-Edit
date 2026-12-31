param([Parameter(Mandatory = $true)][string]$Setup)
# CI (Windows): installs the build, runs its self-test, then updates over the running app exactly as the app does.
$ErrorActionPreference = 'Stop'; $env:SE_NO_UPDATE = '1'
$setup = (Resolve-Path $Setup).Path; $name = 'SE EDIT'
$p = Start-Process $setup -ArgumentList '/S' -PassThru; if (-not $p.WaitForExit(300000)) { throw 'The silent install didn''t finish.' }
$exe = Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter "$name.exe" | Select-Object -First 1; if (-not $exe) { throw 'Nothing was installed.' }
"exe=$($exe.FullName)" | Out-File -Append -Encoding utf8 $env:GITHUB_ENV
$probe = Join-Path (Split-Path $exe.FullName) 'LICENSES.chromium.html'; Remove-Item $probe
Start-Process $exe.FullName; Start-Sleep 12; if (-not (Get-Process $name -ErrorAction SilentlyContinue)) { throw 'The installed app didn''t start.' }
$panel = "$env:APPDATA\Adobe\CEP\extensions\com.stephensentertainment.seedit\META-INF\signatures.xml"; if (-not (Test-Path $panel)) { throw 'The Premiere panel wasn''t installed.' }
$inst = Start-Process $setup -ArgumentList '--updated','/S','--force-run' -PassThru; $null = $inst.Handle; Start-Sleep -Milliseconds 300
Get-Process $name -ErrorAction SilentlyContinue | Stop-Process -Force; if (-not $inst.WaitForExit(300000)) { throw 'The update didn''t finish.' }
$again = $null; for ($i = 0; $i -lt 40 -and -not $again; $i++) { Start-Sleep 1; $again = Get-Process $name -ErrorAction SilentlyContinue }
if ($inst.ExitCode -ne 0) { throw "The update failed ($($inst.ExitCode))." }; if (-not $again) { throw 'The app wasn''t reopened.' }; if (-not (Test-Path $probe)) { throw 'The files weren''t replaced.' }
Start-Sleep 5; Get-Process $name -ErrorAction SilentlyContinue | Stop-Process -Force; Write-Host 'Windows: installed, updated in place, reopened, panel installed.'
