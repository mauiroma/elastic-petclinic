using System.Globalization;
using StackExchange.Redis;
using VisitsService.Chaos;

namespace VisitsService;

/// <summary>
/// Visits stored in Redis:
///   visit:seq            INCR counter used for ids
///   visit:{id}           hash (petId, vetId, date, description)
///   visits:all           set of all ids
///   visits:pet:{petId}   set of ids of a pet
///   visits:vet:{vetId}   set of ids of a vet
/// </summary>
public class VisitStore(IConnectionMultiplexer redis, ILogger<VisitStore> logger, ChaosEffects chaos)
{
    private IDatabase Db => redis.GetDatabase();

    private static string Key(int id) => $"visit:{id}";

    public async Task<Visit> CreateAsync(VisitInput input)
    {
        await chaos.BeforeRedisAsync();
        var id = (int)await Db.StringIncrementAsync("visit:seq");
        var visit = new Visit(id, input.PetId!.Value, input.VetId!.Value, input.Date!, input.Description!.Trim());
        var tx = Db.CreateTransaction();
        _ = tx.HashSetAsync(Key(id), ToHash(visit));
        _ = tx.SetAddAsync("visits:all", id);
        _ = tx.SetAddAsync($"visits:pet:{visit.PetId}", id);
        _ = tx.SetAddAsync($"visits:vet:{visit.VetId}", id);
        await chaos.BeforeRedisAsync();
        await tx.ExecuteAsync();
        logger.LogInformation("Created visit {VisitId} for pet {PetId} with vet {VetId} on {Date}", id, visit.PetId, visit.VetId, visit.Date);
        return visit;
    }

    public async Task<Visit?> GetAsync(int id)
    {
        await chaos.BeforeRedisAsync();
        var entries = await Db.HashGetAllAsync(Key(id));
        if (entries.Length == 0) { logger.LogDebug("Visit {VisitId} not found", id); return null; }
        return FromHash(id, entries);
    }

    public async Task<Visit?> UpdateAsync(int id, VisitInput input)
    {
        var existing = await GetAsync(id);
        if (existing is null) { logger.LogWarning("Cannot update visit {VisitId}: not found", id); return null; }
        var updated = new Visit(id, input.PetId!.Value, input.VetId!.Value, input.Date!, input.Description!.Trim());
        var tx = Db.CreateTransaction();
        _ = tx.HashSetAsync(Key(id), ToHash(updated));
        if (existing.PetId != updated.PetId)
        {
            _ = tx.SetRemoveAsync($"visits:pet:{existing.PetId}", id);
            _ = tx.SetAddAsync($"visits:pet:{updated.PetId}", id);
        }
        if (existing.VetId != updated.VetId)
        {
            _ = tx.SetRemoveAsync($"visits:vet:{existing.VetId}", id);
            _ = tx.SetAddAsync($"visits:vet:{updated.VetId}", id);
        }
        await chaos.BeforeRedisAsync();
        await tx.ExecuteAsync();
        logger.LogInformation("Updated visit {VisitId}", id);
        return updated;
    }

    public async Task<bool> DeleteAsync(int id)
    {
        var existing = await GetAsync(id);
        if (existing is null) { logger.LogWarning("Cannot delete visit {VisitId}: not found", id); return false; }
        var tx = Db.CreateTransaction();
        _ = tx.KeyDeleteAsync(Key(id));
        _ = tx.SetRemoveAsync("visits:all", id);
        _ = tx.SetRemoveAsync($"visits:pet:{existing.PetId}", id);
        _ = tx.SetRemoveAsync($"visits:vet:{existing.VetId}", id);
        await chaos.BeforeRedisAsync();
        await tx.ExecuteAsync();
        logger.LogInformation("Deleted visit {VisitId}", id);
        return true;
    }

    public async Task<List<Visit>> QueryAsync(int? petId, int? vetId, bool upcoming)
    {
        var setKey = petId is not null ? $"visits:pet:{petId}"
                   : vetId is not null ? $"visits:vet:{vetId}"
                   : "visits:all";
        await chaos.BeforeRedisAsync();
        var ids = (await Db.SetMembersAsync(setKey)).Select(v => (int)v).ToArray();
        logger.LogDebug("Querying visits petId={PetId} vetId={VetId} upcoming={Upcoming}: {Count} candidate id(s) in {SetKey}", petId, vetId, upcoming, ids.Length, setKey);

        var batch = Db.CreateBatch();
        var tasks = ids.Select(id => batch.HashGetAllAsync(Key(id))).ToArray();
        await chaos.BeforeRedisAsync();
        batch.Execute();
        var visits = new List<Visit>();
        for (var i = 0; i < ids.Length; i++)
        {
            var entries = await tasks[i];
            if (entries.Length > 0) visits.Add(FromHash(ids[i], entries));
        }

        var today = DateOnly.FromDateTime(DateTime.UtcNow).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var result = visits
            .Where(v => petId is null || v.PetId == petId)
            .Where(v => vetId is null || v.VetId == vetId)
            .Where(v => !upcoming || string.CompareOrdinal(v.Date, today) >= 0)
            .OrderBy(v => v.Date, StringComparer.Ordinal).ThenBy(v => v.Id)
            .ToList();
        logger.LogInformation("Query visits petId={PetId} vetId={VetId} upcoming={Upcoming} -> {Count} visit(s)", petId, vetId, upcoming, result.Count);
        return result;
    }

    /// <summary>Loads a few demo visits (pet/vet ids of the petclinic sample data) into an empty store.</summary>
    public void SeedIfEmpty(bool enabled)
    {
        if (!enabled || !Db.StringSetAsync("visit:seeded", "1", when: When.NotExists).GetAwaiter().GetResult()) return;
        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        (int pet, int vet, int days, string text)[] demo =
        [
            (1, 1, -20, "Annual checkup"),
            (2, 2, 1, "Vaccination booster"),
            (3, 2, 3, "Dental cleaning"),
            (7, 3, 5, "Follow-up after surgery"),
            (8, 1, 9, "Skin allergy check"),
        ];
        foreach (var d in demo)
            CreateAsync(new VisitInput(d.pet, d.vet, today.AddDays(d.days).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), d.text))
                .GetAwaiter().GetResult();
        logger.LogInformation("Seeded {Count} demo visits", demo.Length);
    }

    private static HashEntry[] ToHash(Visit v) =>
    [
        new("petId", v.PetId), new("vetId", v.VetId), new("date", v.Date), new("description", v.Description),
    ];

    private static Visit FromHash(int id, HashEntry[] e)
    {
        var map = e.ToDictionary(x => x.Name.ToString(), x => x.Value.ToString());
        return new Visit(id, int.Parse(map["petId"]), int.Parse(map["vetId"]), map["date"], map["description"]);
    }
}
