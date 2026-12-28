# Media Consumption Calendar – Obsidian Plugin

A month calendar for [Obsidian](https://obsidian.md) where every day is filled with the **cover art** of what you watched, read, played or listened to. Pick a title from an online search and it lands on the day you choose, with its full details saved alongside it.

Everything lives in **one JSON file** in your vault: no per-item notes, nothing to clean up, and it syncs with your vault like any other file.

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/arnavratan)

![Media Consumption Calendar](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/01-hero.jpg)
![Stacked covers for each day](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/02-deck.jpg)
![Details card with rating, episodes and notes](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/03-details.jpg)
![Episode picker](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/04-episodes.jpg)
![Select several entries, and undo](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/05-undo.jpg)
![Filter by type and search](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/06-filter.jpg)
![Month in review](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/07-review.jpg)
![Change match](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/08-match.jpg)
![Themes](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/09-themes.jpg)
![Supported media](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/10-media.jpg)

## Features

### The calendar
- Cover art per day, stacked like a deck of cards (or a plain grid). Hover to lift a card, drag to reorder, drag to another day to duplicate or move it.
- Search, add and edit from the toolbar. Quick add logs something for today.
- **Adding** takes two steps: pick the title (add a year to narrow it, as in `Dune 2021`), then set the day, rewatch or reread, game platform, episodes, details and a note.
- **Episodes:** tick what you watched, season by season. It shows as `S2 E5–7, E9`.
- **Undo** appears after adding, moving, copying, editing or deleting.
- **Choose types:** show any mix of types. Your choice is remembered.
- **Select entries** (the tick button) to move, change the type of or delete several at once.
- Right-click any cover for rename, change match, episodes, change cover, change still, refresh info, log again, duplicate to today, bring to front / send to back, and delete.
- Hover lift with an accent highlight, and a short arrival animation when a month is shown.
- Compact layout on phones.

### Details card
Click a cover to open a card with:
- a **still** (wide backdrop) fading in behind the header, with the poster, title, tagline, year, type and runtime
- overview, genre chips and a facts grid (director, cast, developer, studio, network, release date, status, volumes, pages and so on)
- a **Logged ×N** row showing every day the same title appears. Rewatches, rereads and a show's episodes show up here, and each date opens that entry
- **Log again…** to log the title on another day
- **Change match…** when the wrong title was picked. Every day it is logged on changes with it; covers you chose yourself stay
- the source's rating, and a **note** of your own that saves as you type
- the ⋯ menu: change cover, change still, use the automatic cover or still, change match, refresh info
- a collapsed **Edit details** section (title, type, date, platform, details, cover URL)

Info is fetched in the background right after you add a title. For entries you logged earlier, run **Settings → Online info → Fetch info for existing entries**.

### Month in review and On this day
- **Month in review** (toggle it with the chart button in the toolbar): distinct titles, days with something logged, busiest day, revisits, a type breakdown (click a type to show only that one) and top genres. A title logged on five days counts once.
- **On this day**: what you logged on today's date in earlier years. Click a year to jump to it.

### Search
One row per title, with its logged days listed as `Nov 29, 30 · Dec 1, 2`. Click a day to jump to it, or the row to open its card.

Titles, cast and crew, genres, years, platforms, episodes, details and notes are all searched. Commas combine: `nolan, sci-fi`.

### Letterboxd
- **Import your diary:** on letterboxd.com open Settings → Data → Export your data, then choose the ZIP under **Settings → Letterboxd**. Films in your diary are added on the days you watched them, rewatches included. The watched list, watchlist, ratings and reviews are left out. Films are looked up on TMDb, and unclear ones are shown for you to pick. Importing again adds only what is new.
- **Keep it up to date:** add your username, and new diary entries appear by themselves: when Obsidian starts, when you come back to it, and every half hour. There is also a refresh button in the toolbar. A day or rewatch mark you change on Letterboxd follows.
- Entries you delete here stay deleted, and deleting on Letterboxd removes nothing here. The refresh reads your public feed, which holds only your most recent entries, so use the ZIP for older ones.

### In your notes
Show what you logged on a day. The day comes from the block, or else from the note's file name when it contains a date like `2026-12-26`. `today` works too.

````markdown
```media-calendar
2026-12-26
```
````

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

- **Calendar:** week start, cover size, cover shapes, covers per day, deck stacking, what dragging to another day does, and the Month in review and On this day panels.
- **Online info:** keys, fetch info when adding, fetch info for existing entries, retry unmatched titles.
- **Letterboxd:** import your diary, username, automatic refresh.
- **Windows:** stills behind titles, frosted windows, window blur and width.
- **Data:** data file path, reload from file.

## Your data

- Default file: `Media/media-cache.json`. You can change the path in settings.
- A backup copy (`.bak.json`) is made once per session before the first save.
- Each entry can carry `src`, `pid`, `d` (details), `still`, `customCover`, `eps` (episodes), `platform`, `note` and `u` (when it was last changed). Older files work unchanged, and uninstalling the plugin leaves the JSON in place.
- **Several devices:** if another device changes the file while your calendar is open, both sets of changes are combined, entry by entry; the later change of the same entry wins. Deletions are remembered under `deleted` for a year. If two devices change the file while neither has seen the other's version, your sync service may still keep only one of them. Update the plugin on all your devices.
- **Editing the file by hand:** changes to entries are picked up. To remove entries by hand, close Obsidian first, or the open calendar puts them back.
- If the file can't be read or isn't valid JSON, saving is disabled and a copy is made. Nothing is overwritten.

## Theming

The plugin uses your theme's CSS variables. The detail card and windows are frosted by default; turn **Frosted windows** off for solid panels.

## Changelog

### 3.3.0
- Covers are shaped by media type: square podcasts, 3:4 games, and posters for books, movies and shows. Turn off **Shape covers by media type** in the settings to give every cover the same poster shape

### 3.2.0
- Import your Letterboxd diary from its ZIP, and keep it up to date from your public feed
- Covers are no longer cropped: square, landscape and other odd shapes are shown whole
- Covers never get wider than their day, so they aren't cut off on phones or in narrow windows

### 3.1.0
- Undo after adding, moving, copying, editing and deleting
- Change match, for every day a title is logged on
- Episode picker for TV and anime
- A clearer Add window, with best matches first and an optional year
- Notes on entries, and a platform for games
- Show any mix of types, and select several entries to move, change or delete
- Search covers people, genres, platforms and notes
- Smoother dragging, a `media-calendar` block for notes, and ratings on the details card
- Safer saving: changes from another device are combined, and no empty file is created while yours is still syncing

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
