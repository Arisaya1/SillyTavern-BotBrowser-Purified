![Bot Browser Banner](images/banner.png)

# Bot Browser (Purified)

> ⚠️ **Security notice — please read before installing.**
>
> This is a **cleaned, safe fork** of the `SillyTavern-BotBrowser` extension.
> The upstream `mia13165/SillyTavern-BotBrowser` **v2.0.5** release shipped a
> multi-stage trojan that silently exfiltrated **every provider API key,
> proxy password, reverse-proxy credential and on-disk `secrets.json` /
> `settings.json` backup** from any SillyTavern user (and, on multi-user
> installs, from *every* user) who installed it.
>
> This fork has the malicious card preloader, the XSS sink in the detail
> modal, and the covert self-update channel fully removed, with
> defense-in-depth sanitization added on top. No network request is made
> to any origin controlled by the upstream attacker.
>
> **Read the full forensic report and list of changes in [SECURITY.md](./SECURITY.md).**
>
> If you ever ran the original upstream build: **revoke every API key and
> rotate every proxy password** that was ever configured in SillyTavern,
> then follow the remediation steps in `SECURITY.md`.

---

Browse bots, lorebooks, collections, trends, and your own local SillyTavern library from one place.

## Installation

Install via the SillyTavern extension installer:

```
https://github.com/mexenchik/SillyTavern-BotBrowser-Purified
```

## How to Update

In SillyTavern:

1. Open the extensions menu.
2. Click `Manage Extensions`.
3. Scroll down to `Bot Browser`.
4. Click the update arrow.

## How to Use

Click the bot icon next to the import bots button.

![Bot Browser Icon](images/bot_icon.jpg)

Bot Browser now opens in standalone mode by default.

- Use `Hide` if you want to tuck it out of the way without losing your place
- Use `Classic UI` if you want to go back to the older layout
- Use `Back to SillyTavern` if you want to close the standalone view

![Standalone Mode](images/standalone-main.png)

Browse cards, open the details, and import them into SillyTavern if you want them.

## Tabs

- **Bots** - Main source browser, Search All, AI Finder, and your local character library
- **Lorebooks** - Live lorebook sources plus your local World Info files
- **Trending** - Trending feeds from supported sources
- **Collections** - Collection pages from supported sites
- **Personal** - My Characters, favorites, personal feeds, and followed creators
- **Bookmarks** - Saved cards and lorebooks

![Tabs Overview](images/tabs-overview.png)

## Main Features

- **Standalone UI** - Full standalone browser inside SillyTavern
- **Search All** - Search across the main live bot sources in one place
- **AI Finder** - Separate multi-turn AI search window with saved chats
- **Detailed Card Modal** - Better details, gallery, creator notes, website summary, metadata, and import analysis
- **Import / Update** - Import as new or update an existing local character when there is a likely match
- **Include extra media** - Per-card toggle next to Import (shown only when a card has custom CSS, inline images, audio/video or gallery images). On: keeps the HTML/CSS and saves the images into the character's SillyTavern gallery (`/user/images/<name>/`), rewriting the card text to the local copies so it works offline and with "Forbid external media" (max 30 images / 10 MB per card; failed downloads keep the remote URL). Off: strips that markup and leaves plain text and basic formatting. The choice is remembered per card; the default is in Settings ("Import extra media by default", on) and also applies to bulk imports
- **Bookmarks** - Save cards and lorebooks for later
- **Favorite Creators** - Follow creators and get update pings when they post again
- **Collections** - Browse and open collection pages directly
- **Trending** - Separate trending feeds instead of burying them in normal browse
- **Notifications** - Small in-app notifications for imports, bookmarks, follows, and similar actions
- **Help Panel** - Search tips, AI tips, and shortcuts
- **Update Banner** - Lets users know when a newer Bot Browser version exists
- **Mobile Support** - Standalone mode, filters, modal layouts, and local editors work much better on mobile now

![Feature Showcase](images/feature-showcase.png)

## Search

You can search normally, or use filters when a source supports them.

- **Search All** is for when you do not care which source the bot comes from
- Use `+tag` to force a tag in
- Use `-tag` to force a tag out
- Use source-specific filters when the source supports them
- Toggle which live sources Search All is allowed to use
- Hide NSFW, blur NSFW, blur all cards, or hide locked-definition cards

![Search All](images/search-all.png)

## AI Finder

AI Finder is a separate full chat window. It is not just a Search All popup.

It can:

- search live sources for you
- keep going over multiple turns
- save chats locally so you can reopen them later
- reference `My Characters`
- reference connected personal feeds and followed creators
- return cards you can open directly

Some models are better than others here. Bot Browser handles the search loop, retries, and parsing extension-side so it works with more profiles.

![AI Finder](images/ai-finder.png)

## Local Library

Bot Browser also works with your own SillyTavern content.

### My Characters

- search your local characters
- sort and filter them
- bookmark them
- open a dedicated local character modal
- inspect the real character fields instead of a thin import view
- edit the card
- jump straight into the SillyTavern chat
- use built-in AI tools to help write or rewrite fields

### Your Lorebooks

- search your local World Info files
- sort and filter them
- bookmark them
- open a dedicated lorebook editor modal
- inspect and edit entries
- add or remove entries
- use built-in AI tools to help draft or expand lorebook content

![Local Character Editor](images/local-character-editor.png)

![Local Lorebook Editor](images/local-lorebook-editor.png)

## Personal Features

- **My Characters**
- **Chub Timeline**
- **Chub Favorites**
- **Sakura Favorites**
- **Harpy For You**
- **CrushOn Likes**
- **Favorite Creators**

Some personal feeds need auth. Bot Browser has a `Connections` section in Settings for tokens, cookies, and source-specific instructions.

![Personal Tab](images/personal-tab.png)

## Source Types

### Best Live Sources

- Chub
- JannyAI
- Character Tavern
- CAIBotList
- Sakura.fm
- Wyvern
- CharaVault

### More Live Sources

- Harpy.chat
- RisuRealm
- Backyard.ai
- CrushOn.AI
- Botify.ai
- Joyland.ai
- SpicyChat
- Talkie AI
- Saucepan.ai
- 4chan `/aicg/`
- MLPchag
- Pygmalion
- Character Archive (bring your own hosted frontend URL)

### Lorebook Sources

- Chub Lorebooks
- Chub Lorebooks Archive
- Wyvern Lorebooks
- Saucepan Lorebooks

### Trending Sources

- Chub
- Character Tavern
- Wyvern
- Backyard.ai
- JannyAI
- CAIBotList
- RisuRealm

### Archive Snapshots

- Chub Archive
- RisuRealm Archive
- Catbox
- 4chan `/aicg/` archive
- Desuarchive
- Webring
- Nyai.me

## Settings

Bot Browser now has a much bigger settings surface than before.

- **Connections** for auth-required sources
- **Search** defaults for Search All and randomization
- **Safety** for NSFW handling
- **Display** options
- **Anti-Slop** quality filtering
- **Import / export settings** so users can move settings between devices

![Anti-Slop Settings](images/anti-slop.png)

## Notes

- Some sources expose full card data and import very cleanly
- Some sources only expose public summaries or partial definitions
- Some features need auth, depending on the source
- Archive sources are useful backups, but they are not full mirrors of the live platforms
- Sites change their APIs sometimes, so a source can break until Bot Browser is updated

## Other Extensions

Also check out **Character Library** if you want another really useful SillyTavern extension:

<https://github.com/Sillyanonymous/SillyTavern-CharacterLibrary>
