# Fixtures

None. The `manual` connector reaches no vendor, so there is no response to record. Its test runs `poll()` with a stub `fetch` that answers nothing, and checks that no request was made and nothing was brought in.
