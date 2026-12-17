# App Store reviews

The `app-store-reviews` connector of Turnkeel. It reads the customer reviews of one app on the App Store and returns them as items of the Inbox. It polls daily unless the install says otherwise, and when someone presses Run now. It only reads: it does not answer a review.

## Live account

It has not been run against a live account. Every test runs against a stub of the App Store Connect API, with a signing key made in the test. No request reaches Apple.

The endpoint, query values and fields below were written from Apple's App Store Connect API reference, read while this connector was built:

- [List all customer reviews for an app](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-customerreviews) (`GET /v1/apps/{id}/customerReviews`).
- [CustomerReview.Attributes](https://developer.apple.com/documentation/appstoreconnectapi/customerreview/attributes).

The token is the one the `app-store-connect` connector makes, written from Apple's "Generating tokens for API requests", which was not read again for this connector.

## What it reads

`GET https://api.appstoreconnect.apple.com/v1/apps/{App ID}/customerReviews?sort=-createdDate&limit=50&fields[customerReviews]=rating,title,body,reviewerNickname,createdDate,territory`, newest first. It follows `links.next` only when that link is on the same host and path; a run reads at most 4 pages. It stops at the first review created at or before the newest `createdDate` the last run read, which it keeps as its cursor (`state: { newestCreated }`).

Each review becomes an Inbox item:

| Field        | From                                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`     | `appstore_review`.                                                                                                                                   |
| `externalId` | The review's `id`.                                                                                                                                   |
| `from`       | `reviewerNickname`, cut to 300 characters.                                                                                                           |
| `text`       | `title` on the first line, a blank line, then `body`; or whichever of the two there is. Cut to 20,000 characters. "(No text)" when there is neither. |
| `rating`     | `rating`, 1 to 5.                                                                                                                                    |
| `receivedAt` | `createdDate`.                                                                                                                                       |

A review has no subject, and no locale: its `territory` is a country, not a language. Control characters other than tab and newline are taken out of every text.

When App Store Connect answers with anything but success, the run stops with a sentence that names the HTTP status, such as "App Store Connect answered with HTTP 401.", and the install records it as its last error. Nothing of Apple's answer and nothing of the key is kept or shown. When a later page fails, the pages before it are kept and the cursor stays where it was.

Every request goes to `https://api.appstoreconnect.apple.com`. No setting can change that address, so a stored key is never sent anywhere else.

## What it needs

Settings:

- **App ID**: the Apple ID of the app, the number App Store Connect shows under App Information.

Secrets, encrypted before they are stored and never shown again:

- **Issuer ID** and **Key ID** of an App Store Connect API key.
- **Private key**: the whole text of the key's `.p8` file. Apple lets you download it once.

The key needs a role that may read customer reviews. Apple's documentation names the roles a key can have; pick the lowest that reads them. The same key can serve this connector and `app-store-connect`.

The connector signs a token for each request: ES256, with the key id in its header and the issuer id, the time, an expiry 20 minutes later and the audience `appstoreconnect-v1` in its payload.

## Fixtures

`fixtures/` holds responses in the shape of the API reference, written by hand; `fixtures/README.md` lists them and what each test expects.
