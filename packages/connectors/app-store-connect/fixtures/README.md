# Fixtures

Responses in the shape of Apple's App Store Connect API reference, written by hand for the tests; none was recorded from a live account. The ids, dates and versions are invented for the tests.

| File                        | Stands for                                                                                 | The test expects                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `versions-ready.json`       | `GET /v1/apps/{id}/appStoreVersions`, two iOS versions, the newer `READY_FOR_DISTRIBUTION` | `review-status` passes on version 2.1                             |
| `versions-waiting.json`     | The same, one version `WAITING_FOR_REVIEW`                                                 | `review-status` fails, "Waiting for review"                       |
| `versions-older-field.json` | A version with `appStoreState` only, `READY_FOR_SALE`                                      | `review-status` passes                                            |
| `versions-empty.json`       | No version for the platform                                                                | `review-status` fails, "lists no version"                         |
| `builds-valid.json`         | `GET /v1/builds`, one build `VALID`                                                        | `build-processed` passes                                          |
| `builds-processing.json`    | One build `PROCESSING`                                                                     | `build-processed` fails                                           |
| `error-401.json`            | A refused token                                                                            | The check throws a sentence with the status and none of this body |
