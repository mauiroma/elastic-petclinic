using System.Collections.Concurrent;
using Confluent.Kafka;
using StackExchange.Redis;

namespace VisitsService.Chaos;

/// <summary>The faults injected into the request path (Redis and Kafka). The code that calls it does not know about flags.</summary>
public sealed class ChaosEffects(ChaosFlags flags, ILogger<ChaosEffects> logger)
{
    private static readonly long WarnEveryMs = 10_000;
    private readonly ConcurrentDictionary<string, long> _lastWarn = new();

    /// <summary>Warning about an injected effect, at most once per flag every 10 s.</summary>
    public void Warn(string flag, string message, params object?[] args)
    {
        var now = Environment.TickCount64;
        if (_lastWarn.TryGetValue(flag, out var last) && now - last < WarnEveryMs) return;
        _lastWarn[flag] = now;
        logger.LogWarning(message, args);
    }

    /// <summary>Called before every Redis operation of the visit store.</summary>
    public async Task BeforeRedisAsync()
    {
        if (flags.IsOn(ChaosFlags.RedisDown))
        {
            Warn(ChaosFlags.RedisDown, "CHAOS {Flag} active: failing the Redis operations as if Redis were unreachable", ChaosFlags.RedisDown);
            throw new RedisConnectionException(ConnectionFailureType.UnableToConnect, "CHAOS visits.redis-down: Redis is unreachable");
        }
        if (flags.IsOn(ChaosFlags.RedisLatency))
        {
            var ms = Math.Clamp(flags.Param(ChaosFlags.RedisLatency, 300), 0, 60_000);
            if (ms == 0) return;
            Warn(ChaosFlags.RedisLatency, "CHAOS {Flag} active: delaying {Delay} ms", ChaosFlags.RedisLatency, ms);
            await Task.Delay(ms);
        }
    }

    /// <summary>Called before publishing the "visit created" event: the publisher catches and logs the exception, the event is lost.</summary>
    public void ThrowIfKafkaFail()
    {
        if (!flags.IsOn(ChaosFlags.KafkaFail)) return;
        Warn(ChaosFlags.KafkaFail, "CHAOS {Flag} active: failing the publication of the visit event", ChaosFlags.KafkaFail);
        throw new KafkaException(new Error(ErrorCode.Local_AllBrokersDown, "CHAOS visits.kafka-fail: simulated Kafka outage"));
    }
}
