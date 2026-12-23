using System.Globalization;
using Microsoft.AspNetCore.Diagnostics;
using StackExchange.Redis;
using VisitsService;
using VisitsService.Chaos;

var builder = WebApplication.CreateBuilder(args);

// No OpenTelemetry code here: the service is auto-instrumented by the OpenTelemetry Operator
// (annotation instrumentation.opentelemetry.io/inject-dotnet, see helm/.../visits.yaml).

var redisUrl = builder.Configuration["REDIS_URL"] ?? "localhost:6379";
builder.Services.AddSingleton<IConnectionMultiplexer>(_ =>
    ConnectionMultiplexer.Connect($"{redisUrl},abortConnect=false,connectRetry=10"));
builder.Services.AddSingleton<VisitStore>();
builder.Services.AddSingleton<VisitEvents>();

// Chaos flags (Chaos page of the app): faults switched on/off at runtime. Disabled when CHAOS_URL is not set.
builder.Services.AddSingleton<ChaosFlags>();
// Runtime log level (Chaos page): an empty configuration source added last, filled by ChaosLogLevel
var logLevelSource = new LogLevelOverrideSource();
((IConfigurationBuilder)builder.Configuration).Add(logLevelSource);
builder.Services.AddSingleton(logLevelSource);
builder.Services.AddSingleton<ChaosLogLevel>();
builder.Services.AddSingleton<ChaosEffects>();
builder.Services.AddHostedService<ChaosPoller>();
builder.Services.AddHostedService<ChaosResources>();

var app = builder.Build();

app.Logger.LogInformation("Visits service starting: redis={Redis} kafka={Kafka} topic={Topic} seed={Seed}",
    redisUrl, builder.Configuration["KAFKA_BOOTSTRAP_SERVERS"] ?? "(disabled)",
    builder.Configuration["KAFKA_TOPIC"] ?? "visits.created", builder.Configuration.GetValue("SEED_DATA", true));

// Redis not reachable (real outage or chaos flag visits.redis-down) -> 503 with a ProblemDetails body, not a bare 500.
// /healthz does not touch Redis, so it is not affected.
app.UseExceptionHandler(errorApp => errorApp.Run(async ctx =>
{
    var redisDown = ctx.Features.Get<IExceptionHandlerFeature>()?.Error is RedisConnectionException or RedisTimeoutException;
    await Results.Problem(
        title: redisDown ? "Visits store unavailable" : "Unexpected error",
        detail: redisDown ? "The visits store (Redis) is not reachable, try again later." : null,
        statusCode: redisDown ? StatusCodes.Status503ServiceUnavailable : StatusCodes.Status500InternalServerError)
        .ExecuteAsync(ctx);
}));

// One line per request (start + end with status and duration), correlated with the trace by EDOT
app.Use(async (ctx, next) =>
{
    if (ctx.Request.Path.StartsWithSegments("/healthz")) { await next(); return; }
    app.Logger.LogInformation("--> {Method} {Path}{Query} from={Remote}", ctx.Request.Method, ctx.Request.Path, ctx.Request.QueryString, ctx.Connection.RemoteIpAddress);
    var sw = System.Diagnostics.Stopwatch.StartNew();
    try { await next(); }
    catch (Exception e)
    {
        app.Logger.LogError(e, "<-- {Method} {Path} failed after {Elapsed} ms", ctx.Request.Method, ctx.Request.Path, sw.ElapsedMilliseconds);
        throw;
    }
    var level = ctx.Response.StatusCode >= 500 ? LogLevel.Error : ctx.Response.StatusCode >= 400 ? LogLevel.Warning : LogLevel.Information;
    app.Logger.Log(level, "<-- {Method} {Path} status={Status} in {Elapsed} ms", ctx.Request.Method, ctx.Request.Path, ctx.Response.StatusCode, sw.ElapsedMilliseconds);
});

app.Services.GetRequiredService<VisitStore>().SeedIfEmpty(
    builder.Configuration.GetValue("SEED_DATA", true));

app.MapGet("/healthz", () => Results.Ok(new { status = "UP" }));

// Same base path as the Java REST API: Envoy forwards /petclinic/api/visits/** here untouched.
var api = app.MapGroup("/petclinic/api");

// GET /visits?petId=&vetId=&upcoming=true
api.MapGet("/visits", async (VisitStore store, int? petId, int? vetId, bool? upcoming) =>
    Results.Ok(await store.QueryAsync(petId, vetId, upcoming ?? false)));

api.MapGet("/visits/{id:int}", async (VisitStore store, int id) =>
    await store.GetAsync(id) is { } v ? Results.Ok(v) : Results.NotFound());

api.MapPost("/visits", async (VisitStore store, VisitEvents events, ILogger<Program> log, VisitInput input) =>
{
    if (Validate(input) is { } error) { log.LogWarning("Rejected visit: {Input}", input); return error; }
    var created = await store.CreateAsync(input);
    await events.PublishCreatedAsync(created);
    return Results.Created($"/petclinic/api/visits/{created.Id}", created);
});

api.MapPut("/visits/{id:int}", async (VisitStore store, int id, VisitInput input) =>
{
    if (Validate(input) is { } error) return error;
    return await store.UpdateAsync(id, input) is { } v ? Results.Ok(v) : Results.NotFound();
});

api.MapDelete("/visits/{id:int}", async (VisitStore store, int id) =>
    await store.DeleteAsync(id) ? Results.NoContent() : Results.NotFound());

// Compatible with the original petclinic URLs for a single pet
api.MapGet("/owners/{ownerId:int}/pets/{petId:int}/visits", async (VisitStore store, int petId) =>
    Results.Ok(await store.QueryAsync(petId, null, false)));

api.MapPost("/owners/{ownerId:int}/pets/{petId:int}/visits", async (VisitStore store, VisitEvents events, ILogger<Program> log, int ownerId, int petId, VisitInput input) =>
{
    var withPet = input with { PetId = petId };
    if (Validate(withPet) is { } error) { log.LogWarning("Rejected visit for pet {PetId}: {Input}", petId, withPet); return error; }
    var created = await store.CreateAsync(withPet);
    await events.PublishCreatedAsync(created);
    return Results.Created($"/petclinic/api/visits/{created.Id}", created);
});

app.Run();

static IResult? Validate(VisitInput i)
{
    var errors = new Dictionary<string, string[]>();
    if (i.PetId is null or <= 0) errors["petId"] = ["petId is required"];
    if (i.VetId is null or <= 0) errors["vetId"] = ["vetId is required"];
    if (!DateOnly.TryParseExact(i.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
        errors["date"] = ["date is required (yyyy-MM-dd)"];
    if (string.IsNullOrWhiteSpace(i.Description) || i.Description.Length > 255)
        errors["description"] = ["description is required (max 255 characters)"];
    return errors.Count == 0 ? null : Results.ValidationProblem(errors);
}
