# Build on the build host architecture and cross-compile for the target one (no QEMU needed)
FROM --platform=$BUILDPLATFORM golang:1.26 AS build
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/visit-notification .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/visit-notification /visit-notification
EXPOSE 8080
ENTRYPOINT ["/visit-notification"]
