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
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "VisitsService.dll"]
