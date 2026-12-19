namespace Telemetry.Core;

/// <summary>
/// Optional cooperative shutdown for the Windows launcher, where a hidden process
/// has no interactive console to receive Ctrl+C.
/// </summary>
public static class LocalShutdown
{
    public static async Task WatchAsync(Action stop, CancellationToken cancellationToken)
    {
        var path = Environment.GetEnvironmentVariable("RELAY_STOP_FILE");
        if (string.IsNullOrWhiteSpace(path))
            return;

        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(250));
        try
        {
            while (await timer.WaitForNextTickAsync(cancellationToken))
            {
                if (File.Exists(path))
                {
                    stop();
                    return;
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
    }
}
