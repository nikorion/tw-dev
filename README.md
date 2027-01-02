# tw-dev

![Status](https://img.shields.io/badge/status-experimental-orange)

Shared dev server of the nikorion TiddlyWiki plugins: `pnpm dev` of every plugin repository runs this tool instead of carrying its own copy.

## Use it in a plugin

- Clone this repository next to the plugin repositories (`nikorion/tw-dev/`).
- In the plugin's `package.json`: `"dev": "node ../tw-dev/dev.cjs"`, with `nodemon` and `tiddlywiki` in its `devDependencies`.
- In the dev wiki, `$:/config/SyncFilter` must exclude `-[prefix[$:/plugins/nikorion/]]`: pushed tiddlers override shadows in the browser only, and without this filter the browser would save them to disk, masking the plugin's shadows for good. Every nikorion plugin, not just the wiki's own: sibling plugins are pushed too.
- Nothing else: no `scripts/`, no `nodemon.json`, no `$:/dev/hmr` tiddler in the dev wiki, no symlink and no `TIDDLYWIKI_PLUGIN_PATH` (see *Plugin path* below).

## What it does

- **Ports**: picks a free TiddlyWiki port and a free HMR port (or `TW_PORT` / `HMR_SSE_PORT`), remembered per project in `.state/<project>/ports.json` (git-ignored), so several dev servers run side by side.
- **Plugin path** (`plugin-path.cjs`): for each `nikorion/<name>` of `wiki/tiddlywiki.info`, links `.state/<project>/plugins/nikorion/<name>` to the project's own `src/<name>/`, else to a sibling clone `../<repo>/src/<name>/` (`plugins.json` maps names to repositories), else to a read-only shallow clone cached in `.state/repos/`. Directory junctions on Windows (no admin rights), symlinks elsewhere; removed one by one, never recursively, so a cleanup can never reach the sources. This folder comes first in the `TIDDLYWIKI_PLUGIN_PATH` given to TiddlyWiki; an existing value still applies after it.
- **Watched sources**: derived, no configuration. Every `src/<name>/` holding a `plugin.info`, plus every plugin of `wiki/tiddlywiki.info` that resolves through `TIDDLYWIKI_PLUGIN_PATH` (the sibling plugins the wiki loads). Extra folders: `"twDev": { "watch": ["../Other/src/x"] }` in `package.json`.
- **Content HMR** (`dev-hmr.cjs`): a changed `.tid`, `.multids` or asset (`.css`, `.svg`, image…) in the watched sources or in `wiki/tiddlers/` is pushed over SSE to the browser, which overrides the shadow tiddler in memory, with no reload. A plugin-source tiddler is also sent to the TiddlyWiki server (which never re-reads the disk), so a tab opened or reloaded later shows the current version too, even if no tab was open at the time of the change.
- **Themes, pushed whole**: a change under the sources of a theme (`"plugin-type": "theme"`) rebuilds the whole plugin tiddler from its folder and pushes it; the browser replaces it and has the theme manager register the themes again, so the theme's shadows change in place, only while it is the active theme. Pushed tiddler by tiddler, a theme's overrides (its Vanilla settings, its stylesheets) leaked into the other themes after a theme switch. The push also releases real tiddlers identical to their new shadow (an edit folded back by the write-back, an older override), never the wiki's own files. The dev wiki's `$:/config/SyncFilter` must exclude `-[plugin-type[theme]]`, so that the pushed plugin stays in memory.
- **Reboot** (nodemon): a changed `.js` module or `plugin.info` restarts TiddlyWiki, then the browser reloads.
- **Browser half**: `plugin/` is copied to `.state/<project>/plugin/` with the SSE port tiddler, and loaded for the session only with `tiddlywiki ++<folder>`. It is never written to the wiki's `tiddlers/` and never part of `tiddlywiki wiki --build`.

How the HMR works and why: `../guides/hmr-tiddlywiki.md`.

## Shared interface preferences

The look of the dev wikis comes from the theme they load (Folio), never from settings of their own: palette, sizes, layout and Vanilla options are not shared. Any other preference set through the UI of one dev wiki (which toolbar buttons show…) is copied, as the same file, to `wiki/tiddlers/system/` of every other dev wiki of the workspace, so all wikis and their published demos share it. Which tiddlers count is listed in `prefs.json` (exact titles + title prefixes, and wikis to leave out).

- **Live**: `dev-hmr.cjs` hands each real change under its wiki's `system/` folder to `prefs-sync.cjs`; the other wikis' running servers push the new file to their browsers. Deleting a preference file deletes it everywhere.
- **One-shot**: `node ../tw-dev/prefs-sync.cjs` makes all wikis agree on the most recently modified version of each preference; `--check` only reports.

## Write-back to the plugin sources

A project can opt in with `"twDev": { "writeBack": "src/<name>" }` in its `package.json`, meaning: in that dev wiki, whatever is created or edited from the web interface is part of the plugin. `writeback.cjs` copies each tiddler the browser saves under `wiki/tiddlers/` into the plugin folder (updates the file that ships that title; a new title goes to a `.multids` that owns its prefix, else to a folder by kind: `overrides/` for a title someone else ships, `images/`, `styles/`, `palettes/`, `procedures/`, `ui/`, `config/`, `content/`; the table is at the top of `writeback.cjs`), then removes the saved file. A tiddler deleted in the browser deletes its source too (its file, its `.multids` line, or a file and its `.meta`): the `th-deleting-tiddler` hook of the session plugin posts its title to `dev-hmr.cjs` (`POST /delete`, accepted only from the dev wiki's page on this machine), since deleting a tiddler that only a plugin holds sends nothing to the TiddlyWiki server. Before that, the session plugin asks the same route for a dry run (`?dry=1`: the source, and its git state) and shows its own confirmation in place of the core's, naming the file or the line and what git can give back. The Reset button of the palette editor of nikorion Theme Base is not such a deletion: it puts the palette back, in its source too, as it was when the page was opened. Drafts, session state and the wiki's own files that existed at start are left alone. The wiki's `$:/config/SyncFilter` must let those titles through.

A project with several plugins (TW-Themes: one theme per `src/<name>/`) uses the object form:

```json
"twDev": {
  "writeBack": {
    "dirs": ["src/*"],
    "default": "src/folio",
    "keep": ["$:/theme", "$:/palette"]
  }
}
```

- `dirs` lists the plugin folders; `"src/*"` stands for every `src/<name>/` that holds a `plugin.info`, read again at each save, so a new plugin needs no restart.
- A title that a plugin already ships updates the file of that plugin.
- A new title goes to the plugin whose title starts it (`$:/themes/nikorion/kern/…` goes to the plugin `$:/themes/nikorion/kern`), otherwise to the active theme (the `$:/theme` of `wiki/tiddlers/`) if it is one of the `dirs`, otherwise to `default`. A title that only a theme named in the `dependents` of the active one ships goes back to that theme.
- `plugins` lists the folders of ordinary plugins that can be edited too, e.g. `["src/layout"]`: titles under `$:/plugins/nikorion/` are left alone otherwise. The wiki's `$:/config/SyncFilter` must let `$:/plugins/nikorion/<name>/…` through, but not the title of the plugin itself.
- `exclude` lists folders that `dirs` leaves out: in TW-Themes, `src/lucide-core`, the unmodified copy of a plugin by someone else.
- `keep` lists titles that always stay in the wiki, even when a plugin ships them: in TW-Themes, the theme and palette chosen in the dev wiki.

## Translating the wikis' own content (Dev Lingo)

`src/dev-lingo/` is a small TiddlyWiki plugin, `$:/plugins/nikorion/dev-lingo`, that translates the tiddlers living in a dev or demo wiki's own `wiki/tiddlers/` (the Demo page, demo content): `<<dev-lingo "Domain/Key">>` resolves `$:/nikorion/language/<lang>/Domain/Key` for the current language, with `en-GB` as fallback. Unlike the session plugin (`plugin/`), it is a real plugin listed in each wiki's `tiddlywiki.info` (`"nikorion/dev-lingo"`), so the published demos ship it too. `plugins.json` maps it to this repository, so `pnpm dev` and the CI find it like any other plugin; the plugin library leaves it out. Its readme explains how to use it.

In [TW-Editor](https://github.com/nikorion/TW-Editor), `modules/editor.js` of this plugin shows the translated text in place of each call, with the title it comes from; the tiddler keeps its calls. This includes the calls written in a comment (`<!-- <<dev-lingo "Demo/Comment/Page">> -->`), which TiddlyWiki never renders: the comments of the pages that a visitor opens (Demo, Inventory…) are translated that way, one key per paragraph. Those of the system tiddlers of a wiki, technical, stay in plain English, as do those of a plugin's own sources: a plugin does not depend on Dev Lingo. When the wiki has a syncer (`pnpm dev`), these texts are read-only, or an edit would replace the call in the sources.

It also ships the author card, the tiddler `nikorion` that the signature of each tiddler links to (`author.tid`), the same in every wiki. Each wiki's `$:/config/SyncFilter` leaves it out, with the tiddler of the library box, or a hot reload would save a copy into `wiki/tiddlers/`.

It also shows the library box (`library-box.tid`): above the first tiddler of `$:/DefaultTiddlers`, the nikorion plugin library to drag onto another wiki, with a link to its site. The tiddler dragged (`library.tid`) has the same title and `url` as the one that `page/build.cjs` of [TW-Plugin-Library](https://github.com/nikorion/TW-Plugin-Library) makes: change both together. A wiki with no plugin to install turns the box off with `no` in `$:/config/nikorion/dev-lingo/library-box` (TW-Font-Manager).

## Opening a wiki in the visitor's language (Detect Language)

`src/detect-language/` is a small TiddlyWiki plugin, `$:/plugins/nikorion/detect-language`: when the browser language matches a language plugin installed in the wiki, the whole interface appears in that language from the start. Like Dev Lingo, it is listed in each wiki's `tiddlywiki.info` (`"nikorion/detect-language"`), ships with the published demos, and is left out of the plugin library, which is for the plugins of one's own wiki. It came from the repository [TW-Detect-Language](https://github.com/nikorion/TW-Detect-Language), with its history.

- **A default value, not a choice.** `modules/startup.js` picks the closest installed language plugin for the browser language (exact tag, then primary subtag, `fr-CA` → `fr-FR`, then `en-GB`). It does not write `$:/language`: it bakes a shadow `$:/language` into a small in-memory plugin, `$:/temp/nikorion/detect-language`, the way the core bakes its `$:/info/…` tiddlers. A language chosen by hand is a real `$:/language` tiddler, so it overrides the shadow. `$:/temp/` tiddlers are never saved or synced, so nothing detected reaches a saved wiki. The in-memory plugin has its own plugin type, so the Control Panel does not list it, and `plugin-priority` 1000, so its shadow wins over the core's default.
- **Order at startup.** The module runs after the core's `info` module, which fills `$:/info/browser/language` from `navigator.language`, and before the core's `startup` module, which builds the language switcher. Both are declared in `exports.after` and `exports.before`.
- **Why not a startup action.** The core reads `$:/language` once when it builds its language switcher, then runs the startup actions, then discards the pending change events. A startup action that sets the language therefore comes too late, and the interface stays in English: see the next section.

## Planned fix in TiddlyWiki

Detect Language works around a TiddlyWiki regression that is worth fixing upstream. Not reported yet.

**The defect.** Since v5.3.7, a startup action that changes `$:/language` no longer changes the interface language. This breaks the core's own `$:/_Startup/SetLanguage`, used by tiddlywiki.com and the full edition. A startup action that changes `$:/theme` is very likely broken the same way (same mechanism; not tested).

**Its origin.** Commit [`c3695765a`](https://github.com/TiddlyWiki/TiddlyWiki5/commit/c3695765a), pull request [#8950](https://github.com/TiddlyWiki/TiddlyWiki5/pull/8950), March 2025, fixed issue [#8946](https://github.com/TiddlyWiki/TiddlyWiki5/issues/8946): a startup action using `<<now>>` crashed the wiki, because `$tw.language` did not exist yet. The fix moved the startup actions after the creation of the language switcher and the theme manager, in `core/modules/startup/startup.js`. Since then:

1. the switchers read `$:/language` and `$:/theme` once, when they are built;
2. the startup actions run;
3. `$tw.wiki.clearTiddlerEventQueue()` discards the pending change events, before the switchers' change listeners receive them.

**Checked on 2026-12-02**, with TiddlyWiki 5.4.1 in Chrome set to French and `fr-FR` installed: after `$:/_Startup/SetLanguage`, `$:/language` is `$:/languages/fr-FR` but the interface is still English; forcing `$tw.languageSwitcher.switchPlugins()` turns it French. The source of `startup.js` was unchanged on upstream `master` at that date (local clone updated to `36e5a481a`, 2026-12-01). A search of the issues ("StartupAction language", "browser language") found no report.

**The fix to propose.** Keep the current order, so that startup actions still get translated strings (month names of `<<now>>`, for example), and deliver the change events made by the startup actions to the listeners instead of discarding them: for example, dispatch the pending events synchronously just before `clearTiddlerEventQueue()`. Each switcher then switches only if its controller tiddler really changed. To check while writing it: that no other listener misbehaves on these events before the first render. Rejected: moving the startup actions back before the switchers (startup actions would see English strings again), or calling `switchPlugins()` unconditionally after them (a patch, not a fix).

**Steps.**

1. Search the upstream issues and pull requests again.
2. Open an issue describing the regression, with a minimal wiki: `fr-FR` installed and the `$:/_Startup/SetLanguage` action.
3. Write the fix on a branch of a fork of [TiddlyWiki5](https://github.com/TiddlyWiki/TiddlyWiki5), to be created, test it in a browser for both `$:/language` and `$:/theme`, then open the pull request.

**For Detect Language afterwards.** Keep it even once the fix is released: a startup action can only *write* `$:/language`, which is then saved with the wiki. Detect Language gives a default that is never saved and gives way to a manual choice.

## Publishing (CI)

- **`.github/workflows/site.yml`**: reusable workflow every plugin repository calls from its `.github/workflows/ci.yml`: lint (if any), `pnpm build` (plugin JSON + demo wiki in `docs/`), then publish `docs/` to that repository's GitHub Pages (`https://nikorion.github.io/<repo>/`).
- **`ci-plugins.cjs`**: rebuilds `TIDDLYWIKI_PLUGIN_PATH` on the CI runner: links the repository's own `src/<name>/`, clones the other nikorion plugins the wiki loads from GitHub. `plugins.json` maps each short name to its repository: add every new plugin there (it then also enters the plugin library).
- The nikorion plugin library lives in its own repository, [TW-Plugin-Library](https://github.com/nikorion/TW-Plugin-Library), which reads `plugins.json` and `ci-plugins.cjs` from here.

Details: `../guides/publication.md`.
