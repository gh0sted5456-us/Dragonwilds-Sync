# Exercise Tauri's generated NSIS pages against an inert payload and a private HKCU key.
# Run with PowerShell 7 after building the Windows installer.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:CARGO_TARGET_DIR 'release\nsis\x64'
$compiler = (Get-ChildItem (Join-Path $env:CARGO_TARGET_DIR '.tauri\NSIS-*\makensis.exe') | Select-Object -First 1).FullName
$source = Get-Content -LiteralPath "$dir\installer.nsi" -Raw
if ($source -notmatch '(?m)^!define VERSION "([^"]+)"') { throw 'Missing version' }
$version = $Matches[1]
if ($source -notmatch '(?m)^!define INSTALLMODE "currentUser"') { throw 'Expected current-user installer' }
$token = 'SyncSetupQA-' + [Guid]::NewGuid().ToString('N')
$tmp = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
$test = Join-Path $tmp $token
$target = Join-Path $test 'Custom location'
$reg = "HKCU:\Software\$token"
if ($tmp -notmatch '^[FD]:\\' -or (Test-Path -LiteralPath $test) -or (Test-Path -LiteralPath $reg)) { throw 'Expected a fresh F: or D: fixture' }
for ($p=$tmp; $p; $p=[IO.Path]::GetDirectoryName($p)) {
    if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) {throw 'Unexpected link'}
}
New-Item -ItemType Directory -Path $test | Out-Null
function Invoke-SyncFixture([string]$mode) {
    $params = @{FilePath="$test\test.exe";PassThru=$true;WindowStyle='Hidden';WorkingDirectory=$test}
    if ($mode) { $params.ArgumentList=$mode }
    $job = Start-Process @params
    if (!$job.WaitForExit(25000)) { $job.Kill(); throw "Setup stalled during $mode" }
    if ((Test-Path -LiteralPath "$test\cancel.test") -and $job.ExitCode -eq 1) {return}
    if ($job.ExitCode) { throw "Setup failed with $($job.ExitCode) during $mode" }
}
function Assert-SyncFixture([string]$expected) {
    $row = Get-ItemProperty -LiteralPath "$reg\Install"
    if ($row.DisplayVersion -ne $version -or $row.InstallLocation -ne ('"'+$target+'"') -or
        $row.MainBinaryName -ne 'Dragonwilds Sync.exe' -or !(Test-Path -LiteralPath "$target\uninstall.exe") -or
        [IO.File]::ReadAllText("$target\Dragonwilds Sync.exe") -ne 'fixture-new') { throw 'Wrong installation path, payload or version' }
    if ($expected) {
        if ($row.Welcome -ne $expected -or $row.Finish -ne "$expected complete") {throw "Unexpected UI $($row.Welcome) / $($row.Finish)"}
    }
    if ($row.UninstallInvoked -or $row.MaintenanceShown -or $row.InstallMode -ne '1' -or
        [IO.File]::ReadAllText("$target\settings.txt") -ne 'keep' -or
        [IO.File]::ReadAllText("$target\rsdw-enable-integration.once") -ne 'enable') {throw 'Existing installation was not preserved'}
}
try {
    Copy-Item -Path "$dir\*.nsh" -Destination $test
    New-Item -ItemType Directory "$test\pages" | Out-Null
    Copy-Item -Path "$dir\pages\*.nsh" -Destination "$test\pages"
    [IO.File]::WriteAllText("$test\Dragonwilds Sync.exe",'fixture-new')
    # Isolate system registrations, prevent shortcut creation and prohibit app launch.
    $source = $source.Replace('!define PRODUCTNAME "Dragonwilds Sync"',('!define PRODUCTNAME "'+$token+'"'))
    $source = $source -replace '(?m)^!define UNINSTKEY "[^"]+"',('!define UNINSTKEY "Software\'+$token+'\Install"')
    $source = $source -replace '(?m)^!define MANUKEY "[^"]+"',('!define MANUKEY "Software\'+$token+'"')
    $source = $source.Replace('Software\Classes\nxm', "Software\$token\Protocol")
    $source = $source.Replace('!define OUTFILE "nsis-output.exe"','!define OUTFILE "test.exe"')
    $source = $source -replace '(?m)^!define MAINBINARYSRCPATH "[^"]+"', '!define MAINBINARYSRCPATH "Dragonwilds Sync.exe"'
    $source = $source.Replace('$LOCALAPPDATA\${PRODUCTNAME}', $target)
    $source = $source.Replace('!include "webview2.nsh"', '; QA does not install prerequisites')
    $source = $source -replace '(?m)^(\s*)nsis_tauri_utils::RunAsUser .*','WriteRegStr SHCTX "${UNINSTKEY}" "RequestedRestart" "yes"'
    $source = $source.Replace('Call CreateOrUpdateStartMenuShortcut','; QA no shortcuts')
    $source = $source.Replace('!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut','!define MUI_FINISHPAGE_SHOWREADME_FUNCTION RunMainBinary')
    $source = $source.Replace('Call CreateOrUpdateDesktopShortcut','; QA no shortcuts')
    $source = $source.Replace('Section Uninstall', @'
Section Uninstall
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallInvoked" "yes"
  SetErrorLevel 41
  Quit
'@)
    $source = $source.Replace("`nSection Install", @'

Section Install
  StrCmp $INSTDIR "QA_TARGET" +3
    SetErrorLevel 42
    Quit
'@.Replace('QA_TARGET',$target))
    $source = $source.Replace('  ; Copy main executable', @'
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallMode" "$UpdateMode"
  ; Copy main executable
'@)
    if ($source.Contains('Software\Classes\nxm') -or !$source.Contains('!define UNINSTKEY "Software\'+$token+'\Install"') -or
        !$source.Contains('!define PRODUCTNAME "'+$token+'"') -or !$source.Contains('!define MANUKEY "Software\'+$token+'"') -or
        !$source.Contains('StrCmp $INSTDIR "'+$target+'" +3') -or $source.Contains('::RunAsUser')) {throw 'Unrecognized NSIS layout'}
    $page = Get-Content -LiteralPath "$test\pages\reinstall.nsh" -Raw
    $page = $page.Replace('    nsDialogs::Create 1018', @'
    WriteRegStr SHCTX "${UNINSTKEY}" "MaintenanceShown" "yes"
    SetErrorLevel 43
    Quit
    nsDialogs::Create 1018
'@)
    Set-Content -LiteralPath "$test\pages\reinstall.nsh" -Value $page -Encoding utf8BOM
    # Simulate click on the actual Next buttons after each custom page is populated.
    $hooks = Get-Content -LiteralPath "$PSScriptRoot\..\src-tauri\installer-hooks.nsh" -Raw
    # Ensure the fresh-install privacy and integration controls still exist.
    $hooks = $hooks.Replace('  SetCtlColors $SyncOpt FFE29A 101118', @'
  SetCtlColors $SyncOpt FFE29A 101118
  IsWindow $SyncOpt 0 failed
  IsWindow $SyncRegionBox 0 failed
  WriteRegStr SHCTX "Software\QA_TOKEN\Install" "Welcome" "Fresh"
  SetErrorLevel 0
  Quit
  failed:
  SetErrorLevel 44
  Quit
'@.Replace('QA_TOKEN',$token))
    $hooks = $hooks.Replace('    Call SyncUpdateWelcome', @'
    Call SyncUpdateWelcome
    GetDlgItem $0 $HWNDPARENT 1
    ${NSD_GetText} $0 $1
    WriteRegStr SHCTX "Software\QA_TOKEN\Install" "Welcome" "$1"
    IfFileExists "$EXEDIR\cancel.test" 0 proceed
    GetDlgItem $0 $HWNDPARENT 2
    proceed:
    System::Call 'user32::PostMessageW(p r0, i ${BM_CLICK}, p 0, p 0)'
'@.Replace('QA_TOKEN',$token))
    $hooks = $hooks.Replace('    ShowWindow $mui.FinishPage.ShowReadme ${SW_HIDE}', @'
    ShowWindow $mui.FinishPage.ShowReadme ${SW_HIDE}
    ${NSD_Uncheck} $mui.FinishPage.Run
    GetDlgItem $0 $HWNDPARENT 1
    System::Call 'user32::PostMessageW(p r0, i ${BM_CLICK}, p 0, p 0)'
'@)
    $hooks = $hooks.Replace("`r`n","`n").Replace('    done:'+"`n"+'  FunctionEnd'+"`n"+'!macroend', @'
    ${NSD_GetText} $mui.FinishPage.Title $1
    WriteRegStr SHCTX "${UNINSTKEY}" "Finish" "$1"
    done:
  FunctionEnd
!macroend
'@)
    Set-Content -LiteralPath "$test\hooks.nsh" -Value $hooks -Encoding utf8BOM
    $source = $source -replace '(?m)^!include "[^"]+installer-hooks.nsh"', '!include "hooks.nsh"'
    if (!$source.Contains('!include "hooks.nsh"')) { throw 'Missing hook include' }
    Set-Content -LiteralPath "$test\test.nsi" -Value $source -Encoding utf8BOM
    & $compiler /V2 "$test\test.nsi"
    if ($LASTEXITCODE) {throw 'Fixture compilation failed'}
    Invoke-SyncFixture ''
    if ((Get-ItemProperty -LiteralPath "$reg\Install").Welcome -ne 'Fresh' -or (Test-Path -LiteralPath $target)) {throw 'Incorrect fresh setup'}
    'PASS fresh welcome and integration controls'
    Invoke-SyncFixture "/S /D=$target"
    if ((Get-ItemProperty -LiteralPath "$reg\Install").InstallMode -eq '1') {throw 'Fresh installation misidentified'}
    [IO.File]::WriteAllText("$target\settings.txt",'keep')
    [IO.File]::WriteAllText("$target\rsdw-enable-integration.once",'enable')
    Set-ItemProperty -LiteralPath "$reg\Install" -Name DisplayVersion -Value '0.2.17'
    [IO.File]::WriteAllText("$target\Dragonwilds Sync.exe",'fixture-old')
    [IO.File]::WriteAllText("$test\cancel.test",'cancel')
    Invoke-SyncFixture ''
    $row = Get-ItemProperty -LiteralPath "$reg\Install"
    if ($row.Welcome -ne 'Update' -or $row.DisplayVersion -ne '0.2.17' -or
        [IO.File]::ReadAllText("$target\Dragonwilds Sync.exe") -ne 'fixture-old') {throw 'Cancel changed the installed version'}
    Remove-Item -LiteralPath "$test\cancel.test"
    'PASS cancellation left the installed version and files unchanged'
    foreach ($mode in 'Update','Repair','/P','/S','/P /UPDATE','/P /UPDATE /R') {
        $prior = if ($mode -eq 'Repair') {$version} else {'0.2.1'}
        Set-ItemProperty -LiteralPath "$reg\Install" -Name DisplayVersion -Value $prior
        [IO.File]::WriteAllText("$target\Dragonwilds Sync.exe",'fixture-old')
        if ($mode.StartsWith('/')) { Invoke-SyncFixture $mode; Assert-SyncFixture '' }
        else { Invoke-SyncFixture ''; Assert-SyncFixture $mode }
        if ($mode -eq '/P /UPDATE /R' -and (Get-ItemProperty -LiteralPath "$reg\Install").RequestedRestart -ne 'yes'){throw 'Automatic restart was not requested'}
        "PASS $mode preserved folder, settings and integration without uninstalling"
    }
} finally {
    if ($reg -ceq "HKCU:\Software\$token" -and $token -match '^SyncSetupQA-[0-9a-f]{32}$' -and (Test-Path -LiteralPath $reg)) {
        Remove-Item -LiteralPath $reg -Recurse -Force
    }
    if ((Resolve-Path -LiteralPath $test).Path -ceq "$tmp\$token" -and $token -match '^SyncSetupQA-[0-9a-f]{32}$') {
        if ((Get-Item -LiteralPath $test).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Unexpected test link'}
        if (Get-ChildItem -LiteralPath $test -Recurse -Force -Attributes ReparsePoint) {throw 'Unexpected test link'}
        Remove-Item -LiteralPath $test -Recurse -Force
    }
}
