# Adds an Askesis shortcut to your Startup folder so it starts when you sign in to Windows.
# Run it again any time; it replaces the old shortcut. Delete the shortcut to undo.
$root = $PSScriptRoot
$pythonw = Join-Path $root ".venv\Scripts\pythonw.exe"
if (-not (Test-Path $pythonw)) {
    Write-Error "Set up the Python environment first (see README.md)."
    exit 1
}

$startup = [Environment]::GetFolderPath("Startup")
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $startup "Askesis.lnk"))
$shortcut.TargetPath = $pythonw
$shortcut.Arguments = "`"$(Join-Path $root 'askesis.pyw')`""
$shortcut.WorkingDirectory = $root
$shortcut.Description = "Askesis habit nudges"
$shortcut.Save()
Write-Output "Askesis will start when you sign in. Shortcut: $(Join-Path $startup 'Askesis.lnk')"
