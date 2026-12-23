# The jar is architecture independent: build it once on the build host, no emulation
FROM --platform=$BUILDPLATFORM eclipse-temurin:21-jdk-alpine AS build

WORKDIR /workspace
COPY . .
RUN ./mvnw -B -q package -DskipTests

FROM eclipse-temurin:21-jre-alpine AS runtime

WORKDIR /app
COPY --from=build /workspace/target/spring-petclinic-rest-*.jar app.jar

EXPOSE 9966

ENTRYPOINT ["java", "-jar", "app.jar"]
