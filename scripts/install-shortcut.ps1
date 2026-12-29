# Install or reinstall the Team Mailbox desktop shortcut.
# The app name is built from Unicode code points so this ASCII-only .ps1 also works in Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'

$appName = [string]::Join('', @([char]0x56e2, [char]0x961f, [char]0x90ae, [char]0x7bb1, [char]0x7ba1, [char]0x5bb6))
$repoDir = Split-Path -Parent $PSScriptRoot
$pythonw = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python311\pythonw.exe'
if (-not (Test-Path $pythonw)) {
    throw "pythonw.exe not found: $pythonw"
}

$targetScript = Join-Path $repoDir 'desktop_app.py'
$iconFile = Join-Path $repoDir 'app.ico'
if (-not (Test-Path $targetScript)) {
    throw "desktop_app.py not found: $targetScript"
}
if (-not (Test-Path $iconFile)) {
    throw "app.ico not found: $iconFile"
}

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop ($appName + '.lnk')
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $pythonw
$shortcut.Arguments = '"' + $targetScript + '"'
$shortcut.WorkingDirectory = $repoDir
$shortcut.IconLocation = "$iconFile,0"
$shortcut.Description = $appName
$shortcut.Save()

Write-Output "shortcut written: $shortcutPath"
Write-Output "target: $pythonw"
Write-Output "arguments: $($shortcut.Arguments)"
Write-Output "working directory: $repoDir"
Write-Output "icon: $iconFile,0"
