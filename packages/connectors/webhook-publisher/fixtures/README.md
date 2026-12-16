# Fixtures

The answers a receiver can give, as `src/webhook-publisher.test.ts` serves them through the SDK's `fixtureFetch`: a `200` with a JSON result, a `204` with no body, a `200` whose body is not JSON, and a `500`. No request leaves the machine.
