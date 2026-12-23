# Build runs on the build host architecture and cross-publishes for the target one
# (much faster than emulating the .NET SDK under QEMU).
FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0 AS build
ARG TARGETARCH
WORKDIR /src
COPY *.csproj .
RUN dotnet restore -a $([ "$TARGETARCH" = "arm64" ] && echo arm64 || echo x64)
COPY . .
RUN dotnet publish -c Release --no-restore -o /out \
    -a $([ "$TARGETARCH" = "arm64" ] && echo arm64 || echo x64)

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
COPY --from=build /out .
ENV ASPNETCORE_URLS=http://+:8080
# The OpenTelemetry operator sets CORECLR_PROFILER_PATH for ONE architecture (annotation otel-dotnet-auto-runtime, default
# linux-x64). The runtime prefers the architecture-specific variables below, so the same multi-arch image is instrumented
# correctly on amd64 and arm64 nodes. Harmless when the operator does not inject the agent.
ENV CORECLR_PROFILER_PATH_64=/otel-auto-instrumentation-dotnet/linux-x64/OpenTelemetry.AutoInstrumentation.Native.so \
    CORECLR_PROFILER_PATH_ARM64=/otel-auto-instrumentation-dotnet/linux-arm64/OpenTelemetry.AutoInstrumentation.Native.so
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "VisitsService.dll"]
