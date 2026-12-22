# rest-spring

REST API of the Elastic PetClinic demo (owners, pets, vets, visit names, specialties). It started from
[spring-petclinic-rest](https://github.com/spring-petclinic/spring-petclinic-rest) (Apache 2.0) and was extended with
request/service logging. It is instrumented by the OpenTelemetry Operator (Java auto-instrumentation), see the
[main README](../README.md).

## Run locally

```sh
./mvnw spring-boot:run                 # H2 in memory, http://localhost:9966/petclinic/
./mvnw test
```

- OpenAPI spec: `src/main/resources/openapi.yml`
- Database: `spring.profiles.active=h2` (default) or `mysql` (see `application-mysql.properties`)

## Build the image

```sh
../build.sh rest                       # add --push to publish
```

Package and Maven artifact names (`org.springframework…`, `spring-petclinic-rest-*.jar`) are kept from the original project.
