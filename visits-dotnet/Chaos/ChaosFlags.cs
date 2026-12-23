using System.Text.Json;

namespace VisitsService.Chaos;

/// <summary>
/// Last known state of the chaos flags of this service ("visits.*"), refreshed by <see cref="ChaosPoller"/> from the
/// chaos service (CHAOS_URL). Everything is OFF until the first successful poll, and when CHAOS_URL is not set.
/// </summary>
public sealed class ChaosFlags
{
    public const string RedisLatency = "visits.redis-latency";   // param: ms (default 300)
    public const string RedisDown = "visits.redis-down";
    public const string KafkaFail = "visits.kafka-fail";
    public const string CpuSpike = "visits.cpu-spike";           // param: busy threads (default 2)
    public const string MemoryLeak = "visits.memory-leak";       // param: MB per 5 s tick (default 5)

    private const string Prefix = "visits.";

    private sealed record FlagState(bool Enabled, double? Param);

    private readonly ILogger<ChaosFlags> _logger;
    private volatile IReadOnlyDictionary<string, FlagState> _state = new Dictionary<string, FlagState>();

    private volatile string? _logLevel;

    /// <summary>URL of the flags endpoint, or null when chaos is disabled (CHAOS_URL not set).</summary>
    public string? Url { get; }

    /// <summary>Log level requested for this service (<c>logLevels.visits</c>: DEBUG, INFO, WARN, ERROR), null = the startup configuration.</summary>
    public string? LogLevelOverride => _logLevel;

    public ChaosFlags(IConfiguration config, ILogger<ChaosFlags> logger)
    {
        _logger = logger;
        var baseUrl = config["CHAOS_URL"]?.Trim();
        Url = string.IsNullOrEmpty(baseUrl) ? null : baseUrl.TrimEnd('/') + "/petclinic/api/chaos/flags";
    }

    public bool IsOn(string key) => _state.TryGetValue(key, out var s) && s.Enabled;

    /// <summary>Effective numeric parameter of a flag (the default of the flag when it has none).</summary>
    public int Param(string key, int fallback) =>
        _state.TryGetValue(key, out var s) && s.Param is { } p ? (int)Math.Round(p) : fallback;

    /// <summary>Replaces the state with the content of a response of the chaos service. Throws on a malformed body.</summary>
    public void Update(string json)
    {
        var next = new Dictionary<string, FlagState>();
        using var doc = JsonDocument.Parse(json);
        foreach (var f in doc.RootElement.GetProperty("flags").EnumerateArray())
        {
            var key = f.GetProperty("key").GetString();
            if (key is null || !key.StartsWith(Prefix, StringComparison.Ordinal)) continue;   // flags of other services
            var enabled = f.TryGetProperty("enabled", out var e) && e.ValueKind == JsonValueKind.True;
            double? param = f.TryGetProperty("param", out var p) && p.ValueKind == JsonValueKind.Number ? p.GetDouble() : null;
            next[key] = new FlagState(enabled, param);
        }

        // logLevels is optional (an older chaos service does not send it): missing, not an object or null = no override
        string? logLevel = null;
        if (doc.RootElement.TryGetProperty("logLevels", out var levels) && levels.ValueKind == JsonValueKind.Object
            && levels.TryGetProperty("visits", out var level) && level.ValueKind == JsonValueKind.String)
            logLevel = level.GetString();

        var previous = _state;
        _state = next;   // flags missing from the response are OFF
        _logLevel = logLevel;

        foreach (var (key, now) in next)
        {
            previous.TryGetValue(key, out var before);
            if (before is null || before.Enabled != now.Enabled)
            {
                if (now.Enabled || before is not null)
                    _logger.LogInformation("CHAOS flag {Flag} turned {State} (param={Param})", key, now.Enabled ? "ON" : "OFF", now.Param);
            }
            else if (now.Enabled && before.Param != now.Param)
                _logger.LogInformation("CHAOS flag {Flag} param changed: {Old} -> {New}", key, before.Param, now.Param);
        }
        foreach (var (key, before) in previous)
            if (before.Enabled && !next.ContainsKey(key))
                _logger.LogInformation("CHAOS flag {Flag} turned OFF (removed)", key);
    }
}
