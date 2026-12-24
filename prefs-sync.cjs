#!/usr/bin/env node
"use strict";

// Shared interface preferences for every nikorion dev wiki.
//
// A preference (toolbar buttons shown, plugin settings…; the look comes from the theme) set through the UI of one dev wiki is
// written by TW's filesystem adapter to that wiki's wiki/tiddlers/system/. This
// module copies it, byte for byte, to the same file of every other dev wiki of the
// workspace, so all wikis (and their published demos) share one setting.
//
// Which tiddlers count as preferences: prefs.json (exact titles + title prefixes).
//
//   • live    — dev-hmr.cjs calls onChange() on each real content change of a file
//               under its own wiki/tiddlers/system/. The other wikis' running
//               dev servers then see the file change and push it to their browsers.
//               Termination: a copy that is already identical writes nothing, so the
//               echo events of the receiving wikis stop there.
//   • one-shot — `node prefs-sync.cjs` converges all wikis on the most recently
//               modified version of each preference; `--check` only reports.
//
// Deleting a preference file in one wiki deletes it in the others (back to the TW
// default everywhere).
//
// Files are matched by tiddler title, not by path: a wiki may keep a preference in a
// subfolder of system/ (config/, themes/… — retain-original-tiddler-path), and the
// copy is written over that wiki's own file wherever it lives. Only a wiki that does
// not have the tiddler yet gets it at the source's relative path.

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "prefs.json"), "utf8"));
const SYSTEM = path.join("wiki", "tiddlers", "system");

function wikis() {
  return fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !CONFIG.exclude.includes(e.name))
    .map((e) => e.name)
    .filter((name) => fs.existsSync(path.join(ROOT, name, SYSTEM)));
}

// Title and `modified` of a .tid file (header only), or null.
function header(abs) {
  let raw;
  try {
    raw = fs.readFileSync(abs, "utf8");
  } catch (err) {
    return null;
  }
  const head = raw.replace(/\r\n/g, "\n").split("\n\n")[0];
  const fields = {};
  for (const line of head.split("\n")) {
    const m = /^([^:]+):\s?(.*)$/.exec(line);
    if (m) fields[m[1].trim()] = m[2];
  }
  return fields.title ? { title: fields.title, modified: fields.modified || "" } : null;
}

function isPrefTitle(title) {
  return CONFIG.titles.includes(title) || CONFIG.prefixes.some((p) => title.startsWith(p));
}

// Windows paths: drive-letter and name case may differ between the two sources.
function samePath(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function sameBytes(a, b) {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch (err) {
    return false;
  }
}

// Wiki directory owning a file under <wiki>/wiki/tiddlers/system/ (any depth).
function ownerOf(abs) {
  const parts = path.resolve(abs).split(path.sep);
  const i = parts.map((p) => p.toLowerCase()).lastIndexOf("system");
  return parts.slice(0, i - 2).join(path.sep);
}

// Every preference .tid of a wiki's system/ folder, subfolders included:
// title → [absolute paths] (more than one = duplicate titles in that wiki).
function prefFiles(wikiDir) {
  const out = new Map();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.name.endsWith(".tid") && !/_\d+\.tid$/.test(e.name)) {
        const h = header(abs);
        if (!h || !isPrefTitle(h.title)) continue;
        if (!out.has(h.title)) out.set(h.title, []);
        out.get(h.title).push(abs);
      }
    }
  };
  const dir = path.join(wikiDir, SYSTEM);
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

// Where a preference goes in another wiki: over that wiki's own file for the title,
// else at the same path relative to system/ as the source.
function destFor(name, title, rel) {
  const own = prefFiles(path.join(ROOT, name)).get(title);
  return own ? own[0] : path.join(ROOT, name, SYSTEM, rel);
}

function copyToOthers(srcAbs, title, log) {
  const src = path.resolve(srcAbs);
  const own = ownerOf(src);
  const rel = path.relative(path.join(own, SYSTEM), src);
  let copied = 0;
  for (const name of wikis()) {
    if (samePath(path.join(ROOT, name), own)) continue;
    const dest = destFor(name, title, rel);
    if (sameBytes(src, dest)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    copied++;
    log(`[prefs] ${title} -> ${name}`);
  }
  return copied;
}

// Text of a .tid (headers ignored: timestamps alone are not a difference).
function bodyOf(abs) {
  const raw = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n");
  const i = raw.indexOf("\n\n");
  return i < 0 ? "" : raw.slice(i + 2);
}

// Preference files of this wiki (lower-cased absolute path → title), to propagate
// their deletion: a deleted file can no longer tell its title.
const known = new Map();
function scan(wikiDir) {
  for (const [title, files] of prefFiles(path.resolve(wikiDir, ".."))) {
    for (const f of files) known.set(f.toLowerCase(), title);
  }
}

// Called with the absolute path of a file whose content really changed (or that
// was deleted) under <wikiDir>/wiki/tiddlers/system/ (subfolders included).
function onChange(abs, log) {
  // A wiki listed in `exclude` neither gives nor receives preferences.
  const own = ownerOf(abs);
  if (CONFIG.exclude.includes(path.basename(own))) return;
  const base = path.basename(abs);
  if (!base.endsWith(".tid")) return;
  if (!fs.existsSync(abs)) {
    const title = known.get(path.resolve(abs).toLowerCase());
    if (!title) return;
    known.delete(path.resolve(abs).toLowerCase());
    for (const name of wikis()) {
      if (samePath(path.join(ROOT, name), own)) continue;
      for (const dest of prefFiles(path.join(ROOT, name)).get(title) || []) {
        fs.unlinkSync(dest);
        log(`[prefs] ${title} deleted in ${name}`);
      }
    }
    return;
  }
  const h = header(abs);
  if (!h || !isPrefTitle(h.title)) return;
  // A running dev server that did not know this file (we had just created it)
  // saves the preference again under a `_N` name — the adapter's title→file
  // collision. Fold it back onto the real file; the rename is a second change
  // event, which propagates it.
  const dup = /^(.*)_\d+\.tid$/.exec(base);
  if (dup && !known.has(path.resolve(abs).toLowerCase())) {
    const real = path.join(path.dirname(abs), dup[1] + ".tid");
    const hr = header(real);
    if (!hr || hr.title === h.title) {
      fs.renameSync(abs, real);
      log(`[prefs] ${base} folded onto ${dup[1]}.tid`);
      return;
    }
  }
  known.set(path.resolve(abs).toLowerCase(), h.title);
  copyToOthers(abs, h.title, log);
}

function init(wikiDir) {
  scan(wikiDir);
}

module.exports = { onChange, init };

// ── one-shot CLI ───────────────────────────────────────────────────────
if (require.main === module) {
  const checkOnly = process.argv.includes("--check");
  const all = wikis();
  const byTitle = new Map(); // title → [{wiki, abs, modified, body}]
  let dups = 0;
  for (const name of all) {
    const wikiSystem = path.join(ROOT, name, SYSTEM);
    for (const [title, files] of prefFiles(path.join(ROOT, name))) {
      // Two files for one title in a wiki: TW keeps only one, the other is dead
      // weight that drifts. Reported, never resolved automatically.
      if (files.length > 1) {
        dups++;
        console.log(`dup     ${title} in ${name}: ${files.map((f) => path.relative(wikiSystem, f)).join(" + ")}`);
      }
      if (!byTitle.has(title)) byTitle.set(title, []);
      for (const abs of files) byTitle.get(title).push({ wiki: name, abs, modified: header(abs).modified, body: bodyOf(abs) });
    }
  }
  let todo = 0;
  for (const [title, copies] of [...byTitle].sort()) {
    const newest = copies.slice().sort((a, b) => b.modified.localeCompare(a.modified))[0];
    const missing = all.filter((n) => !copies.some((c) => c.wiki === n));
    const differing = copies.filter((c) => c.body !== newest.body);
    if (!missing.length && !differing.length) continue;
    todo++;
    console.log(`${checkOnly ? "differs" : "sync   "} ${title} (from ${newest.wiki}) -> ${[...missing, ...differing.map((c) => c.wiki)].join(", ")}`);
    if (!checkOnly) {
      const rel = path.relative(path.join(ROOT, newest.wiki, SYSTEM), newest.abs);
      for (const n of missing) {
        const dest = path.join(ROOT, n, SYSTEM, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(newest.abs, dest);
      }
      for (const c of differing) fs.copyFileSync(newest.abs, c.abs);
    }
  }
  console.log(todo ? `${todo} preference(s) ${checkOnly ? "to sync" : "synced"}` : "all wikis agree");
  if (dups) console.log(`${dups} duplicate title(s): delete the extra file by hand`);
}
