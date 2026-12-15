Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
strDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = strDir
WshShell.Environment("PROCESS").Remove("ELECTRON_RUN_AS_NODE")
WshShell.Run """" & strDir & "\node_modules\electron\dist\electron.exe"" .", 0, False
