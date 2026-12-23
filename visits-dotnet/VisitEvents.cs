using System.Text.Json;
using Confluent.Kafka;
using VisitsService.Chaos;

namespace VisitsService;

/// <summary>
/// Publishes "visit created" events to Kafka. Spans and the W3C trace context in the message headers are
/// created by the OpenTelemetry auto-instrumentation (Confluent.Kafka), so the consumer continues the trace.
/// Disabled (log only) when KAFKA_BOOTSTRAP_SERVERS is not set.
/// </summary>
public sealed class VisitEvents : IDisposable
{
    private readonly IProducer<string, string>? _producer;
    private readonly string _topic;
    private readonly ILogger<VisitEvents> _logger;
    private readonly ChaosEffects _chaos;

    public VisitEvents(IConfiguration config, ILogger<VisitEvents> logger, ChaosEffects chaos)
    {
        _logger = logger;
        _chaos = chaos;
        _topic = config["KAFKA_TOPIC"] ?? "visits.created";
        var servers = config["KAFKA_BOOTSTRAP_SERVERS"];
        if (string.IsNullOrWhiteSpace(servers))
        {
            _logger.LogWarning("KAFKA_BOOTSTRAP_SERVERS not set: visit events will NOT be published");
            return;
        }
        _producer = new ProducerBuilder<string, string>(new ProducerConfig
        {
            BootstrapServers = servers,
            ClientId = "visits-service",
            Acks = Acks.All,
            MessageTimeoutMs = 10000,
            SocketTimeoutMs = 5000,
        })
        .SetLogHandler((_, m) => _logger.LogDebug("librdkafka [{Facility}] {Message}", m.Facility, m.Message))
        .SetErrorHandler((_, e) => _logger.LogWarning("Kafka error: {Reason} (fatal={Fatal})", e.Reason, e.IsFatal))
        .Build();
        _logger.LogInformation("Kafka producer ready: servers={Servers} topic={Topic}", servers, _topic);
    }

    /// <summary>Never throws: a Kafka outage must not make the visit creation fail.</summary>
    public async Task PublishCreatedAsync(Visit visit)
    {
        if (_producer is null)
        {
            _logger.LogDebug("Kafka disabled, event for visit {VisitId} skipped", visit.Id);
            return;
        }

        var payload = JsonSerializer.Serialize(new
        {
            eventType = "visit.created",
            visitId = visit.Id,
            petId = visit.PetId,
            vetId = visit.VetId,
            date = visit.Date,
            description = visit.Description,
            createdAt = DateTimeOffset.UtcNow,
        });

        try
        {
            _chaos.ThrowIfKafkaFail();   // flag visits.kafka-fail: caught below, the event is lost
            _logger.LogDebug("Publishing visit.created for visit {VisitId} to {Topic}: {Payload}", visit.Id, _topic, payload);
            var result = await _producer.ProduceAsync(_topic,
                new Message<string, string> { Key = visit.VetId.ToString(), Value = payload });
            _logger.LogInformation("Published visit.created for visit {VisitId} (pet {PetId}, vet {VetId}) to {Topic} partition={Partition} offset={Offset}",
                visit.Id, visit.PetId, visit.VetId, _topic, result.Partition.Value, result.Offset.Value);
        }
        catch (Exception e)
        {
            _logger.LogError(e, "Could not publish visit.created for visit {VisitId} to {Topic}", visit.Id, _topic);
        }
    }

    public void Dispose()
    {
        _producer?.Flush(TimeSpan.FromSeconds(5));
        _producer?.Dispose();
    }
}
