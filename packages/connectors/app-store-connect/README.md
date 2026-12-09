# App Store Connect

The `app-store-connect` connector of Turnkeel. It reads App Store Connect for two gate checks. It has no poll: the checks run on the install's schedule (hourly unless the install says otherwise) and when someone presses Run now on the Connectors screen.

## Live account

It has not been run against a live account. Every test runs against a stub of the App Store Connect API, with a signing key made in the test. No request reaches Apple.

The endpoints, query values and fields below were written from Apple's published App Store Connect API reference. They were not read again against Apple's documentation while this connector was built, so check them there before the first live run.

## The checks

A gate names a check in its file:

```markdown
## Review status is "Ready for distribution"

- id: asc-review
- pass: check
- check: app-store-connect.review-status
- params:
  - platform: ios
```

| Check             | Params                                                                                                                                              | Reads                                                                                                                                                                                                                                                                                                 | Passes when                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `review-status`   | `platform`: `ios`, `macos`, `tvos` or `visionos` (`ios` unless given). `version`: a version string such as `2.1` (the newest version unless given). | `GET /v1/apps/{App ID}/appStoreVersions` with `filter[platform]` (`IOS`, `MAC_OS`, `TV_OS`, `VISION_OS`) and, with `version`, `filter[versionString]`. Of the versions it lists it takes the one with the newest `createdDate`, and reads `appVersionState`, or `appStoreState` when that is missing. | The state is `READY_FOR_DISTRIBUTION`, or the older `READY_FOR_SALE`. |
| `build-processed` | `build`: a build number such as `46` (the newest build unless given).                                                                               | `GET /v1/builds` with `filter[app]`, `sort=-uploadedDate`, `limit=1` and, with `build`, `filter[version]`. It reads `processingState`.                                                                                                                                                                | The state is `VALID`.                                                 |

The evidence says what was found in words, such as "Version 2.1 for iOS is Ready for distribution." or "Build 47 is Processing.", with a link to the app in App Store Connect. A version or build that is not there is a fail that says so.

When App Store Connect answers with anything but success, the check stops with a sentence that names the HTTP status, such as "App Store Connect answered with HTTP 401.", and the install records it as its last error. Nothing of Apple's answer and nothing of the key is kept or shown.

Every request goes to `https://api.appstoreconnect.apple.com`. No setting can change that address, so a stored key is never sent anywhere else.

## What it needs

Settings:

- **App ID**: the Apple ID of the app, the number App Store Connect shows under App Information.

Secrets, encrypted before they are stored and never shown again:

- **Issuer ID** and **Key ID** of an App Store Connect API key.
- **Private key**: the whole text of the key's `.p8` file. Apple lets you download it once.

The key needs access to the app's versions and builds. Apple's documentation names the roles a key can have and which of them read those; pick the lowest that does.

The connector signs a token for each request: ES256, with the key id in its header and the issuer id, the time, an expiry 20 minutes later and the audience `appstoreconnect-v1` in its payload.

## Fixtures

`fixtures/` holds responses in the shape of the API reference, written by hand; `fixtures/README.md` lists them and what each test expects.
