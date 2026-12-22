# angular

Angular frontend of the Elastic PetClinic demo. It started from
[spring-petclinic-angular](https://github.com/spring-petclinic/spring-petclinic-angular) (Apache 2.0) and was
extended: Elastic look and feel, visits, vets with upcoming visits, invoices, browser telemetry (RUM, `src/otel.ts`).

The image only serves the static SPA; routing, API proxying and tracing are done by Envoy (see the Helm chart and the
[main README](../README.md)).

## Run locally

```sh
npm ci
npm start            # http://localhost:4200/petclinic/ , /otel is proxied to localhost:4318 (proxy.conf.json)
npm run build -- --configuration production
npm run test-headless
npm run lint
```

## Build the image

```sh
../build.sh frontend            # add --push to publish
```
