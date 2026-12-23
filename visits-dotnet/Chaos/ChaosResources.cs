using System.Runtime;

namespace VisitsService.Chaos;

/// <summary>CPU spike (busy threads) and memory leak (allocations kept alive, hard capped), driven by the flags. Checked every second.</summary>
public sealed class ChaosResources(ChaosFlags flags, ChaosEffects effects, ILogger<ChaosResources> logger) : BackgroundService
{
    private const int LeakTickSeconds = 5;
    private const int LeakCapMb = 300;

    private sealed class Burner : IDisposable
    {
        private readonly CancellationTokenSource _cts = new();
        public Burner()
        {
            var token = _cts.Token;
            new Thread(() => { while (!token.IsCancellationRequested) Thread.SpinWait(10_000); })
            { IsBackground = true, Name = "chaos-cpu" }.Start();
        }
        public void Dispose() => _cts.Cancel();
    }

    // Only touched by ExecuteAsync (one thread): no locking
    private readonly List<Burner> _burners = [];
    private readonly List<byte[]> _leak = [];
    private int _leakedMb;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (flags.Url is null) return;

        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        var tick = 0;
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    ApplyCpu();
                    if (++tick % LeakTickSeconds == 0) ApplyMemory();
                    else if (!flags.IsOn(ChaosFlags.MemoryLeak)) ReleaseMemory();
                }
                catch (Exception e) { logger.LogError(e, "CHAOS resource flag failed"); }
            }
        }
        catch (OperationCanceledException) { }
        finally
        {
            SetBurners(0);
            _leak.Clear();
        }
    }

    private void ApplyCpu()
    {
        var wanted = flags.IsOn(ChaosFlags.CpuSpike)
            ? Math.Clamp(flags.Param(ChaosFlags.CpuSpike, 2), 0, Environment.ProcessorCount)
            : 0;
        if (wanted > 0)
            effects.Warn(ChaosFlags.CpuSpike, "CHAOS {Flag} active: burning CPU on {Threads} thread(s)", ChaosFlags.CpuSpike, wanted);
        if (wanted != _burners.Count) SetBurners(wanted);
    }

    private void SetBurners(int wanted)
    {
        var before = _burners.Count;
        while (_burners.Count < wanted) _burners.Add(new Burner());
        while (_burners.Count > wanted)
        {
            _burners[^1].Dispose();
            _burners.RemoveAt(_burners.Count - 1);
        }
        if (before != wanted) logger.LogInformation("CHAOS {Flag}: {Threads} busy thread(s) running", ChaosFlags.CpuSpike, wanted);
    }

    private void ApplyMemory()
    {
        if (!flags.IsOn(ChaosFlags.MemoryLeak)) { ReleaseMemory(); return; }

        var mb = Math.Max(0, flags.Param(ChaosFlags.MemoryLeak, 5));
        if (_leakedMb + mb > LeakCapMb) mb = LeakCapMb - _leakedMb;
        if (mb <= 0)
        {
            effects.Warn(ChaosFlags.MemoryLeak, "CHAOS {Flag} active: cap reached, {Leaked} MB kept alive", ChaosFlags.MemoryLeak, _leakedMb);
            return;
        }

        var chunk = new byte[mb * 1024 * 1024];
        Array.Fill(chunk, (byte)1);   // touch the pages: untouched zeroed memory is not really committed
        _leak.Add(chunk);
        _leakedMb += mb;
        effects.Warn(ChaosFlags.MemoryLeak, "CHAOS {Flag} active: {Leaked} MB kept alive (+{Mb} MB, cap {Cap} MB)", ChaosFlags.MemoryLeak, _leakedMb, mb, LeakCapMb);
    }

    private void ReleaseMemory()
    {
        if (_leak.Count == 0) return;
        var released = _leakedMb;
        _leak.Clear();
        _leakedMb = 0;
        GCSettings.LargeObjectHeapCompactionMode = GCLargeObjectHeapCompactionMode.CompactOnce;
        GC.Collect(2, GCCollectionMode.Forced, blocking: true, compacting: true);
        logger.LogInformation("CHAOS {Flag}: released {Mb} MB", ChaosFlags.MemoryLeak, released);
    }
}
