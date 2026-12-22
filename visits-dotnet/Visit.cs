namespace VisitsService;

/// <summary>A visit as returned by the API (same shape the Angular app uses, plus vetId).</summary>
public record Visit(int Id, int PetId, int VetId, string Date, string Description);

/// <summary>Body of POST/PUT. Date is an ISO date (yyyy-MM-dd).</summary>
public record VisitInput(int? PetId, int? VetId, string? Date, string? Description);
