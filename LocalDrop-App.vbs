Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
launcherPath = fso.BuildPath(scriptDir, "desktop-launcher.js")
shell.CurrentDirectory = scriptDir
shell.Run "node """ & launcherPath & """", 0, False
