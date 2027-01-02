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

A project can opt in with `"twDev": { "writeBack": "src/<name>" }` in its `package.json`, meaning: in that dev wiki, whatever is created or edited from the web interface is part of the plugin. `writeback.cjs` copies each tiddler the browser saves under `wiki/tiddlers/` into the plugin folder (updates the file that ships that title; a new title goes to a `.multids` that owns its prefix, else to a folder by kind: `overrides/` for a title someone else ships, `images/`, `styles/`, `palettes/`, `procedures/`, `ui/`, `config/`, `content/`; the table is at the top of `writeback.cjs`), then removes the saved file. A tiddler deleted in the browser deletes its source too (its file, its `.multids` line, or a file and its `.meta`): the `th-deleting-tiddler` hook of the session plugin posts its title to `dev-hmr.cjs` (`POST /delete`, accepted only from the dev wiki's page on this machine), since deleting a tiddler that only a plugin holds sends nothing to the TiddlyWiki server. Before that, the session plugin asks the same route for a dry run (`?dry=1`: the source, and its git state) and shows its own confirmation in place of the core's, naming the file or the line and what git can give back. Drafts, session state and the wiki's own files that existed at start are left alone. The wiki's `$:/config/SyncFilter` must let those titles through.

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
- `keep` lists titles that always stay in the wiki, even when a plugin ships them: in TW-Themes, the theme and palette chosen in the dev wiki.

## Translating the wikis' own content (Dev Lingo)

`src/dev-lingo/` is a small TiddlyWiki plugin, `$:/plugins/nikorion/dev-lingo`, that translates the tiddlers living in a dev or demo wiki's own `wiki/tiddlers/` (the Demo page, demo content, the author card): `<<dev-lingo "Domain/Key">>` resolves `$:/nikorion/language/<lang>/Domain/Key` for the current language, with `en-GB` as fallback. Unlike the session plugin (`plugin/`), it is a real plugin listed in each wiki's `tiddlywiki.info` (`"nikorion/dev-lingo"`), so the published demos ship it too. `plugins.json` maps it to this repository, so `pnpm dev` and the CI find it like any other plugin; the plugin library leaves it out. Its readme explains how to use it.

In [TW-Editor](https://github.com/nikorion/TW-Editor), `modules/editor.js` of this plugin shows the translated text in place of each call, with the title it comes from; the tiddler keeps its calls. When the wiki has a syncer (`pnpm dev`), these texts are read-only, or an edit would replace the call in the sources.

It also shows the library box (`library-box.tid`): above the first tiddler of `$:/DefaultTiddlers`, the nikorion plugin library to drag onto another wiki, with a link to its site. The tiddler dragged (`library.tid`) has the same title and `url` as the one that `page/build.cjs` of [TW-Plugin-Library](https://github.com/nikorion/TW-Plugin-Library) makes: change both together. A wiki with no plugin to install turns the box off with `no` in `$:/config/nikorion/dev-lingo/library-box` (TW-Font-Manager).

## Publishing (CI)

- **`.github/workflows/site.yml`**: reusable workflow every plugin repository calls from its `.github/workflows/ci.yml`: lint (if any), `pnpm build` (plugin JSON + demo wiki in `docs/`), then publish `docs/` to that repository's GitHub Pages (`https://nikorion.github.io/<repo>/`).
- **`ci-plugins.cjs`**: rebuilds `TIDDLYWIKI_PLUGIN_PATH` on the CI runner: links the repository's own `src/<name>/`, clones the other nikorion plugins the wiki loads from GitHub. `plugins.json` maps each short name to its repository: add every new plugin there (it then also enters the plugin library).
- The nikorion plugin library lives in its own repository, [TW-Plugin-Library](https://github.com/nikorion/TW-Plugin-Library), which reads `plugins.json` and `ci-plugins.cjs` from here.

Details: `../guides/publication.md`.
