# Webhook publisher

The `webhook-publisher` connector of Turnkeel: the outbound webhook. It hands each approved post to a scheduling tool you already use, such as Postiz, Buffer or Zapier, which then posts it. Turnkeel posts to no network directly.

## What it does

- The publishing job of Turnkeel calls it, and nothing else does. The job takes a post only when a person approved it, it is not marked to be posted by hand, and its time has come (a post with no time is due once it is approved). It sends exactly the content it read when it moved the post to `sending`.
- It makes one `POST` request to the address in the install's settings, with a JSON body and the header `X-Turnkeel-Signature: sha256=<hex>`, the HMAC-SHA256 of the raw body made with the install's signing secret.
- A `2xx` answer marks the post posted. A JSON answer with `url` or `id` is kept as the post's result. Any other answer, or none within the timeout, marks it failed, with the reason in Turnkeel's own words. It does not try again by itself; a person presses Try again.

## The body

```json
{
  "id": "…",
  "title": "Export any note as a PDF",
  "text": "Open a note, choose Share, then Export as PDF.",
  "thread": null,
  "poll": null,
  "channel": "X",
  "link": null,
  "scheduledAt": "2026-11-14T10:00:00.000Z",
  "files": [{ "url": "https://…", "name": "shot.png", "mime": "image/png" }],
  "approvedBy": { "kind": "user", "id": "…" },
  "approvedAt": "2026-11-12T09:00:00.000Z",
  "sentAt": "2026-11-14T10:00:12.000Z"
}
```

`text` is the post, or the first part of a thread; `thread` holds the parts after it. `poll` holds the options of a poll whose question is `text`. The file URLs work for one hour.

## Checking a request

Compute the HMAC-SHA256 of the raw body with the signing secret, compare it in constant time with the header, and refuse a request whose `sentAt` is more than five minutes from your clock. `@turnkeel/connector-sdk` has `verifySignature` and `withinTolerance` for this.

## Settings and secrets

- `url`: the address that takes the posts. It must be `https`, and it must be a public address: Turnkeel refuses this machine, a private network and cloud metadata addresses.
- `signingSecret`: a secret of at least 16 characters, which you also give the receiver.

One project has at most one install of it.

## Live account

It has not been run against a live scheduler. Its tests send to a stub that records each request.
