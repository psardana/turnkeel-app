# GitHub

The `github` connector of Turnkeel. It reads the pull requests of one repository on GitHub, with their merge state and their CI state, and returns them as Changes. Merged ones are offered as items of the next release, and a session's pull request is filled from them. It polls hourly unless the install says otherwise, and when someone presses Run now; it takes no webhook.

## Live account

It has not been run against a live account. Every test runs against a stub of GitHub's REST API, with responses written by hand. No request reaches GitHub.

The endpoints, headers and fields below were written from GitHub's REST API documentation, read while this connector was built:

- [REST API endpoints for pull requests](https://docs.github.com/en/rest/pulls/pulls?apiVersion=2022-11-28), "List pull requests".
- [REST API endpoints for check runs](https://docs.github.com/en/rest/checks/runs?apiVersion=2022-11-28), "List check runs for a Git reference".
- [REST API endpoints for commit statuses](https://docs.github.com/en/rest/commits/statuses?apiVersion=2022-11-28), "Get the combined status for a specific reference".
- [Permissions required for fine-grained personal access tokens](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens).

## What it reads

Every request goes to `https://api.github.com`, with `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: Turnkeel` and the token as `Authorization: Bearer`. No setting can change that address, so the token is never sent anywhere else. GitHub Enterprise Server is not supported.

- **Pull requests.** `GET /repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=50&page=N`. A run reads at most 4 pages, and the first run, which has no cursor yet, at most 2. It stops at the first pull request updated at or before the newest `updated_at` the last run read, which it keeps as its cursor (`state: { updatedThrough }`).
- **CI.** For at most 20 pull requests a run, the open ones first and then the most recently merged: `GET /repos/{owner}/{repo}/commits/{head sha}/check-runs?per_page=100` and `GET /repos/{owner}/{repo}/commits/{head sha}/status`.

Each pull request becomes a Change:

| Field      | From                                                                                   |
| ---------- | -------------------------------------------------------------------------------------- |
| `repo`     | The repository setting, `owner/name`.                                                  |
| `number`   | `number`.                                                                              |
| `title`    | `title`, without control characters, cut to 300 characters.                            |
| `url`      | `html_url`, when it is the pull request's own page on `https://github.com`.            |
| `branch`   | `head.ref`, cut to 255 characters.                                                     |
| `state`    | `merged` when `merged_at` is set, else `closed` when `state` is `closed`, else `open`. |
| `mergedAt` | `merged_at`.                                                                           |
| `ci`       | Below. Left out when there is nothing to say or the lookup failed.                     |

`ci` is `failing` when a check run concluded `failure`, `timed_out`, `cancelled`, `action_required` or `startup_failure`, or the combined status is `failure` or `error`. Otherwise it is `running` when a check run is not completed, or the combined status is `pending` with at least one status. Otherwise it is `passing` when at least one check run or status succeeded. A repository with no CI gets no `ci`. A failed CI lookup leaves `ci` out and does not fail the run.

When GitHub answers with anything but success, the run stops with a sentence that names the HTTP status, such as "GitHub answered with HTTP 401.", and the install records it as its last error. Nothing of GitHub's answer and nothing of the token is kept or shown. When a later page fails, the pages before it are kept and the cursor stays where it was, so the next run reads that page again.

## What it needs

Settings:

- **Repository**: `owner/name`, such as `octo-org/app`.

Secrets, encrypted before they are stored and never shown again:

- **Access token**: a fine-grained personal access token whose resource owner is the repository's owner, with access to this one repository only, and these repository permissions, all read-only:
  - Metadata (GitHub adds it to every token),
  - Pull requests,
  - Commit statuses,
  - Checks.

The token can change nothing in the repository. Give it an expiry date and replace it before then.

## Fixtures

`fixtures/` holds responses in the shape of the REST API reference, written by hand; `fixtures/README.md` lists them and what each test expects.
