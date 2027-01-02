"use strict";

// Write-back: whatever the browser of the dev wiki saves under wiki/tiddlers/ is folded
// back into the plugin sources, then the saved file is removed so the plugin's own
// shadow tiddler takes over. In such a project the plugin is the content: everything
// created or edited through the web interface is considered part of it.
//
// Enabled per project by "twDev": { "writeBack": "src/<name>" } in package.json
// (see TW-Themes). dev-hmr.cjs calls onFile() on every real content change under
// wiki/tiddlers/.
//
// Several plugins in one project (TW-Themes: one theme per src/<name>/): "dirs" may hold
// "src/*", every src/<name>/ with a plugin.info, read again at each save so a new theme
// folder counts at once. A new tiddler then goes to the plugin whose title prefixes its
// own ($:/themes/nikorion/kern/… → src/kern/), else to the active theme ($:/theme, as
// saved in wiki/tiddlers/), else to "default". Only the shadows of the active theme and of
// the themes it stands on ("dependents": Folio, Gamut and Kern stand on Vanilla) exist in the
// browser, so the other themes are ignored when a title is looked up: a title two themes
// ship (the same Vanilla setting) goes to the active one, a title only its base ships goes
// back to that base, and a title only an inactive theme ships is new for the active one. An HMR echo of the
// source an edit goes to, or of an ordinary plugin, is recognised and dropped.
//
// Where a saved tiddler goes, by title:
//   • already shipped by the plugin:
//       .tid file     → body replaced, `modified` refreshed, other fields kept
//       .multids line → `key: value` replaced (a multi-line value moves to its own
//                       overrides/<slug>.tid and the line is dropped)
//       file + .meta, or a .js module with its header comment
//                     → content of the file replaced (a module: the wiki then reboots)
//   • new, under a prefix a .multids of the plugin owns (a new Vanilla setting)
//       → one line appended to that file
//   • new otherwise, first match wins (see folderFor):
//       binary (image, font…)                                   → images/<file> + .meta
//       override: a title someone else ships (core, Vanilla, a
//         third-party plugin of the wiki), or under $:/core/,
//         $:/language/, $:/palettes/, $:/plugins/ or a theme
//         outside $:/themes/nikorion/                            → overrides/<slug>.tid
//       image as text (SVG)                                     → images/<slug>.tid
//       stylesheet (type text/css or tag $:/tags/Stylesheet)   → styles/<slug>.tid
//       palette (tag $:/tags/Palette)                           → palettes/<slug>.tid
//       procedures (tag $:/tags/Global or $:/tags/Macro)        → procedures/<slug>.tid
//       interface piece (any other $:/tags/… tag)               → ui/<slug>.tid
//       setting ($:/config/…)                                   → config/<slug>.tid
//       anything else                                           → content/<slug>.tid
//     The server cannot see the shadow tiddlers of the browser: "someone else ships" is
//     read from disk (TiddlyWiki's core and Vanilla, the plugin files of wiki/tiddlers/).
//
// Ordinary plugins ("plugins" in package.json, folders):
// their sources are searched like those of "dirs", and their own titles
// ($:/plugins/nikorion/<name>/…) are taken too, which are left alone otherwise. The wiki's
// $:/config/SyncFilter must let them through, never the title of the plugin itself.
//
// A tiddler deleted in the browser deletes its source too (onDelete, called by dev-hmr.cjs on
// POST /delete, sent by the th-deleting-tiddler hook of plugin/hmr.js).
//
// Never taken: drafts, session/state tiddlers and the texts of dev-lingo (see TRANSIENT), and the tiddlers that were
// already files of wiki/tiddlers/ when the server started — the wiki's own content
// (Demo, titles, settings of the dev wiki…), whose edits stay in the wiki.
//
// Loop safety: a saved file whose content equals the source writes nothing; it is only
// removed. HMR pushing a source change back to the browser, which re-saves it, ends there.

const fs = require("fs");
const path = require("path");

const norm = (s) => s.replace(/\r\n/g, "\n");

const TRANSIENT = [
  /^Draft of '/,
  /^\$:\/(StoryList|HistoryList|Import|isEncrypted|language|status\/|state\/|temp\/|boot\/)/,
  // The texts of dev-lingo: the SyncFilter never lets the browser save them, so such a file was written by
  // hand in wiki/tiddlers/language/. A new one ended up in the active theme (seen 2027-01-02 in TW-Themes).
  /^\$:\/nikorion\/language\//,
];
const OUR_PLUGINS = "$:/plugins/nikorion/"; // taken for the "plugins" of package.json only

function parseFields(block) {
  const fields = {};
  for (const line of block.split("\n")) {
    const m = /^([^:]+):\s?(.*)$/.exec(line);
    if (m) fields[m[1].trim()] = m[2];
  }
  return fields;
}

function splitTid(raw) {
  const text = norm(raw);
  const i = text.indexOf("\n\n");
  return i < 0
    ? { head: text, body: "" }
    : { head: text.slice(0, i), body: text.slice(i + 2) };
}

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// Title in the header comment of a JS module, "" if none.
function moduleTitle(file) {
  const m = /^\/\*\\(?:\r?\n)((?:^[^\r\n]*(?:\r?\n))+?)(^\\\*\/$(?:\r?\n)?)/m.exec(fs.readFileSync(file, "utf8"));
  return (m && parseFields(norm(m[1])).title) || "";
}

// title → [{ kind: "tid"|"multids"|"file", file, dir, key? }, …] for every tiddler the plugins
// ship, one entry per plugin folder that ships it (two themes may override the same
// Vanilla setting), plus the prefixes owned by their .multids files.
function buildIndex(pluginDirs) {
  const titles = new Map();
  const prefixes = []; // { prefix, file, dir }
  const add = (title, hit) => {
    const hits = (titles.get(title) || []).filter((h) => h.dir !== hit.dir);
    titles.set(title, hits.concat(hit));
  };
  // Every folder counts, language/ included: its readmes and lingo strings are shipped
  // titles like any other. Skipping it made their HMR echo look new, and each one was
  // written to overrides/ as a duplicate of its source (seen 2026-12-02, TW-Folio).
  for (const dir of pluginDirs) {
    for (const file of walk(dir, [])) {
      if (file.endsWith(".tid")) {
        const { head } = splitTid(fs.readFileSync(file, "utf8"));
        const f = parseFields(head);
        if (f.title) add(f.title, { kind: "tid", file, dir });
      } else if (file.endsWith(".multids")) {
        const { head, body } = splitTid(fs.readFileSync(file, "utf8"));
        const prefix = parseFields(head).title || "";
        if (prefix) prefixes.push({ prefix, file, dir });
        for (const line of body.split("\n")) {
          const m = /^([^:]+):/.exec(line);
          if (m) add(prefix + m[1].trim(), { kind: "multids", file, dir, key: m[1].trim() });
        }
      } else if (file.endsWith(".meta")) {
        const base = file.slice(0, -5);
        const title = parseFields(splitTid(fs.readFileSync(file, "utf8")).head).title;
        if (title && fs.existsSync(base)) add(title, { kind: "file", file: base, dir });
      } else if (file.endsWith(".js") && !fs.existsSync(file + ".meta")) {
        const title = moduleTitle(file);
        if (title) add(title, { kind: "file", file, dir });
      }
    }
  }
  return { titles, prefixes };
}

// Whether a saved tiddler holds exactly what a shipped source holds (an HMR echo).
function sameAsSource(hit, text) {
  const value = text.replace(/\n+$/, "");
  if (hit.kind === "tid") {
    return splitTid(fs.readFileSync(hit.file, "utf8")).body.replace(/\n+$/, "") === value;
  }
  if (hit.kind === "file") return norm(fs.readFileSync(hit.file, "utf8")).replace(/\n+$/, "") === value;
  return norm(fs.readFileSync(hit.file, "utf8")).split("\n").includes(`${hit.key}: ${value}`);
}

// Titles of every tiddler file under dir (.tid, or a .meta sidecar).
function titlesOf(dir) {
  const out = new Set();
  for (const file of walk(dir, [])) {
    if (!/\.(tid|meta)$/.test(file)) continue;
    const { head } = splitTid(fs.readFileSync(file, "utf8"));
    const t = parseFields(head).title;
    if (t) out.add(t);
  }
  return out;
}

// The tiddler a saved file represents, and the file(s) to delete once applied.
function readSaved(abs) {
  if (abs.endsWith(".tid")) {
    const { head, body } = splitTid(fs.readFileSync(abs, "utf8"));
    const fields = parseFields(head);
    return fields.title ? { fields, text: body, files: [abs], binary: null } : null;
  }
  const meta = abs.endsWith(".meta") ? abs : abs + ".meta";
  const base = abs.endsWith(".meta") ? abs.slice(0, -5) : abs;
  if (!fs.existsSync(meta) || !fs.existsSync(base)) return null; // wait for its pair
  const fields = parseFields(norm(fs.readFileSync(meta, "utf8")));
  if (!fields.title) return null;
  const type = fields.type || "";
  // application/x-tiddler-dictionary (palettes) and the other x-tiddler types are text too.
  const isText = type === "" || /^text\//.test(type) || /(json|xml|javascript|x-tiddler)/.test(type);
  return {
    fields,
    text: isText ? norm(fs.readFileSync(base, "utf8")) : null,
    files: [base, meta],
    binary: isText ? null : { base, meta },
  };
}

function slugOf(title) {
  return (
    title
      .replace(/^\$:\//, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "tiddler"
  );
}

function serialise(fields, text) {
  const skip = new Set(["text", "bag", "revision", "_canonical_uri"]);
  const keys = Object.keys(fields).filter((k) => !skip.has(k) && k !== "title");
  const lines = keys.map((k) => `${k}: ${fields[k]}`);
  lines.push(`title: ${fields.title}`);
  // No final newline: TiddlyWiki keeps it in the text ("codemirror-6\n" is not a valid editor name).
  return lines.join("\n") + "\n\n" + text.replace(/\n+$/, "");
}

// The plugin a source folder holds (its plugin.info): { dir, title, theme, dependents }, title "" if none.
function pluginOf(dir) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(dir, "plugin.info"), "utf8"));
    return { dir, title: info.title || "", theme: info["plugin-type"] === "theme", dependents: String(info.dependents || "").split(/\s+/) };
  } catch {
    return { dir, title: "", theme: false, dependents: [] };
  }
}

// Titles shipped by others, read once from disk: TiddlyWiki's core and the Vanilla theme of the
// installed tiddlywiki package, and every plugin file (.json with a "tiddlers" text) of the wiki.
function foreignTitles(projectDir, wikiDir) {
  const out = new Set();
  const fromDir = (dir) => {
    for (const file of walk(dir, [])) {
      if (file.endsWith(".tid") || file.endsWith(".meta")) {
        const t = parseFields(splitTid(fs.readFileSync(file, "utf8")).head).title;
        if (t) out.add(t);
      } else if (file.endsWith(".multids")) {
        const { head, body } = splitTid(fs.readFileSync(file, "utf8"));
        const prefix = parseFields(head).title || "";
        for (const line of body.split("\n")) {
          const m = /^([^:]+):/.exec(line);
          if (m && prefix) out.add(prefix + m[1].trim());
        }
      }
    }
  };
  try {
    const tw = path.dirname(require.resolve("tiddlywiki/package.json", { paths: [projectDir] }));
    fromDir(path.join(tw, "core"));
    fromDir(path.join(tw, "themes", "tiddlywiki", "vanilla"));
  } catch {
    // no local tiddlywiki: the prefixes of FOREIGN_PREFIXES still apply
  }
  for (const file of walk(wikiDir, [])) {
    if (!file.endsWith(".json")) continue;
    try {
      const outer = JSON.parse(fs.readFileSync(file, "utf8"));
      // a tiddler (or an array of them) whose text is the plugin, or the plugin text itself
      // (a .json with a .meta sidecar)
      for (const t of Array.isArray(outer) ? outer : [outer]) {
        const inner = t && (t.tiddlers ? t : typeof t.text === "string" && JSON.parse(t.text));
        if (inner && inner.tiddlers) for (const k of Object.keys(inner.tiddlers)) out.add(k);
      }
    } catch {
      // not a plugin file
    }
  }
  return out;
}

const FOREIGN_PREFIXES = ["$:/core/", "$:/language/", "$:/palettes/", "$:/plugins/"];
const hasTag = (fields, tag) => ` ${fields.tags || ""} `.includes(` ${tag} `) || (fields.tags || "").includes(`[[${tag}]]`);

// Folder of a plugin that receives a new tiddler (see the table at the top of this file).
function folderFor(fields, foreign, binary) {
  const title = fields.title;
  const type = fields.type || "";
  if (binary) return "images";
  if (
    foreign.has(title) ||
    FOREIGN_PREFIXES.some((p) => title.startsWith(p)) ||
    (title.startsWith("$:/themes/") && !title.startsWith("$:/themes/nikorion/"))
  )
    return "overrides";
  if (type.startsWith("image/")) return "images";
  if (type === "text/css" || hasTag(fields, "$:/tags/Stylesheet")) return "styles";
  if (hasTag(fields, "$:/tags/Palette")) return "palettes";
  if (hasTag(fields, "$:/tags/Global") || hasTag(fields, "$:/tags/Macro")) return "procedures";
  if (/(^|\s|\[\[)\$:\/tags\//.test(fields.tags || "")) return "ui";
  if (title.startsWith("$:/config/")) return "config";
  return "content";
}

// `config` is the "writeBack" value of package.json: a folder, or
// { "dirs": [folders searched for the shipped titles, "src/*" = every src/<name>/ with a
//            plugin.info], "default": folder for new ones,
//   "exclude": [folders left out of "dirs": third-party copies, never edited],
//   "createNew": false to leave titles unknown to those folders in the wiki,
//   "keep": [titles that always stay in the wiki, even when a plugin ships them],
//   "plugins": [folders of ordinary plugins whose own titles are taken too] }.
function create(projectDir, config, log) {
  const cfg = typeof config === "string" ? { dirs: [config], default: config } : config;
  const keep = new Set(cfg.keep || []);
  const pluginDirs = (cfg.plugins || []).map((d) => path.resolve(projectDir, d));
  for (const d of pluginDirs) if (!pluginOf(d).title) log(`[writeback] ${d}: no plugin there, skipped`);
  const wikiDir = path.resolve(projectDir, "wiki", "tiddlers");
  const inWiki = (abs) => path.resolve(abs).toLowerCase().startsWith(wikiDir.toLowerCase() + path.sep);
  // The wiki's own content: files that exist before anything is saved.
  const owned = titlesOf(wikiDir);
  let foreign = null; // read on the first new tiddler
  const foreignSet = () => foreign || (foreign = foreignTitles(projectDir, wikiDir));

  // Never folded back: drafts, states, and the titles of the plugins not named in "plugins".
  const isTransient = (title) =>
    TRANSIENT.some((r) => r.test(title)) ||
    (title.startsWith(OUR_PLUGINS) && !pluginDirs.map(pluginOf).some((p) => p.title && title.startsWith(p.title + "/")));

  function sourceDirs() {
    const dirs = cfg.dirs.flatMap((d) => {
      if (!d.endsWith("/*")) return [path.resolve(projectDir, d)];
      const root = path.resolve(projectDir, d.slice(0, -2));
      if (!fs.existsSync(root)) return [];
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, "plugin.info")))
        .map((e) => path.join(root, e.name));
    });
    const excluded = new Set((cfg.exclude || []).map((d) => path.resolve(projectDir, d)));
    return [...new Set([...dirs.filter((d) => !excluded.has(d)), ...pluginDirs.filter((d) => pluginOf(d).title)])];
  }

  // Text of a tiddler saved in the wiki folder ("" if none).
  function wikiText(title) {
    for (const file of walk(wikiDir, [])) {
      if (!file.endsWith(".tid")) continue;
      const { head, body } = splitTid(fs.readFileSync(file, "utf8"));
      if (parseFields(head).title === title) return body.trim();
    }
    return "";
  }

  // The plugins of the source folders, and the theme the dev wiki shows: $:/theme as saved
  // in the wiki, else the theme of the "default" folder. Only the shadows of the active theme
  // and of its base exist in the browser, so with several themes an edit belongs to one of them.
  function context(dirs) {
    const plugins = dirs.map(pluginOf).filter((x) => x.title);
    const themes = plugins.filter((x) => x.theme);
    let active = null;
    if (themes.length > 1) {
      const chosen = wikiText("$:/theme");
      const byDefault = path.resolve(projectDir, cfg.default || "");
      active = themes.find((x) => x.title === chosen) || themes.find((x) => x.dir === byDefault) || null;
    }
    // A folder is loaded unless it is a theme that is neither the active one nor one it stands on.
    const loaded = (dir) => {
      const p = plugins.find((x) => x.dir === dir);
      return !active || !p || !p.theme || p.dir === active.dir || active.dependents.includes(p.title);
    };
    return { plugins, active, loaded };
  }

  // Folder that receives a NEW tiddler.
  function targetDir(title, dirs, ctx) {
    const byPrefix = ctx.plugins
      .filter((x) => title.startsWith(x.title + "/"))
      .sort((a, b) => b.title.length - a.title.length)[0];
    if (byPrefix) return byPrefix.dir;
    if (ctx.active) return ctx.active.dir;
    if (ctx.plugins.length > 1) {
      const active = ctx.plugins.find((x) => x.title === wikiText("$:/theme"));
      if (active) return active.dir;
    }
    return path.resolve(projectDir, cfg.default || dirs[0]);
  }

  // Among the sources that ship a title, the one an edit goes to: the plugin whose own
  // prefix the title has (even an inactive theme: its titles are its own), else the
  // active theme, else another loaded plugin (the base of the active theme).
  // A title shipped only by inactive themes (a Vanilla setting Folio overrides, edited
  // while Kern is active) counts as new: it goes to the active theme.
  function pickHit(hits, title, ctx) {
    const shown = hits.filter((h) => ctx.loaded(h.dir));
    const own = hits.find((h) => {
      const p = ctx.plugins.find((x) => x.dir === h.dir);
      return p && title.startsWith(p.title + "/");
    });
    return own || (ctx.active && shown.find((h) => h.dir === ctx.active.dir)) || shown[0] || null;
  }

  function uniquePath(dir, name, ext) {
    fs.mkdirSync(dir, { recursive: true });
    let p = path.join(dir, name + ext);
    for (let n = 2; fs.existsSync(p); n++) p = path.join(dir, `${name}-${n}${ext}`);
    return p;
  }

  function createNew(saved, index, pluginDir, ctx) {
    const { title } = saved.fields;
    if (saved.binary) {
      const dest = uniquePath(path.join(pluginDir, "images"), path.basename(saved.binary.base), "");
      fs.copyFileSync(saved.binary.base, dest);
      fs.copyFileSync(saved.binary.meta, dest + ".meta");
      return path.relative(projectDir, dest);
    }
    const value = saved.text.replace(/\n+$/, "");
    // A .multids of the receiving plugin first, else of another loaded plugin.
    const owner = index.prefixes
      .filter((x) => title.startsWith(x.prefix) && ctx.loaded(x.dir))
      .sort((a, b) => (b.dir === pluginDir) - (a.dir === pluginDir) || b.prefix.length - a.prefix.length)[0];
    if (owner && !value.includes("\n")) {
      const key = title.slice(owner.prefix.length);
      const lines = norm(fs.readFileSync(owner.file, "utf8")).split("\n");
      while (lines.length && lines[lines.length - 1] === "") lines.pop();
      lines.push(`${key}: ${value}`, "");
      fs.writeFileSync(owner.file, lines.join("\n"));
      return path.relative(projectDir, owner.file);
    }
    const dir = path.join(pluginDir, folderFor(saved.fields, foreignSet(), false));
    const file = uniquePath(dir, slugOf(title), ".tid");
    fs.writeFileSync(file, serialise(saved.fields, saved.text));
    return path.relative(projectDir, file);
  }

  function apply(saved, index, dirs) {
    const { title } = saved.fields;
    const ctx = context(dirs);
    const hits = index.titles.get(title) || [];
    if (saved.binary) {
      const shipped = hits.filter((h) => h.kind === "file");
      if (!hits.length) return createNew(saved, index, targetDir(title, dirs, ctx), ctx);
      const bytes = fs.readFileSync(saved.binary.base);
      if (!shipped.length || shipped.some((h) => fs.readFileSync(h.file).equals(bytes))) return "same";
      const to = pickHit(shipped, title, ctx);
      if (!to) return createNew(saved, index, targetDir(title, dirs, ctx), ctx);
      fs.writeFileSync(to.file, bytes);
      return path.relative(projectDir, to.file);
    }
    const hit = pickHit(hits, title, ctx);
    // Nothing to write when the source this edit goes to already says so, nor for an HMR echo of an
    // ordinary plugin, pushed tiddler by tiddler. Another theme that says the same is no echo (themes
    // are pushed whole): the edit was dropped and lost at the next start (seen 2026-12-30 in TW-Themes:
    // sticky titles turned on under Folio, already on in Kern, which was not active).
    const isTheme = (h) => ctx.plugins.some((x) => x.dir === h.dir && x.theme);
    if (hits.some((h) => (h === hit || !isTheme(h)) && sameAsSource(h, saved.text))) return "same";
    if (!hit) {
      const owned = index.prefixes.some((x) => title.startsWith(x.prefix) && ctx.loaded(x.dir));
      if (cfg.createNew === false && !owned) return null; // unknown title: stays in the wiki
      return createNew(saved, index, targetDir(title, dirs, ctx), ctx);
    }
    const pluginDir = hit.dir;
    if (hit.kind === "tid") {
      const { head } = splitTid(fs.readFileSync(hit.file, "utf8"));
      const lines = head.split("\n");
      const modified = saved.fields.modified;
      if (modified) {
        const i = lines.findIndex((l) => /^modified:/.test(l));
        if (i >= 0) lines[i] = "modified: " + modified;
        else lines.push("modified: " + modified);
      }
      fs.writeFileSync(hit.file, lines.join("\n") + "\n\n" + saved.text.replace(/\n+$/, ""));
      return path.relative(projectDir, hit.file);
    }
    if (hit.kind === "file") {
      const end = /\n*$/.exec(norm(fs.readFileSync(hit.file, "utf8")))[0]; // kept as it was
      fs.writeFileSync(hit.file, saved.text.replace(/\n+$/, "") + end);
      return path.relative(projectDir, hit.file);
    }
    // a line of a .multids file
    const value = saved.text.replace(/\n+$/, "");
    const lines = norm(fs.readFileSync(hit.file, "utf8")).split("\n");
    const i = lines.findIndex((l) => l.startsWith(hit.key + ":"));
    if (value.includes("\n")) {
      // does not fit on one line: give it its own file and drop the line
      if (i >= 0) lines.splice(i, 1);
      fs.writeFileSync(hit.file, lines.join("\n"));
      const file = uniquePath(path.join(pluginDir, folderFor(saved.fields, foreignSet(), false)), slugOf(title), ".tid");
      fs.writeFileSync(file, serialise(saved.fields, saved.text));
      return path.relative(projectDir, file);
    }
    if (i >= 0 && lines[i] === `${hit.key}: ${value}`) return "same";
    if (i >= 0) lines[i] = `${hit.key}: ${value}`;
    else {
      while (lines.length && lines[lines.length - 1] === "") lines.pop();
      lines.push(`${hit.key}: ${value}`, "");
    }
    fs.writeFileSync(hit.file, lines.join("\n"));
    return path.relative(projectDir, hit.file);
  }

  return {
    // Returns true when the saved file was folded back into the plugin.
    onFile(abs) {
      if (!inWiki(abs) || !fs.existsSync(abs)) return false;
      if (!/\.(tid|meta)$/.test(abs) && !fs.existsSync(abs + ".meta")) return false;
      const saved = readSaved(abs);
      if (!saved) return false;
      const { title } = saved.fields;
      if (saved.fields["draft.of"] || isTransient(title)) return false;
      if (owned.has(title) || keep.has(title)) return false; // the wiki's own content stays in the wiki
      const dirs = sourceDirs();
      const index = buildIndex(dirs);
      let target;
      try {
        target = apply(saved, index, dirs);
      } catch (err) {
        log(`[writeback] ${title}: ${err.message} — kept in the wiki`);
        return false;
      }
      if (target === null) return false; // not ours: the saved file stays in the wiki
      for (const f of saved.files) fs.rmSync(f, { force: true });
      if (target !== "same") log(`[writeback] ${title} → ${target}`);
      return true;
    },

    // A tiddler deleted in the browser (dev-hmr.cjs, POST /delete, sent by the th-deleting-tiddler
    // hook of plugin/hmr.js): its source is deleted too, as an edit is written back. Without this,
    // a tiddler the write-back had folded into the plugin came back as a shadow (seen 2026-12-12 in
    // TW-Themes: a test tiddler deleted in the UI stayed in src/<theme>/content/). The browser never
    // tells the server: deleting a tiddler that is only a shadow changes nothing in its store.
    // The source is the one an edit of that title would go to (pickHit): a .tid file, a line of a
    // .multids, or a file with a .meta sidecar (never a JS module). Not for the wiki's own content,
    // drafts, states or the kept titles.
    // Returns { file (relative), key (the .multids line) or "", files (absolute, to remove) }, or
    // null; with dry, only says what it would do (the confirmation of plugin/hmr.js shows it).
    onDelete(title, dry) {
      if (typeof title !== "string" || !title) return null;
      if (isTransient(title) || owned.has(title) || keep.has(title)) return null;
      const dirs = sourceDirs();
      const ctx = context(dirs);
      const hit = pickHit(buildIndex(dirs).titles.get(title) || [], title, ctx);
      if (!hit || (hit.kind === "file" && hit.file.endsWith(".js"))) return null;
      const target = {
        file: hit.file,
        key: hit.kind === "multids" ? hit.key : "",
        files: { tid: [hit.file], file: [hit.file, hit.file + ".meta"], multids: [] }[hit.kind],
      };
      const rel = path.relative(projectDir, target.file);
      if (dry) return { file: rel, key: target.key };
      if (target.key) {
        const lines = norm(fs.readFileSync(target.file, "utf8")).split("\n");
        const i = lines.findIndex((l) => l.startsWith(target.key + ":"));
        if (i < 0) return null;
        lines.splice(i, 1);
        fs.writeFileSync(target.file, lines.join("\n"));
        log(`[writeback] ${title} deleted → line "${target.key}" removed from ${rel}`);
      } else {
        for (const f of target.files) fs.rmSync(f, { force: true });
        log(`[writeback] ${title} deleted → ${rel} removed`);
      }
      return { file: rel, key: target.key };
    },
  };
}

module.exports = { create };
