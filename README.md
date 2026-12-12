# Fediscope

A read-only fediverse browser that runs in the browser. You can explore public timelines, trending posts,
hashtags, profiles and threads on any server that speaks the Mastodon client API: Mastodon,
Pleroma, Akkoma, GoToSocial, Iceshrimp and others. No account or login is needed.

## Features

- **Pick any server.** Type a domain (`mastodon.social`), a handle (`@user@server`), or paste a
  post, profile or hashtag link. Recently visited servers are remembered.
- **Timelines:** local, federated, and per-hashtag, with infinite scroll.
- **Trending** posts, hashtags (with 7-day sparklines) and links.
- **Profiles:** header, bio, verified fields, stats, and pinned posts, with tabs for posts,
  posts & replies, and media. A "View on home server" button shows remote accounts on their own
  server, which usually has a more complete history.
- **Threads:** ancestors, the focused post, and nested replies.
- **Search** for people and hashtags.
- **About:** the server's description, rules, stats and active local profiles.
- **Post rendering:** content warnings, blurred sensitive media, an image and video lightbox,
  alt text, polls, link preview cards, custom emoji, and boosts.
- Light and dark themes follow your system setting.

## Run it

There is no build step. Serve the folder with any static file server:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Opening `index.html` directly also works. It can be hosted as-is on GitHub Pages.

## Notes and limits

- Only public, unauthenticated API endpoints are used, so you can't post, follow or log in.
- Some servers restrict logged-out access to their public timelines or profiles (Mastodon 4.2+
  admin setting). The app explains this when it happens. The Trending tab usually still works.
- Logged-out search on most servers only finds people and hashtags, not posts.
- Remote HTML is parsed with `DOMParser` and rebuilt from a tag and attribute whitelist. Only
  `http(s)` links are kept, and mentions and hashtags are rewritten to stay inside the app.

## Tests

`tests/smoke.mjs` serves the app, mocks a Mastodon API with Playwright, and walks through every
view. It includes checks that hostile HTML is neutralised.

```sh
npm test   # requires the `playwright` package and a Chromium browser
```
