<h1 align="center">Media Consumption Calendar</h1>

<p align="center"><strong>Everything you watch, read, play and listen to, as cover art on a calendar in Obsidian.</strong></p>

<p align="center">
  <a href="https://github.com/arnavratan/media-consumption-calendar/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/arnavratan/media-consumption-calendar?label=release&color=7c5cff"></a>
  <img alt="Works on desktop and mobile" src="https://img.shields.io/badge/works%20on-desktop%20%26%20mobile-2ea44f">
  <a href="https://buymeacoffee.com/arnavratan"><img alt="Buy me a coffee" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#online-sources">Online sources</a> ·
  <a href="#your-data-and-privacy">Your data</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="https://github.com/arnavratan/media-consumption-calendar/releases">Changelog</a>
</p>

![A month of cover art in Media Consumption Calendar](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/01-hero.jpg)

Search for a title, pick the day, and its cover lands on your calendar with the details filled in. Look back on a month, a year, or what you were watching on this day in earlier years.

- **One calendar for everything:** movies, TV, anime, books, comics, manga, games and podcasts.
- **Quick to log:** covers, cast, genres and descriptions come from online sources, or you can add entries by hand.
- **Works with Letterboxd:** import your diary, and new entries appear by themselves.
- **Your data stays yours:** one readable JSON file in your vault. No plugin account, and no note created for every title.
- **Free:** every feature is included.

## Install

1. In Obsidian, open **Settings → Community plugins → Browse**.
2. Search for **Media Consumption Calendar**, then choose **Install** and **Enable**.

Or open it from its [community plugin page](https://community.obsidian.md/plugins/media-consumption-calendar).

<details>
<summary>Install manually or with BRAT</summary>

**Manually**

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/arnavratan/media-consumption-calendar/releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/media-consumption-calendar/`.
3. Reload Obsidian and enable the plugin under **Settings → Community plugins**.

**With BRAT**

Add `arnavratan/media-consumption-calendar` in the BRAT plugin, then enable Media Consumption Calendar.

</details>

## Quick start

1. Click the calendar icon in the ribbon, or run the command **Media Consumption Calendar: Open calendar**.
2. Press **+** and search for a title. Anime, manga, books, comics and podcasts work straight away. Movies, TV and games need a [free key](#online-sources).
3. Pick the right match, set the day, and add it.

Already on Letterboxd? Start with [your diary](#bring-your-letterboxd-diary).

## Features

### Every day is a deck of covers

Covers stack like cards and keep their natural shape: posters for films, squares for podcasts. Hover to lift one, and drag to reorder, move or copy it. Prefer things flat? Switch to a grid, and change the cover size with a slider.

![Stacked covers on each day](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/02-deck.jpg)

### The full story behind each title

Click a cover for its backdrop, overview, rating, cast, genres and every day you logged it. Write a note, log it again, or fix a wrong match everywhere at once.

![Details card with overview, rating and logged days](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/03-details.jpg)

### Look back by month, diary or year

The **diary** lists every entry, newest first, with episodes, platform and rewatches.

![Diary view](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/11-diary.jpg)

The **year view** shows all twelve months at once. Hover over a bold day to see its titles, or click to open it.

![Year view](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/12-year.jpg)

### Month in review and On this day

See your totals, busiest day and top genres for the month, and what you logged on today's date in earlier years.

![Month in review and On this day](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/07-review.jpg)

### Bring your Letterboxd diary

Import your export ZIP, and films appear on the days you watched them, rewatches included. Add your username, and new diary entries follow automatically.

![Letterboxd import and refresh](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/13-letterboxd.jpg)

### Just start typing to find anything

Search titles, people, genres, years, platforms and notes, and combine them with commas: `nolan, sci-fi`. Show any mix of media types.

![Search and filter by type](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/06-filter.jpg)

### Track the episodes you watched

Tick episodes season by season. They show up neatly, as in `S2 E5–7, E9`.

![Episode picker](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/04-episodes.jpg)

### Looks at home in your theme

The calendar takes its colours and fonts from your Obsidian theme, and has a compact layout for phones.

![The calendar in different themes](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/09-themes.jpg)

<details>
<summary><strong>More pictures:</strong> undo, changing a match, and supported media</summary>

**Select several entries, and undo mistakes**

![Select several entries, and undo](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/05-undo.jpg)

**Change a wrong match**

![Change match](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/08-match.jpg)

**Supported media**

![Supported media](https://raw.githubusercontent.com/arnavratan/media-consumption-calendar/main/images/10-media.jpg)

</details>

### Show a day in your notes

Add this block to a note to show what you logged that day:

````markdown
```media-calendar
2026-12-26
```
````

Leave the date out in a daily note, and it is read from the file name (such as `2026-12-26`). `today` works too.

## Online sources

Add keys under **Settings → Media Consumption Calendar → Online info**. You only need the ones for what you log.

| Type | Source | Key |
|---|---|---|
| Movies and TV | TMDb | Free key or read token from [TMDb](https://www.themoviedb.org/settings/api) |
| Games | IGDB or RAWG | Free: [IGDB](https://dev.twitch.tv/console) needs a Twitch Client ID and Secret; or use a [RAWG](https://rawg.io/apidocs) key |
| Anime and manga | AniList | Not needed |
| Books and comics | Open Library, Google Books | Optional Google Books key, which avoids "rate limited" errors |
| Podcasts | Apple Podcasts | Not needed |

## Your data and privacy

- **Where it lives:** your entries are in `Media/media-cache.json` in your vault. You can change the path in the settings. Uninstalling the plugin leaves the file in place.
- **Backups:** a copy (`.bak.json`) is made once per session, before the first save. If the file can't be read, saving is turned off so nothing is overwritten.
- **What goes online:** searches and lookups go to the sources above, and cover images load from the web. If you turn on the Letterboxd refresh, the plugin reads your public Letterboxd feed.
- **Your keys:** they are stored in the plugin's own `data.json`, separately from your entries.

<details>
<summary>Using several devices, or editing the file by hand</summary>

- **Several devices:** if another device changes the file while your calendar is open, both sets of changes are combined. If the same entry changed in both, the later change wins. If two devices change the file before either has seen the other's version, your sync service may keep only one of them. Keep the plugin updated on all your devices.
- **Editing by hand:** changes to entries are picked up. To remove entries by hand, close Obsidian first, or the open calendar puts them back.
- **Extra fields:** entries can carry `src`, `pid`, `d` (details), `still`, `customCover`, `eps` (episodes), `platform`, `note` and `u` (last changed). Deletions are remembered under `deleted` for a year. Files from older versions still work.

</details>

## FAQ

<details>
<summary><strong>Will updating keep my existing calendar?</strong></summary>

Yes. Files from older versions open as they are, and a backup is made before the first save of each session.

</details>

<details>
<summary><strong>My calendar looks empty. Where did everything go?</strong></summary>

Check the types menu and choose **Select all**, in case some types are hidden. Then check that the data file path in **Settings → Data** is right, and that your vault has finished syncing.

</details>

<details>
<summary><strong>The plugin picked the wrong title or cover. Can I change it?</strong></summary>

Yes. Right-click the cover and choose **Change match** or **Change cover**. Changing the match updates every day you logged that title, and keeps covers you chose yourself.

</details>

<details>
<summary><strong>How do I get my Letterboxd ZIP, and what is imported?</strong></summary>

On letterboxd.com, open **Settings → Data → Export your data**. Then choose the ZIP under **Settings → Letterboxd** in the plugin. You need a TMDb key for the films to be looked up.

Only your diary is imported. Your watched list, watchlist, ratings and reviews are left out. Importing again adds only what is new.

The automatic refresh needs a public diary and only sees your most recent entries, so use the ZIP for older ones. Entries you delete in the calendar stay deleted, and deleting on Letterboxd removes nothing here.

</details>

<details>
<summary><strong>Can I add details to entries I logged before?</strong></summary>

Opening an entry fetches its details if they are missing. To do them all at once, use **Settings → Online info → Fetch info for existing entries**.

</details>

## Feedback and support

Found a bug or have an idea? [Open an issue](https://github.com/arnavratan/media-consumption-calendar/issues).

If the plugin is useful to you, you can [buy me a coffee](https://buymeacoffee.com/arnavratan). Nothing is locked behind it.
