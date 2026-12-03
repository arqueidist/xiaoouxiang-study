[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$taskName = 'Mond Daily Update'
$batchFile = Join-Path $PSScriptRoot 'run_daily.bat'
if (-not (Test-Path -LiteralPath $batchFile -PathType Leaf)) {
    throw "Missing batch file: $batchFile"
}

$account = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive
$action = New-ScheduledTaskAction -Execute $env:ComSpec -Argument ('/d /s /c ""{0}""' -f $batchFile) -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At '09:00'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Output "Registered '$taskName' for 09:00 local time as $account."
