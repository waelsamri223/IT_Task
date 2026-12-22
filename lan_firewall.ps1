# Opens TCP port 8000 in Windows Firewall so teammates on the network can
# reach the IT Team Dashboard. Re-run any time; it replaces the existing rule.
# Requires (and will ask for) administrator privileges.

$port = 8000
if ($env:IT_PORT) { $port = $env:IT_PORT }
$name = "IT Team Dashboard (TCP $port)"

# Self-elevate when the script was not started as administrator.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "Requesting administrator privileges..."
    $relaunch = "-NoProfile -ExecutionPolicy Bypass -File " + '"' + $PSCommandPath + '"'
    Start-Process powershell -Verb RunAs -Wait -ArgumentList $relaunch
    exit
}

# Drop a previous rule with the same name, then add a clean one.
netsh advfirewall firewall delete rule name="$name" | Out-Null
netsh advfirewall firewall add rule name="$name" dir=in action=allow protocol=TCP localport=$port profile=any

Write-Host ""
Write-Host "Firewall rule added: $name"
Get-NetFirewallRule -DisplayName $name |
    Select-Object DisplayName, Enabled, Direction, Action, Profile |
    Format-List
