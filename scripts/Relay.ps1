param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('setup','start','stop','restart','status','dev','test','build','frontend','backend','simulator','ingestion','benchmark')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
$Runtime = Join-Path $Root '.relay/runtime'
$Logs = Join-Path $Root '.relay/logs'
$StatePath = Join-Path $Runtime 'process-state.json'
$Frontend = Join-Path $Root 'frontend'
$ConfigPath = Join-Path $Root 'relay.local.json'
New-Item -ItemType Directory -Force -Path $Runtime,$Logs | Out-Null

function Invoke-Checked {
    param([string]$Command, [string[]]$Arguments)
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed (exit $LASTEXITCODE)." }
}

function Get-Tool {
    param([string]$Name, [string]$ConfiguredPath = '', [string[]]$Candidates = @())
    if ($ConfiguredPath) {
        if (Test-Path -LiteralPath $ConfiguredPath -PathType Leaf) { return $ConfiguredPath }
        throw "Configured $Name executable not found: $ConfiguredPath"
    }
    $command = Get-Command $Name -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    foreach ($candidate in $Candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    throw "$Name was not found. Install the prerequisite or configure its executable path (see README.md)."
}

function Read-Config {
    if (!(Test-Path -LiteralPath $ConfigPath)) { throw 'Run setup.bat to create relay.local.json, then edit its database settings.' }
    $script:Config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
    if ($Config.Database.Name -cnotmatch '^[a-z_][a-z0-9_]*$') { throw 'Database.Name must be a lowercase PostgreSQL identifier.' }
    foreach ($port in @($Config.Database.Port,$Config.Mqtt.Port,$Config.ApiPort,$Config.FrontendPort)) {
        if ($port -lt 1 -or $port -gt 65535) { throw 'Configured ports must be between 1 and 65535.' }
    }
    if ($Config.ApiPort -eq $Config.FrontendPort) { throw 'API and frontend ports must differ.' }
    if ($Config.Simulator.Devices -lt 1 -or $Config.Simulator.RatePerDevice -le 0 -or
        $Config.Ingestion.WriterCount -lt 1 -or $Config.Ingestion.QueueCapacity -lt 1 -or
        $Config.Ingestion.MaxBatchSize -lt 1 -or $Config.Ingestion.MaxBatchDelayMs -lt 1) { throw 'Simulator and ingestion settings must be positive.' }
    $script:ApiUrl = "http://127.0.0.1:$($Config.ApiPort)"
    $script:FrontendUrl = "http://127.0.0.1:$($Config.FrontendPort)"
    $db = $Config.Database
    $builder = New-Object System.Data.Common.DbConnectionStringBuilder
    $builder['Host'] = $db.Host
    $builder['Port'] = $db.Port
    $builder['Database'] = $db.Name
    $builder['Username'] = $db.Username
    $builder['Password'] = $db.Password
    $env:ConnectionStrings__Timescale = $builder.ConnectionString
    $env:Mqtt__Host = $Config.Mqtt.Host
    $env:Mqtt__Port = $Config.Mqtt.Port
    $env:Simulator__Devices = $Config.Simulator.Devices
    $env:Simulator__RatePerDevice = ([double]$Config.Simulator.RatePerDevice).ToString([Globalization.CultureInfo]::InvariantCulture)
    foreach ($key in @('QueueCapacity','WriterCount','MaxBatchSize','MaxBatchDelayMs')) {
        [Environment]::SetEnvironmentVariable("Ingestion__$key", [string]$Config.Ingestion.$key, 'Process')
    }
    $env:ASPNETCORE_URLS = $ApiUrl
    $env:RELAY_API_TARGET = $ApiUrl
    $env:RELAY_FRONTEND_PORT = $Config.FrontendPort
}

function Check-Dotnet {
    $script:Dotnet = Get-Tool 'dotnet.exe' '' @("$env:ProgramFiles/dotnet/dotnet.exe",(Join-Path $Root '.relay/sdk/dotnet.exe'))
    if ($Dotnet.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase)) {
        $env:DOTNET_CLI_HOME = Join-Path $Root '.relay/dotnet-home'
        $env:NUGET_PACKAGES = Join-Path $Root '.relay/nuget'
        $env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
    }
    $sdks = & $Dotnet --list-sdks
    if ($LASTEXITCODE -ne 0 -or !($sdks -match '^8\.')) { throw 'Install the .NET 8 SDK: https://dotnet.microsoft.com/download/dotnet/8.0' }
}

function Check-Node {
    $script:Node = Get-Tool 'node.exe'
    $script:Npm = Get-Tool 'npm.cmd'
    $version = & $Node --version
    if ([int]($version -replace '^v(\d+).*','$1') -lt 22) { throw 'Install Node.js 22 or newer: https://nodejs.org/' }
    Invoke-Checked $Npm @('--version')
}

function Get-Psql {
    $candidates = @(Get-ChildItem "$env:ProgramFiles/PostgreSQL/*/bin/psql.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | ForEach-Object FullName)
    Get-Tool 'psql.exe' $Config.Database.PsqlPath $candidates
}

function Invoke-Db {
    param([string]$Database, [string[]]$Arguments)
    $psql = Get-Psql
    $previousPassword = $env:PGPASSWORD
    $previousTimeout = $env:PGCONNECT_TIMEOUT
    try {
        $env:PGPASSWORD = $Config.Database.Password
        $env:PGCONNECT_TIMEOUT = '5'
        & $psql -X -w -h $Config.Database.Host -p $Config.Database.Port -U $Config.Database.Username -d $Database -v ON_ERROR_STOP=1 @Arguments
        if ($LASTEXITCODE -ne 0) { throw "PostgreSQL command failed for database '$Database'. Check server, credentials and TimescaleDB installation." }
    } finally {
        $env:PGPASSWORD = $previousPassword
        $env:PGCONNECT_TIMEOUT = $previousTimeout
    }
}

function Test-Db {
    param([switch]$Initialize,[switch]$Preflight)
    $maintenance = $Config.Database.MaintenanceDatabase
    $null = Invoke-Db $maintenance @('-Atc','SELECT 1')
    Write-Host 'PostgreSQL connectivity: ready'
    $available = Invoke-Db $maintenance @('-Atc',"SELECT count(*) FROM pg_available_extensions WHERE name='timescaledb'")
    if ($available -ne '1') { throw 'TimescaleDB extension unavailable. Install a compatible native PostgreSQL/TimescaleDB build or use WSL2. See README.md.' }
    Write-Host 'TimescaleDB extension: available'
    if ($Preflight) { return }
    $name = $Config.Database.Name
    if ($Initialize) {
        $exists = Invoke-Db $maintenance @('-Atc',"SELECT count(*) FROM pg_database WHERE datname='$name'")
        if ($exists -eq '0') { Invoke-Db $maintenance @('-c', "CREATE DATABASE $name") }
        Invoke-Db $name @('-f',(Join-Path $Root 'db/init.sql'))
    }
    $installed = Invoke-Db $name @('-Atc',"SELECT count(*) FROM pg_extension WHERE extname='timescaledb'")
    if ($installed -ne '1') { throw 'TimescaleDB is not enabled in the Relay database. Run setup.bat.' }
    $schema = Invoke-Db $name @('-Atc',"SELECT CASE WHEN EXISTS (SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_schema=current_schema() AND hypertable_name='telemetry') AND EXISTS (SELECT 1 FROM timescaledb_information.continuous_aggregates WHERE view_schema=current_schema() AND view_name='telemetry_1m') THEN 1 ELSE 0 END")
    if ($schema -ne '1') { throw 'Relay database schema is missing. Run setup.bat.' }
    Write-Host 'Relay database schema: ready'
}

function Test-Port {
    param([string]$HostName, [int]$Port)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync($HostName,$Port)
        return ($task.Wait(1000) -and $client.Connected)
    } catch { return $false } finally { $client.Dispose() }
}

function Test-Mqtt {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync([string]$Config.Mqtt.Host,[int]$Config.Mqtt.Port)
        if (!$task.Wait(1500) -or !$client.Connected) { return $false }
        $stream = $client.GetStream()
        $stream.ReadTimeout = 1500
        # MQTT 3.1.1 clean-session CONNECT with an empty client identifier.
        [byte[]]$packet = @(16,12,0,4,77,81,84,84,4,2,0,5,0,0)
        $stream.Write($packet,0,$packet.Length)
        $response = New-Object byte[] 4
        $offset = 0
        while ($offset -lt 4) {
            $n = $stream.Read($response,$offset,4-$offset)
            if ($n -eq 0) { return $false }
            $offset += $n
        }
        return ($response[0] -eq 32 -and $response[1] -eq 2 -and $response[3] -eq 0)
    } catch { return $false } finally { $client.Dispose() }
}

function Read-State {
    if (!(Test-Path -LiteralPath $StatePath)) { return }
    $parsed = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $StatePath -Raw)
    foreach ($entry in $parsed) {
        if ($entry) { $entry }
    }
}

function Save-State {
    param([object[]]$Entries)
    ConvertTo-Json -InputObject @($Entries) -Depth 5 | Set-Content -LiteralPath "$StatePath.tmp" -Encoding UTF8
    Move-Item -LiteralPath "$StatePath.tmp" -Destination $StatePath -Force
}

function Get-OwnedProcess {
    param($Entry)
    $process = Get-Process -Id $Entry.Id -ErrorAction SilentlyContinue
    if ($process) {
        try {
            if ($process.StartTime.ToUniversalTime().Ticks.ToString() -eq $Entry.StartTicks -and
                $process.Path -eq $Entry.Executable) { return $process }
        } catch { return }
    }
}

function Get-Active {
    @(Read-State | Where-Object { Get-OwnedProcess $_ })
}

function Start-Owned {
    param([string]$Name,[string]$Executable,[string[]]$Arguments,[string]$Directory,[switch]$Watch)
    $entries = @(Get-Active)
    if ($entries.Name -contains $Name) { throw "$Name is already running." }
    $stopFile = Join-Path $Runtime "$Name-$([guid]::NewGuid().ToString('N')).stop"
    $oldStop = $env:RELAY_STOP_FILE
    try {
        $env:RELAY_STOP_FILE = $stopFile
        $process = Start-Process -FilePath $Executable -ArgumentList $Arguments -WorkingDirectory $Directory -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Logs "$Name.log") -RedirectStandardError (Join-Path $Logs "$Name.error.log") -PassThru
        $entry = [pscustomobject]@{Name=$Name; Id=$process.Id; StartTicks=$process.StartTime.ToUniversalTime().Ticks.ToString(); Executable=$process.Path; StopFile=$stopFile; Watch=[bool]$Watch; Port=$Config.ApiPort}
        try { Save-State (@($entries) + $entry) }
        catch {
            if (!$process.HasExited) { $process.Kill() }
            throw
        }
        Write-Host "Started $Name (PID $($process.Id))."
        return $entry
    } finally { $env:RELAY_STOP_FILE = $oldStop }
}

function Wait-Ready {
    param([string]$Name, [scriptblock]$Probe, [int]$Timeout = 45)
    $deadline = [DateTime]::UtcNow.AddSeconds($Timeout)
    do {
        $entry = Get-Active | Where-Object Name -eq $Name
        if (!$entry) { throw "$Name exited before readiness. See .relay/logs/$Name.log and $Name.error.log." }
        if (& $Probe) { Write-Host "$Name ready."; return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "$Name readiness timed out. See .relay/logs/$Name.log and $Name.error.log."
}

function Test-Http {
    param([string]$Url,[int]$Timeout = 3)
    try { return ((Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $Timeout).StatusCode -eq 200) }
    catch { return $false }
}

function Test-Log {
    param([string]$Name,[string]$Pattern)
    $log = Join-Path $Logs "$Name.log"
    if (Test-Path -LiteralPath $log) { return [bool](Select-String -LiteralPath $log -Pattern $Pattern -Quiet) }
    return $false
}

function Stop-Owned {
    param([string[]]$Names = @('simulator','benchmark-client','frontend','api','ingestion','mqtt'))
    $entries = @(Read-State)
    $stopFailed = $false
    foreach ($name in $Names) {
        $entry = $entries | Where-Object Name -eq $name | Select-Object -First 1
        if (!$entry) { continue }
        try {
            $process = Get-OwnedProcess $entry
            $safeStopFile = [IO.Path]::GetFullPath($entry.StopFile).StartsWith(
                ([IO.Path]::GetFullPath($Runtime) + [IO.Path]::DirectorySeparatorChar),
                [StringComparison]::OrdinalIgnoreCase)
            if (!$safeStopFile) { throw "Invalid stop marker in process state for $name." }
            if ($process) {
                if ($entry.Watch) {
                    New-Item -ItemType File -Path $entry.StopFile -Force | Out-Null
                    $deadline = [DateTime]::UtcNow.AddSeconds(15)
                    while ((Get-OwnedProcess $entry) -and (Test-Port '127.0.0.1' $entry.Port) -and [DateTime]::UtcNow -lt $deadline) {
                        Start-Sleep -Milliseconds 250
                    }
                    if (Get-OwnedProcess $entry) {
                        # dotnet watch remains alive awaiting source edits after its child exits.
                        & taskkill.exe /PID $entry.Id /T /F | Out-Null
                        if ($LASTEXITCODE -ne 0 -and (Get-OwnedProcess $entry)) { throw "Unable to stop watched API process $($entry.Id)." }
                    }
                } elseif ($name -in @('simulator','api','ingestion')) {
                    New-Item -ItemType File -Path $entry.StopFile -Force | Out-Null
                    if (!$process.WaitForExit(40000)) {
                        Write-Warning "$name did not shut down within 40s; forcing exit. In-flight data may be lost."
                        if (Get-OwnedProcess $entry) { Stop-Process -Id $entry.Id -Force }
                    }
                } else {
                    Stop-Process -Id $entry.Id
                }
                if (!$process.WaitForExit(5000) -and (Get-OwnedProcess $entry)) { throw "$name is still running." }
                Write-Host "Stopped $name (PID $($entry.Id))."
            } else {
                Write-Host "Discarded stale $name process identity."
            }
            if (Test-Path -LiteralPath $entry.StopFile) { Remove-Item -LiteralPath $entry.StopFile -Force }
            $entries = @($entries | Where-Object Name -ne $name)
            Save-State $entries
        } catch {
            $stopFailed = $true
            Write-Warning "Unable to stop $name : $_"
        }
    }
    if ($stopFailed) { throw 'One or more tracked processes could not be stopped; inspect status and logs.' }
}

function Ensure-Mqtt {
    if (Test-Mqtt) { Write-Host 'MQTT broker: ready (reusing existing broker)'; return }
    if (!$Config.Mqtt.StartLocalBroker) { throw 'MQTT broker not reachable. Start Eclipse Mosquitto or enable Mqtt.StartLocalBroker in relay.local.json.' }
    if ($Config.Mqtt.Host -notin @('127.0.0.1','localhost')) { throw 'Project-owned MQTT broker must use a loopback host.' }
    if (Test-Port $Config.Mqtt.Host $Config.Mqtt.Port) { throw 'MQTT port occupied by a non-responsive or incompatible broker.' }
    $mosquitto = Get-Tool 'mosquitto.exe' $Config.Mqtt.ExecutablePath @("$env:ProgramFiles/mosquitto/mosquitto.exe", "${env:ProgramFiles(x86)}/mosquitto/mosquitto.exe")
    $brokerConfig = Join-Path $Runtime 'mosquitto.conf'
    @("listener $($Config.Mqtt.Port) 127.0.0.1",'allow_anonymous true','persistence false','log_dest stdout','log_type warning','log_type error') | Set-Content -LiteralPath $brokerConfig -Encoding ASCII
    $null = Start-Owned 'mqtt' $mosquitto @('-c',"`"$brokerConfig`"") $Root
    Wait-Ready 'mqtt' { Test-Mqtt }
}

function Check-MqttPrerequisite {
    if (Test-Mqtt) { Write-Host 'MQTT broker: ready'; return }
    if (!$Config.Mqtt.StartLocalBroker) { throw 'MQTT broker not reachable. Install/start Mosquitto or enable Mqtt.StartLocalBroker in relay.local.json.' }
    if ($Config.Mqtt.Host -notin @('127.0.0.1','localhost')) { throw 'Project-owned MQTT must use loopback.' }
    if (Test-Port $Config.Mqtt.Host $Config.Mqtt.Port) { throw 'MQTT port occupied by an incompatible or unavailable broker.' }
    $null = Get-Tool 'mosquitto.exe' $Config.Mqtt.ExecutablePath @("$env:ProgramFiles/mosquitto/mosquitto.exe", "${env:ProgramFiles(x86)}/mosquitto/mosquitto.exe")
    Write-Host 'MQTT executable: found (will start temporarily to verify connection)'
}

function Use-Frontend {
    param([scriptblock]$Work)
    Push-Location -LiteralPath $Frontend
    try { & $Work } finally { Pop-Location }
}

function Install-Frontend {
    if (!(Test-Path -LiteralPath (Join-Path $Frontend 'package-lock.json'))) { throw 'Frontend lockfile missing. Restore package-lock.json before running setup.' }
    Use-Frontend { Invoke-Checked $Npm @('ci','--no-audit','--no-fund') }
}

function Build-Frontend {
    Use-Frontend { Invoke-Checked $Npm @('run','build') }
    $wwwroot = Join-Path $Root 'src/Telemetry.Api/wwwroot'
    New-Item -ItemType Directory -Path $wwwroot -Force | Out-Null
    Copy-Item -Path (Join-Path $Frontend 'dist/*') -Destination $wwwroot -Recurse -Force
}

function Build-Backend {
    param([string]$Configuration = 'Release')
    Invoke-Checked $Dotnet @('build','IotTelemetry.sln','-c',$Configuration)
}

function Get-Dll {
    param([string]$Project,[string]$Configuration)
    Join-Path $Root "src/$Project/bin/$Configuration/net8.0/$Project.dll"
}

function Test-FrontendAssets {
    $webroot = Join-Path $Root 'src/Telemetry.Api/wwwroot'
    $index = Join-Path $webroot 'index.html'
    if (!(Test-Path -LiteralPath $index -PathType Leaf)) { return $false }
    $html = Get-Content -LiteralPath $index -Raw
    $assets = [regex]::Matches($html, '(?:src|href)="/(assets/[^"]+)"')
    if ($assets.Count -eq 0) { return $false }
    foreach ($asset in $assets) {
        if (!(Test-Path -LiteralPath (Join-Path $webroot $asset.Groups[1].Value) -PathType Leaf)) { return $false }
    }
    return (Test-Path -LiteralPath (Join-Path $webroot 'relay.svg') -PathType Leaf)
}

function Check-Artifacts {
    param([string]$Configuration = 'Release',[switch]$NoFrontend)
    $missing = @('Telemetry.Api','Telemetry.Ingestion','Telemetry.Simulator') | Where-Object {
        $dll = Get-Dll $_ $Configuration
        $sources = @(Get-ChildItem (Join-Path $Root "src/$_"),(Join-Path $Root 'src/Telemetry.Core') -Recurse -File | Where-Object { $_.Extension -in @('.cs','.csproj') -and $_.FullName -notmatch '[\\/](bin|obj)[\\/]' })
        $latestSource = ($sources | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
        !(Test-Path -LiteralPath $dll) -or (Get-Item -LiteralPath $dll).LastWriteTimeUtc -lt $latestSource
    }
    if (!$NoFrontend) {
        $index = Join-Path $Root 'src/Telemetry.Api/wwwroot/index.html'
        $frontendInputs = @(Get-ChildItem (Join-Path $Frontend 'src'),(Join-Path $Frontend 'public') -Recurse -File) + @(Get-ChildItem $Frontend -File -Force)
        $inputTime = ($frontendInputs | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
        if (!(Test-FrontendAssets) -or (Get-Item -LiteralPath $index).LastWriteTimeUtc -lt $inputTime) {
            Check-Node
            Build-Frontend
        }
    }
    if ($missing) { Build-Backend $Configuration }
}

function Start-ServiceProcess {
    param([string]$Name, [string]$Configuration = 'Release')
    if ($Name -eq 'frontend') {
        Check-Node
        if (Test-Port '127.0.0.1' $Config.FrontendPort) { throw "Frontend port $($Config.FrontendPort) is occupied." }
        $vite = Join-Path $Frontend 'node_modules/vite/bin/vite.js'
        if (!(Test-Path -LiteralPath $vite)) { throw 'Frontend dependencies missing. Run setup.bat.' }
        # Vite normally treats closure of its parent stdin as shutdown.
        # A managed background server must survive the transient batch console.
        $previousCi = $env:CI
        try {
            $env:CI = 'true'
            $null = Start-Owned 'frontend' $Node @("`"$vite`"") $Frontend
        } finally {
            $env:CI = $previousCi
        }
        Wait-Ready 'frontend' { (Test-Http $FrontendUrl 5) -and (Test-Http "$FrontendUrl/src/main.tsx" 15) } 60
        return
    }
    $projects = @{ api='Telemetry.Api'; simulator='Telemetry.Simulator'; ingestion='Telemetry.Ingestion' }
    $project = $projects[$Name]
    if ($Name -eq 'api' -and (Test-Port '127.0.0.1' $Config.ApiPort)) { throw "API port $($Config.ApiPort) is occupied." }
    $dll = Get-Dll $project $Configuration
    if ($Name -eq 'api' -and $Configuration -eq 'Debug') {
        $env:DOTNET_WATCH_SUPPRESS_LAUNCH_BROWSER = '1'
        $projectFile = Join-Path $Root "src/$project/$project.csproj"
        $null = Start-Owned $Name $Dotnet @('watch','--non-interactive','--project',"`"$projectFile`"",'run','--no-launch-profile','--no-restore') (Join-Path $Root "src/$project") -Watch
    } else {
        $null = Start-Owned $Name $Dotnet @("`"$dll`"") (Join-Path $Root "src/$project")
    }
    switch ($Name) {
        'api' { Wait-Ready 'api' { (Test-Http "$ApiUrl/health") -and (Test-Log 'api' 'Live feed connected to MQTT') } 90 }
        'ingestion' { Wait-Ready 'ingestion' { Test-Log 'ingestion' 'subscribed to' } }
        'simulator' { Wait-Ready 'simulator' { Test-Log 'simulator' 'Connected to MQTT broker' } }
    }
}

function Show-Status {
    Write-Host "Relay | Real-Time IoT Telemetry & Monitoring Platform"
    try { Test-Db } catch { Write-Warning $_.Exception.Message }
    Write-Host "MQTT connected: $(Test-Mqtt)"
    Write-Host "API health: $(Test-Http "$ApiUrl/health")"
    Write-Host "Integrated frontend: $(Test-Http $ApiUrl)"
    Write-Host "Development frontend: $(Test-Http $FrontendUrl)"
    foreach ($name in @('ingestion','simulator','api','frontend','mqtt')) {
        $entry = Get-Active | Where-Object Name -eq $name
        if ($entry) { Write-Host "$name : running (PID $($entry.Id))" } else { Write-Host "$name : not owned/running" }
    }
    Write-Host "API/dashboard: $ApiUrl | Vite: $FrontendUrl"
    Write-Host "Logs: $Logs"
}

function Start-Relay {
    param([switch]$Development,[switch]$NoBrowser)
    $active = @(Get-Active)
    if ($active.Count) {
        Show-Status
        if ($active.Name -contains 'api' -and $active.Name -contains 'ingestion' -and $active.Name -contains 'simulator') {
            Write-Host 'Relay is already running. Use restart.bat to change mode.'
            return
        }
        throw 'Relay has individual services running. Use stop.bat before starting a full instance.'
    }
    Check-Dotnet
    Test-Db
    $configuration = if ($Development) { 'Debug' } else { 'Release' }
    if ($Development) { Check-Node }
    Check-Artifacts $configuration -NoFrontend:$Development
    if ((Test-Port '127.0.0.1' $Config.ApiPort) -or ($Development -and (Test-Port '127.0.0.1' $Config.FrontendPort))) { throw 'A required application port is already occupied.' }
    $env:DOTNET_ENVIRONMENT = $env:ASPNETCORE_ENVIRONMENT = if ($Development) { 'Development' } else { 'Production' }
    try {
        Ensure-Mqtt
        Start-ServiceProcess 'ingestion' $configuration
        Start-ServiceProcess 'api' $configuration
        Start-ServiceProcess 'simulator' $configuration
        if (($Config.Simulator.Devices * $Config.Simulator.RatePerDevice) -ge 1) {
            Wait-Ready 'ingestion' { Test-Log 'ingestion' 'total_written=[1-9][0-9]*' } 45
        }
        $url = $ApiUrl
        if ($Development) { Start-ServiceProcess 'frontend'; $url = $FrontendUrl }
        elseif (!(Test-Http $url)) { throw 'Built dashboard is unavailable.' }
        Write-Host "Relay is ready: $url"
        Write-Host "Logs: $Logs"
        if (!$NoBrowser) { Start-Process $url }
    } catch {
        Stop-Owned
        throw
    }
}

function Invoke-Integration {
    if (!(Test-Http "$ApiUrl/health") -or !(Test-Mqtt)) {
        Write-Host 'SKIP integration: start Relay with PostgreSQL/TimescaleDB and MQTT available.'
        return
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $devices = Invoke-RestMethod "$ApiUrl/api/devices" -TimeoutSec 10
        if (@($devices).Count -gt 0) { break }
        Start-Sleep -Seconds 1
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!@($devices).Count) { throw 'No stored devices returned by API.' }
    $id = [uri]::EscapeDataString(@($devices)[0].deviceId)
    $stats = Invoke-RestMethod "$ApiUrl/api/stats" -TimeoutSec 10
    $raw = Invoke-RestMethod "$ApiUrl/api/devices/$id/readings?minutes=15" -TimeoutSec 10
    $rollups = Invoke-RestMethod "$ApiUrl/api/devices/$id/aggregates?hours=1" -TimeoutSec 10
    $hub = Invoke-RestMethod "$ApiUrl/hubs/telemetry/negotiate?negotiateVersion=1" -Method Post -TimeoutSec 10
    if (!@($raw).Count -or !@($rollups).Count -or !$hub.connectionToken -or $stats.readingsLastMinute -le 0) { throw 'Integration responses did not contain telemetry or SignalR negotiation data.' }
    Check-Node
    Use-Frontend { Invoke-Checked $Node @('scripts/live-check.mjs',$ApiUrl) }
    Write-Host "PASS integration: $($devices.Count) devices, $($raw.Count) raw readings, $($rollups.Count) aggregates, SignalR negotiation and live snapshot."
}

function Invoke-Tests {
    $failed = $false
    $dotnetReady = $false
    try { Check-Dotnet; $dotnetReady = $true }
    catch { Write-Warning "BLOCKED .NET tests: $_"; $failed = $true }
    if ($dotnetReady) {
        try { Invoke-Checked $Dotnet @('test','IotTelemetry.sln','-c','Release'); Write-Host 'PASS .NET tests' }
        catch { Write-Warning "FAIL .NET tests: $_"; $failed = $true }
    }
    try {
        Check-Node
        foreach ($task in @('test','typecheck','lint')) {
            try { Use-Frontend { Invoke-Checked $Npm @('run',$task) }; Write-Host "PASS frontend $task" }
            catch { Write-Warning "FAIL frontend $task : $_"; $failed = $true }
        }
    } catch { Write-Warning "Frontend tests blocked: $_"; $failed = $true }
    try { Read-Config; Test-Db }
    catch { Write-Warning "SKIP integration: $_"; if ($failed) { throw 'One or more required checks failed or were blocked.' }; return }
    try {
        if ((Test-Http "$ApiUrl/health") -and (Test-Mqtt)) {
            Invoke-Integration
        } elseif (@(Get-Active).Count -eq 0) {
            try { Check-MqttPrerequisite }
            catch { Write-Warning "SKIP integration: $_"; if ($failed) { throw 'One or more required checks failed or were blocked.' }; return }
            try {
                Start-Relay -NoBrowser
                Invoke-Integration
            } finally {
                Stop-Owned
            }
        } else {
            Write-Warning 'SKIP integration: individual Relay services are running but the full pipeline is unavailable.'
        }
    } catch {
        Write-Warning "FAIL integration: $_"
        $failed = $true
    }
    if ($failed) { throw 'One or more required checks failed or were blocked.' }
}

# Serialize launch/stop/state mutations within this repository.
$lockPath = Join-Path $Runtime 'launcher.lock'
$lock = $null
$exitCode = 0
try {
    $lock = [IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    switch ($Action) {
        'setup' {
            if (!(Test-Path -LiteralPath $ConfigPath)) {
                Copy-Item -LiteralPath (Join-Path $Root 'relay.config.example.json') -Destination $ConfigPath
                Write-Host 'Created relay.local.json. Edit database credentials if required.'
            }
            if (!(Test-Path -LiteralPath (Join-Path $Frontend '.env.local'))) {
                Copy-Item -LiteralPath (Join-Path $Frontend '.env.example') -Destination (Join-Path $Frontend '.env.local')
            }
            Read-Config
            $blocked = $false
            foreach ($check in @({ Check-Dotnet },{ Check-Node },{ Test-Db -Preflight },{ Check-MqttPrerequisite })) {
                try { & $check } catch { Write-Warning $_.Exception.Message; $blocked = $true }
            }
            if ($blocked) { throw 'Setup prerequisites are incomplete. Correct the issues above and rerun setup.bat.' }
            Test-Db -Initialize
            $oldEntries = @(Get-Active)
            try { Ensure-Mqtt } finally { if ($oldEntries.Name -notcontains 'mqtt') { Stop-Owned @('mqtt') } }
            Invoke-Checked $Dotnet @('restore','IotTelemetry.sln')
            Install-Frontend
            Build-Frontend; Build-Backend
            Use-Frontend { Invoke-Checked $Npm @('run','lint'); Invoke-Checked $Npm @('run','test') }
            Write-Host 'Setup complete. Run start.bat to launch Relay.'
        }
        'build' {
            Check-Dotnet; Check-Node
            if (!(Test-Path -LiteralPath (Join-Path $Frontend 'node_modules'))) { Install-Frontend }
            Build-Frontend; Build-Backend
            Write-Host 'Relay build complete.'
        }
        'test' { Invoke-Tests }
        'stop' {
            Stop-Owned
            Write-Host 'Shared PostgreSQL and MQTT instances were not stopped.'
            if (Test-Path -LiteralPath $ConfigPath) {
                try {
                    Read-Config
                    Write-Host "Configured PostgreSQL port reachable: $(Test-Port $Config.Database.Host $Config.Database.Port)"
                    Write-Host "Configured MQTT broker connected: $(Test-Mqtt)"
                } catch { Write-Warning "Infrastructure status unavailable: $_" }
            }
        }
        'restart' { Read-Config; Stop-Owned; Start-Relay }
        'start' { Read-Config; Start-Relay }
        'dev' { Read-Config; Start-Relay -Development }
        'status' { Read-Config; Show-Status }
        'benchmark' { Read-Config; . (Join-Path $PSScriptRoot 'Benchmark.ps1'); Invoke-Benchmark }
        default {
            Read-Config
            $name = if ($Action -eq 'backend') { 'api' } else { $Action }
            if ((Get-Active).Name -contains $name) { Show-Status; break }
            $previous = @(Get-Active)
            try {
                if ($name -ne 'frontend') {
                    Check-Dotnet
                    if ($name -ne 'simulator') { Test-Db }
                    Check-Artifacts -NoFrontend:($name -ne 'api')
                    Ensure-Mqtt
                }
                Start-ServiceProcess $name
                if ($name -eq 'frontend') { Write-Host "Frontend: $FrontendUrl" }
                if ($name -eq 'api') { Write-Host "API/dashboard: $ApiUrl" }
                Write-Host "Logs: $Logs"
            } catch {
                $new = @(Read-State | Where-Object { $previous.Name -notcontains $_.Name })
                if ($new.Count) { Stop-Owned @($new.Name) }
                throw
            }
        }
    }
} catch {
    Write-Host "Relay: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Review README.md and logs at $Logs."
    $exitCode = 1
} finally {
    if ($lock) { $lock.Dispose() }
}

# Explorer opens a transient console for a double-clicked batch file. Keep it
# open for troubleshooting/status without delaying calls from existing shells.
if ($exitCode -ne 0 -or $Action -notin @('start','restart','dev')) {
    try {
        $current = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($current.ParentProcessId)"
        $grandparent = Get-CimInstance Win32_Process -Filter "ProcessId=$($parent.ParentProcessId)"
        if ($parent.Name -eq 'cmd.exe' -and $grandparent.Name -eq 'explorer.exe') {
            Read-Host 'Press Enter to close' | Out-Null
        }
    } catch {
        # Parent-process metadata is optional; preserve the launcher's exit code.
    }
}
exit $exitCode
