# Media Consumption Calendar – Obsidian Plugin

A month calendar for [Obsidian](https://obsidian.md) where every day is filled with the **cover art** of what you watched, read, played or listened to. Pick a title from an online search and it lands on the day you choose, with its full details saved alongside it.
Everything lives in **one JSON file** in your vault: no per-item notes, nothing to clean up, and it syncs with your vault like any other file.

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/arnavratan)

![Screenshot 1](https://github.com/user-attachments/assets/288ec429-9045-432e-aa4d-f6ad72109a91)
![Screenshot 2](https://github.com/user-attachments/assets/c3c0acdc-e602-4016-a925-207d5fb01338)
![Screenshot 3](https://github.com/user-attachments/assets/af9aa7cb-062f-43ea-b507-bd0c110c263b)
![Screenshot 4](https://github.com/user-attachments/assets/c9296f71-fa88-43bf-9f82-4d5e56eb651e)
![Screenshot 5](https://github.com/user-attachments/assets/5b9e0176-d090-4e05-8e50-49bc198050f5)

<!-- Add a screenshot here: ![Calendar view](./images/calendar.png) -->

## Features

### The calendar
- Cover art per day, stacked like a deck of cards (or a plain grid). Hover to lift a card, drag to reorder, drag to another day to duplicate or move it.
- Search, add and edit from the toolbar. Quick add logs something for today.
- Right-click any cover for rename, change cover, change still, refresh info, log again, duplicate to today, bring to front / send to back, and delete.
- Hover lift with an accent highlight, and a short arrival animation when a month is shown.
- Compact layout on phones.

### Details card
Click a cover to open a card with:
- a **still** (wide backdrop) fading in behind the header, with the poster, title, tagline, year, type and runtime
- overview, genre chips and a facts grid (director, cast, developer, studio, network, release date, status, volumes, pages and so on)
- a **Logged ×N** row showing every day the same title appears. Rewatches, rereads and a show's episodes show up here, and each date opens that entry
- **Log again…** to copy the title to another day
- the ⋯ menu: change cover, change still, use the automatic cover or still, refresh info
- a collapsed **Edit details** section (title, type, date, details, cover URL)

Info is fetched in the background right after you add a title. For entries you logged earlier, run **Settings → Online info → Fetch info for existing entries**.

### Month in review and On this day
- **Month in review** (toggle it with the chart button in the toolbar): distinct titles, days with something logged, busiest day, revisits, a type breakdown (click a type to filter) and top genres. A title logged on five days counts once.
- **On this day**: what you logged on today's date in earlier years. Click a year to jump to it.

### Search
One row per title, with its logged days listed as `Nov 29, 30 · Dec 1, 2`. Click a day to jump to it, or the row to open its card.

### Books, comics and manga
These are a single type, **Books & Comics**, in search, filters and everywhere else. Older Comic and Manga entries are folded into it when the file loads.

## Install

**From a release (manual)**
1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put them in `<your vault>/.obsidian/plugins/media-consumption-calendar/`.
3. Reload Obsidian and enable **Media Consumption Calendar** under Settings → Community plugins.

**With BRAT**
Add this repository in the BRAT plugin and enable Media Consumption Calendar.

Open the calendar from the ribbon icon, or with the command **Media Consumption Calendar: Open calendar**.

## Setup: online sources

Add keys under **Settings → Media Consumption Calendar → Online info**. Keys are stored in the plugin's `data.json`, not in your media file.

| Type | Source | Key needed |
|---|---|---|
| Movies and TV | TMDb | Yes. Free API key or read token at themoviedb.org/settings/api |
| Games | IGDB (portrait covers) or RAWG | IGDB: Twitch Client ID and Secret (free, dev.twitch.tv/console). RAWG: free key at rawg.io/apidocs |
| Anime | AniList | No |
| Books and comics | Open Library, Google Books | Optional Google Books key, which avoids "rate limited" errors |
| Manga | AniList | No |
| Podcasts | Apple Podcasts | No |

## Settings

- **Calendar:** week start, cover size, covers per day, deck stacking, what dragging to another day does, and the Month in review and On this day panels.
- **Online info:** keys, fetch info when adding, fetch info for existing entries, retry unmatched titles.
- **Windows:** stills behind titles, frosted windows, window blur and width.
- **Data:** data file path, reload from file.

## Your data

- Default file: `Media/media-cache.json`. You can change the path in settings.
- A backup copy (`.bak.json`) is made once per session before the first save.
- Each entry can carry `src`, `pid`, `d` (details), `still` and `customCover`. Older files work unchanged, and uninstalling the plugin leaves the JSON in place.
- If the file can't be read or isn't valid JSON, saving is disabled and a copy is made. Nothing is overwritten.

## Theming

The plugin uses your theme's CSS variables. The detail card and windows are frosted by default; turn **Frosted windows** off for solid panels.

## Changelog

### 3.0.0
- New details card with stills, overview, genres, facts and a Logged ×N row
- Full metadata is fetched when a title is added; fetch info for existing entries
- Change still and Use automatic cover / still, plus a vault image picker
- Log again for rewatches and rereads
- Month in review (with a toolbar toggle) and On this day
- Search shows one row per title with its logged days
- Books, comics and manga merged into one type
- Library-style card lift on hover and arrival animation
- Tabbed settings and a settings button in the toolbar
- Compact phone layout

## Support

If this is useful to you, you can [buy me a coffee](https://buymeacoffee.com/arnavratan). Nothing is locked behind it.
