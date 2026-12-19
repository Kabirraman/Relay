function Get-Percentile {
    param([double[]]$Values,[double]$Percentile)
    if (!$Values.Count) { return 'unavailable' }
    $ordered = @($Values | Sort-Object)
    $ordered[[Math]::Max(0,[Math]::Ceiling($ordered.Count * $Percentile) - 1)].ToString('F2')
}

function Invoke-Benchmark {
    $duration = 90
    $warmup = 30
    $report = Join-Path $Root 'docs/BENCHMARKS.md'
    $runDirectory = Join-Path $Root ".relay/benchmarks/$([DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))"
    New-Item -ItemType Directory -Path $runDirectory -Force | Out-Null
    if (@(Get-Active).Count) { throw 'Stop the running Relay instance before benchmarking.' }
    try {
        Check-Dotnet
        Check-Node
        Test-Db
        Check-MqttPrerequisite
        Check-Artifacts
    } catch {
        Add-Content -LiteralPath $report -Encoding UTF8 -Value @(
            '',"### Benchmark attempt $([DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm:ss')) UTC",
            'Prerequisite checks blocked execution. No workload measurements were collected.'
        )
        throw
    }
    $database = Invoke-Db $Config.Database.Name @('-Atc',"SELECT version(); SELECT extversion FROM pg_extension WHERE extname='timescaledb'; SHOW shared_buffers; SHOW max_connections; SHOW work_mem; SHOW max_worker_processes; SHOW max_wal_size;")
    $hardware = "$env:PROCESSOR_IDENTIFIER; $env:NUMBER_OF_PROCESSORS logical CPUs; $([Environment]::OSVersion.VersionString)"
    try {
        $machine = Get-CimInstance Win32_ComputerSystem
        $hardware += "; $([Math]::Round($machine.TotalPhysicalMemory / 1GB,2)) GiB RAM"
    } catch { $hardware += '; physical RAM unavailable' }
    @(
        '',"## Local run $([DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm:ss')) UTC",'',
        "- Hardware: $hardware",
        "- Database: $($database -join '; ')",
        "- Workers: $($Config.Ingestion.WriterCount); queue: $($Config.Ingestion.QueueCapacity); batch: $($Config.Ingestion.MaxBatchSize) rows / $($Config.Ingestion.MaxBatchDelayMs) ms",
        "- Warm-up: $warmup seconds; measurement: $duration seconds per load. Simulator target: 5 messages/device/sec.",
        "- Raw samples and logs: $runDirectory",
        '- CPU and memory cover only Relay-owned services; shared infrastructure and the benchmark SignalR client are excluded. Rate and queue metrics use 10-second ingestion log samples. API latency samples /api/stats, /api/devices, /api/devices/sensor-0001/aggregates?hours=1. SignalR snapshot cadence measures client delivery; UI rendering responsiveness requires manual browser observation.',
        '',
        '| Devices | Target msg/s | Published msg/s | Received msg/s | Written msg/s | Rejected / dropped / failed rows | Peak queue (%) | API p50 / p95 ms | Peak Relay CPU (%) / RAM (MiB) | SignalR snapshots / gap p95 ms |',
        '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|'
    ) | Add-Content -LiteralPath $report -Encoding UTF8

    $originalDevices = $Config.Simulator.Devices
    $originalRate = $Config.Simulator.RatePerDevice
    try {
        foreach ($count in @(100,200,500,1000)) {
            $Config.Simulator.Devices = $count
            $Config.Simulator.RatePerDevice = 5
            $env:Simulator__Devices = [string]$count
            $env:Simulator__RatePerDevice = '5'
            $caseDirectory = Join-Path $runDirectory "$count"
            New-Item -ItemType Directory -Path $caseDirectory -Force | Out-Null
            Write-Host "Benchmark: $count devices, target $($count * 5) msg/s. Warming up for $warmup s."
            try {
                Start-Relay -NoBrowser
                Start-Sleep -Seconds $warmup
                $ingestionLog = Join-Path $Logs 'ingestion.log'
                $simulatorLog = Join-Path $Logs 'simulator.log'
                $beforeIngestion = @(Get-Content -LiteralPath $ingestionLog | Where-Object { $_ -match 'received=\d+/s written=' })
                $beforeSimulator = @(Get-Content -LiteralPath $simulatorLog | Where-Object { $_ -match 'sent=\d+ rate=' })
                $snapshotPath = Join-Path $caseDirectory 'snapshots.json'
                $null = Start-Owned 'benchmark-client' $Node @('scripts/snapshot-benchmark.mjs',$ApiUrl,[string]$duration,"`"$snapshotPath`"") $Frontend
                $samples = @()
                $cpuSamples = @()
                $memorySamples = @()
                $previousCpu = $null
                $previousTime = [DateTime]::UtcNow
                $end = $previousTime.AddSeconds($duration)
                do {
                    foreach ($path in @('/api/stats','/api/devices','/api/devices/sensor-0001/aggregates?hours=1')) {
                        $clock = [Diagnostics.Stopwatch]::StartNew()
                        try {
                            $null = Invoke-RestMethod "$ApiUrl$path" -TimeoutSec 10
                            $samples += [pscustomobject]@{Utc=[DateTime]::UtcNow.ToString('o'); Path=$path; Milliseconds=$clock.Elapsed.TotalMilliseconds; Success=$true}
                        } catch {
                            $samples += [pscustomobject]@{Utc=[DateTime]::UtcNow.ToString('o'); Path=$path; Milliseconds=$clock.Elapsed.TotalMilliseconds; Success=$false}
                        }
                    }
                    $processes = @(Get-Active | Where-Object Name -ne 'benchmark-client' | ForEach-Object { Get-OwnedProcess $_ })
                    if (($processes | Measure-Object).Count -lt 3) { throw 'A required Relay process exited during benchmarking.' }
                    $cpu = ($processes | Measure-Object CPU -Sum).Sum
                    $memory = ($processes | Measure-Object WorkingSet64 -Sum).Sum / 1MB
                    $now = [DateTime]::UtcNow
                    if ($null -ne $previousCpu) {
                        $cpuSamples += ($cpu - $previousCpu) / ($now - $previousTime).TotalSeconds / [Environment]::ProcessorCount * 100
                    }
                    $memorySamples += $memory
                    $previousCpu = $cpu
                    $previousTime = $now
                    Start-Sleep -Seconds 5
                } while ([DateTime]::UtcNow -lt $end)
                $samples | Export-Csv -NoTypeInformation (Join-Path $caseDirectory 'api.csv')
                $cpuSamples | Set-Content -LiteralPath (Join-Path $caseDirectory 'cpu-percent.txt')
                $memorySamples | Set-Content -LiteralPath (Join-Path $caseDirectory 'memory-mib.txt')
                $ingestion = @(Get-Content -LiteralPath $ingestionLog | Where-Object { $_ -match 'received=\d+/s written=' } | Select-Object -Skip $beforeIngestion.Count)
                $simulator = @(Get-Content -LiteralPath $simulatorLog | Where-Object { $_ -match 'sent=\d+ rate=' } | Select-Object -Skip $beforeSimulator.Count)
                $ingestion | Set-Content -LiteralPath (Join-Path $caseDirectory 'ingestion-samples.txt')
                $simulator | Set-Content -LiteralPath (Join-Path $caseDirectory 'simulator-samples.txt')
                $metrics = @($ingestion | ForEach-Object {
                    if ($_ -match 'received=(\d+)/s written=(\d+)/s queue=(\d+) total_written=(\d+) rejected=(\d+) dropped=(\d+) failed=(\d+)') {
                        [pscustomobject]@{Received=[double]$Matches[1]; Written=[double]$Matches[2]; Queue=[double]$Matches[3]; Rejected=[long]$Matches[5]; Dropped=[long]$Matches[6]; Failed=[long]$Matches[7]}
                    }
                })
                $published = @($simulator | ForEach-Object { if ($_ -match 'rate=(\d+)/s') { [double]$Matches[1] } })
                if ($metrics.Count -lt 2 -or !$published.Count) { throw 'Insufficient operational metrics for this workload.' }
                $receivedAverage = ($metrics | Measure-Object Received -Average).Average
                $writtenAverage = ($metrics | Measure-Object Written -Average).Average
                $publishedAverage = ($published | Measure-Object -Average).Average
                $queuePeak = 100 * ($metrics | Measure-Object Queue -Maximum).Maximum / $Config.Ingestion.QueueCapacity
                # Cumulative counters exclude the pre-measurement baseline; first/last rate samples can overlap phase boundaries.
                $baseline = @{Rejected=0;Dropped=0;Failed=0}
                if ($beforeIngestion.Count -and $beforeIngestion[-1] -match 'rejected=(\d+) dropped=(\d+) failed=(\d+)') {
                    $baseline = @{Rejected=[long]$Matches[1];Dropped=[long]$Matches[2];Failed=[long]$Matches[3]}
                }
                $final = $metrics[-1]
                $latencies = @($samples | Where-Object Success | ForEach-Object Milliseconds)
                $apiErrors = @($samples | Where-Object { !$_.Success }).Count
                $p50 = Get-Percentile $latencies .5
                $p95 = Get-Percentile $latencies .95
                $cpuPeak = ($cpuSamples | Measure-Object -Maximum).Maximum
                $memoryPeak = ($memorySamples | Measure-Object -Maximum).Maximum
                $probe = Get-Active | Where-Object Name -eq 'benchmark-client'
                if ($probe) {
                    $probeProcess = Get-OwnedProcess $probe
                    if ($probeProcess) { $probeProcess.WaitForExit(12000) | Out-Null }
                }
                $snapshotSummary = 'unavailable'
                if (Test-Path -LiteralPath $snapshotPath) {
                    $snapshots = ConvertFrom-Json -InputObject (Get-Content -LiteralPath $snapshotPath -Raw)
                    if (@($snapshots).Count -gt 1) {
                        $gaps = @($snapshots | Where-Object { $null -ne $_.intervalMs } | ForEach-Object intervalMs)
                        $snapshotSummary = "$(@($snapshots).Count) / $(Get-Percentile $gaps .95)"
                    }
                }
                $loss = "$($final.Rejected-$baseline.Rejected) / $($final.Dropped-$baseline.Dropped) / $($final.Failed-$baseline.Failed)"
                $line = '| {0} | {1} | {2:F1} | {3:F1} | {4:F1} | {5} | {6:F2} | {7} / {8} ({9} errors) | {10:F2} / {11:F1} | {12} |' -f $count,($count*5),$publishedAverage,$receivedAverage,$writtenAverage,$loss,$queuePeak,$p50,$p95,$apiErrors,$cpuPeak,$memoryPeak,$snapshotSummary
                Add-Content -LiteralPath $report -Value $line -Encoding UTF8
                Write-Host $line
            } catch {
                Add-Content -LiteralPath $report -Value "| $count | $($count*5) | Failed: see logs | N/A | N/A | N/A | N/A | N/A | N/A | N/A |" -Encoding UTF8
                Write-Warning "Workload $count failed: $_"
                $benchmarkFailed = $true
            } finally {
                Stop-Owned
                Get-ChildItem -LiteralPath $Logs -File | Copy-Item -Destination $caseDirectory -Force
            }
        }
    } finally {
        $Config.Simulator.Devices = $originalDevices
        $Config.Simulator.RatePerDevice = $originalRate
        $env:Simulator__Devices = [string]$originalDevices
        $env:Simulator__RatePerDevice = [string]$originalRate
    }
    Add-Content -LiteralPath $report -Value "`nDatabase COPY latency is not exposed by existing metrics; failed rows count final failures after retries. Benchmark adds normal telemetry rows and leaves existing data and retention policies intact." -Encoding UTF8
    if ($benchmarkFailed) { throw 'One or more benchmark workloads failed. See BENCHMARKS.md and raw logs.' }
    Write-Host "Benchmark report: $report"
}
