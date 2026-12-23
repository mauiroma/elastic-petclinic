namespace VisitsService.Chaos;

/// <summary>Polls the chaos service every 3 s (2 s timeout). On any error the last known state is kept. Never throws.</summary>
public sealed class ChaosPoller(ChaosFlags flags, ChaosLogLevel logLevel, ILogger<ChaosPoller> logger) : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(3);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (flags.Url is null)
        {
            logger.LogInformation("CHAOS disabled: CHAOS_URL not set");
            return;
        }

        logger.LogInformation("CHAOS polling {Url} every {Seconds} s", flags.Url, Interval.TotalSeconds);
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
        var failing = false;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                flags.Update(await http.GetStringAsync(flags.Url, stoppingToken));
                logLevel.Apply(flags.LogLevelOverride);
                if (failing) { logger.LogInformation("CHAOS flags reachable again"); failing = false; }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception e)
            {
                // Logged once per outage, not every 3 s
                if (!failing) logger.LogWarning("CHAOS flags not available ({Reason}): keeping the last known state", e.Message);
                failing = true;
            }

            try { await Task.Delay(Interval, stoppingToken); }
            catch (OperationCanceledException) { break; }
        }
    }
}
