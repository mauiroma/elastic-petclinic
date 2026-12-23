namespace VisitsService.Chaos;

/// <summary>
/// Configuration source added LAST to the configuration (so it wins over appsettings.json and the environment). It is empty
/// until <see cref="ChaosLogLevel"/> sets a log level override; changing it reloads the logging filters at runtime.
/// </summary>
public sealed class LogLevelOverrideSource : IConfigurationSource
{
    public LogLevelOverrideProvider Provider { get; } = new();

    public IConfigurationProvider Build(IConfigurationBuilder builder) => Provider;
}

public sealed class LogLevelOverrideProvider : ConfigurationProvider
{
    /// <summary>Replaces the overrides (empty = none) and notifies the configuration consumers (the logging filters).</summary>
    public void Set(IDictionary<string, string?> values)
    {
        Data = new Dictionary<string, string?>(values, StringComparer.OrdinalIgnoreCase);
        OnReload();
    }
}

/// <summary>
/// Runtime log level of this service, driven by the chaos service (<c>logLevels.visits</c>: DEBUG, INFO, WARN, ERROR or null).
/// An override sets the minimum level of EVERYTHING the service logs (the default and every category of the configuration,
/// in both directions); null removes it, so the level configured at startup applies again exactly as it was.
/// </summary>
public sealed class ChaosLogLevel
{
    private const string Service = "visits";

    private static readonly Dictionary<string, (LogLevel Level, string Name)> Levels = new(StringComparer.OrdinalIgnoreCase)
    {
        ["DEBUG"] = (LogLevel.Debug, "Debug"),
        ["INFO"] = (LogLevel.Information, "Information"),
        ["WARN"] = (LogLevel.Warning, "Warning"),
        ["ERROR"] = (LogLevel.Error, "Error"),
    };

    private readonly LogLevelOverrideProvider _provider;
    private readonly ILogger<ChaosLogLevel> _logger;
    private readonly string[] _keys;
    private readonly LogLevel _startupDefault;
    private string? _current;      // active override (DEBUG / INFO / WARN / ERROR), null = the startup configuration
    private string? _ignored;      // unknown value already reported

    public ChaosLogLevel(LogLevelOverrideSource source, IConfiguration config, ILogger<ChaosLogLevel> logger)
    {
        _provider = source.Provider;
        _logger = logger;
        _keys = LogLevelKeys(config);
        _startupDefault = Enum.TryParse<LogLevel>(config["Logging:LogLevel:Default"], true, out var d) ? d : LogLevel.Information;
    }

    /// <summary>Every Logging:LogLevel (and Logging:&lt;provider&gt;:LogLevel) key of the startup configuration, Default included.</summary>
    private static string[] LogLevelKeys(IConfiguration config)
    {
        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Logging:LogLevel:Default" };
        foreach (var section in config.GetSection("Logging").GetChildren())
        {
            if (section.Key.Equals("LogLevel", StringComparison.OrdinalIgnoreCase))
                foreach (var category in section.GetChildren()) keys.Add($"Logging:LogLevel:{category.Key}");
            else if (section.GetSection("LogLevel") is { } providerLevels && providerLevels.Exists())
            {
                keys.Add($"Logging:{section.Key}:LogLevel:Default");
                foreach (var category in providerLevels.GetChildren()) keys.Add($"Logging:{section.Key}:LogLevel:{category.Key}");
            }
        }
        return [.. keys];
    }

    /// <summary>Applies the value received from the chaos service. Never throws; a value that is not DEBUG/INFO/WARN/ERROR is ignored.</summary>
    public void Apply(string? requested)
    {
        try
        {
            if (requested is not null && !Levels.ContainsKey(requested))
            {
                if (_ignored != requested)
                    _logger.LogWarning("LOGLEVEL {Service}: unknown level {Level} ignored (use DEBUG, INFO, WARN or ERROR)", Service, requested);
                _ignored = requested;
                return;
            }
            _ignored = null;
            var next = requested?.ToUpperInvariant();
            if (next == _current) return;

            var was = _current ?? "default";
            var stricter = Effective(next) > Effective(_current);
            var overrides = next is null
                ? new Dictionary<string, string?>()
                : _keys.ToDictionary(k => k, _ => (string?)Levels[next].Name);

            // The message is a Warning: it must be written while the level that lets it through is still active
            if (stricter) Report(next, was);
            _provider.Set(overrides);
            _current = next;
            if (!stricter) Report(next, was);
        }
        catch (Exception e)
        {
            _logger.LogWarning(e, "LOGLEVEL {Service}: could not apply the log level", Service);
        }
    }

    private LogLevel Effective(string? level) => level is null ? _startupDefault : Levels[level].Level;

    private void Report(string? level, string was)
    {
        if (level is null) _logger.LogWarning("LOGLEVEL {Service} back to default", Service);
        else _logger.LogWarning("LOGLEVEL {Service} set to {Level} (was {Was})", Service, level, was);
    }
}
