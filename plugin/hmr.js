(function () {
"use strict";
exports.name = "dev-hmr";
exports.platforms = ["browser"];
exports.after = ["startup"];
exports.synchronous = true;
// Fields that differ between a browser edit and its source file without being content
var META = ["created", "modified", "creator", "modifier", "revision", "bag"];

// A real tiddler identical to a shadow of the new plugin (same fields, metadata aside)
function sameAsShadow(real, fields) {
  if (!fields) return false;
  var k;
  for (k in fields) {
    if (k === "title" || META.indexOf(k) !== -1) continue;
    if (real.getFieldString(k) !== String(fields[k])) return false;
  }
  for (k in real.fields) {
    if (k in fields || META.indexOf(k) !== -1) continue;
    if (k === "type" && real.fields.type === "text/vnd.tiddlywiki") continue;
    return false;
  }
  return true;
}

// A theme pushed as a whole plugin (see tw-dev/dev-hmr.cjs, "Themes"): replace the plugin
// tiddler, have the theme manager register the themes again (its shadows change in place,
// only while it is active), release the real tiddlers identical to their new shadow, and
// refresh what depends on the shadows that changed.
function applyTheme(fields, release) {
  var title = fields.title, before = {}, after;
  try { before = JSON.parse($tw.wiki.getTiddlerText(title) || "{}").tiddlers || {}; } catch (e) {}
  $tw.wiki.addTiddler(new $tw.Tiddler(fields));
  after = JSON.parse(fields.text).tiddlers;
  $tw.themeManager.switchPlugins();
  var released = 0;
  release.forEach(function (t) {
    if ($tw.wiki.tiddlerExists(t) && sameAsShadow($tw.wiki.getTiddler(t), after[t])) {
      $tw.wiki.deleteTiddler(t);
      released++;
    }
  });
  // Only titles without a real tiddler: a real one masks its shadow, so nothing changes for it,
  // and an event would make the syncer save it again (the wiki's own $:/palette, for instance).
  Object.keys(before).concat(Object.keys(after)).forEach(function (t) {
    if (!$tw.wiki.tiddlerExists(t)) $tw.wiki.enqueueTiddlerEvent(t, !(t in after), true);
  });
  console.log("[hmr] theme " + title + " replaced" + (released ? ", " + released + " real tiddler(s) released" : ""));
}

exports.startup = function () {
  // Paired with tw-dev/dev-hmr.cjs. Receives content-tiddler pushes and reload
  // signals over SSE. The port is chosen by tw-dev/dev.cjs and published via
  // $:/config/dev/hmr-port, a tiddler of this same session plugin.
  var port = $tw.wiki.getTiddlerText("$:/config/dev/hmr-port", "35730").trim();
  var source = new EventSource("http://localhost:" + port + "/hmr");
  // Several dev wikis can be open at once: obey a stream only after its hello names this wiki's own
  // server port - never another wiki's pushes (they would be saved to this wiki's disk by the syncer).
  var accepted = false;
  // Write-back wikis (TW-Themes): a tiddler deleted in this tab deletes its source too
  // (dev-hmr.cjs, POST /delete; writeback.cjs, onDelete), otherwise a tiddler written back into a
  // plugin would come back as its shadow. Deleting a shadow-only tiddler sends nothing to the TW
  // server, hence this direct request. Only once the stream has named this wiki and said it writes
  // back (hello): never another dev wiki's server. Body in text/plain: a simple request, no CORS
  // preflight.
  var writeBack = false;
  function askDelete(title, dry) {
    return fetch("http://localhost:" + port + "/delete" + (dry ? "?dry=1" : ""), {
      method: "POST", headers: { "Content-Type": "text/plain" }, body: title
    }).then(function (res) { return res.ok ? res.json() : { file: "" }; });
  }
  // The deletion itself, once confirmed: the navigator calls this hook for the tiddler and for the
  // original of a draft, shadows included.
  $tw.hooks.addHook("th-deleting-tiddler", function (tiddler) {
    var title = tiddler && tiddler.fields.title;
    if (accepted && writeBack && title && !tiddler.fields["draft.of"]) {
      askDelete(title, false).then(function (answer) {
        if (answer.file) console.log("[hmr] " + title + ": source deleted, " + answer.file);
      }).catch(function () {});
    }
    return tiddler;
  });
  // The confirmation says so beforehand (request of the user, 2026-12-12): the navigator's own
  // "Do you wish to delete…?" does not tell that a source file goes too. Before a deletion, ask the
  // server which source would go (dry run); if one would, show this confirmation instead of the
  // core's (the navigator is then given a confirm that answers yes), else leave the core's.
  // The navigator calls its handlers by name at each event (widget.js, dispatchEvent), so the
  // prototype method replaced here serves the navigators already rendered too.
  var lang = /fr/.test($tw.wiki.getTiddlerText("$:/language", "")) ? "fr" : "en";
  var TEXT = {
    fr: {
      ask: "Supprimer le tiddler « $1 » ?",
      file: "Pendant pnpm dev, ce wiki renvoie les modifications directement dans les sources du thème actif (s’il fait partie de ceux que le wiki peut modifier) donc, pour que la suppression soit effective, la source de « $1 » : $2 va aussi être supprimée.",
      line: "Pendant pnpm dev, ce wiki renvoie les modifications directement dans les sources du thème actif (s’il fait partie de ceux que le wiki peut modifier) donc, pour que la suppression soit effective, la source de « $1 » : la ligne « $3 » de $2 va aussi être supprimée.",
      clean: "Récupérable avec git : git restore $1",
      modified: "Ce fichier a des modifications non commitées : git restore ne rendrait que sa dernière version commitée.",
      untracked: "Ce fichier n’a jamais été commité : il sera perdu définitivement.",
      unknown: "État git inconnu : vérifiez avant de confirmer."
    },
    en: {
      ask: "Delete the tiddler \"$1\"?",
      file: "While pnpm dev runs, this wiki writes edits straight back into the sources of the active theme (if it is one the wiki can modify), so for the deletion to take effect, the source of \"$1\": $2 will be deleted too.",
      line: "While pnpm dev runs, this wiki writes edits straight back into the sources of the active theme (if it is one the wiki can modify), so for the deletion to take effect, the source of \"$1\": the line \"$3\" of $2 will be deleted too.",
      clean: "Can be recovered with git: git restore $1",
      modified: "This file has uncommitted changes: git restore would only give back its last committed version.",
      untracked: "This file was never committed: it will be lost for good.",
      unknown: "Unknown git state: check before confirming."
    }
  }[lang];
  function say(s, a, b, c) { return s.split("$1").join(a).split("$2").join(b || "").split("$3").join(c || ""); }
  // "Reset" in the palette editor of nikorion Theme Base (parameter nk-reset) deletes the edited copy so
  // that the shadow shows again. Here the edit is already in the source, and the deletion took the whole
  // source away (seen 2027-01-02: folio-dark.tid lost). So the fields of the shadow, the palette as it was
  // when the page was opened, are saved as an edit: the write-back puts them into the source.
  function resetToShadow(wiki, title) {
    var plugin = wiki.getShadowSource(title), info = plugin && wiki.getPluginInfo(plugin),
      fields = info && info.tiddlers[title];
    if (!fields || !wiki.tiddlerExists(title)) return false;
    wiki.addTiddler(new $tw.Tiddler(fields, { title: title }, wiki.getModificationFields()));
    return true;
  }
  var Navigator = require("$:/core/modules/widgets/navigator.js").navigator;
  var coreDelete = Navigator.prototype.handleDeleteTiddlerEvent;
  Navigator.prototype.handleDeleteTiddlerEvent = function (event) {
    var self = this;
    if (!accepted || !writeBack || event.nkSourceConfirmed) return coreDelete.call(this, event);
    var title = event.param || event.tiddlerTitle;
    if (event.paramObject && event.paramObject["nk-reset"] && resetToShadow(this.wiki, title)) return false;
    var tiddler = this.wiki.getTiddler(title),
      target = tiddler && tiddler.fields["draft.of"] ? tiddler.fields["draft.of"] : title;
    askDelete(target, true).then(function (answer) {
      if (!answer.file) return coreDelete.call(self, event);
      // Wording of the user (2026-12-12): the question, why the source goes, what git can give back.
      var lines = [say(TEXT.ask, target), "",
        answer.key ? say(TEXT.line, target, answer.file, answer.key) : say(TEXT.file, target, answer.file), "",
        say(TEXT[answer.git] || TEXT.unknown, answer.file)];
      if (!window.confirm(lines.join("\n"))) return;
      coreDelete.call(self, $tw.utils.extend({}, event, {
        nkSourceConfirmed: true,
        event: { view: { confirm: function () { return true; } } }
      }));
    }).catch(function () { coreDelete.call(self, event); });
    return false;
  };
  source.onmessage = function (event) {
    var msg;
    try { msg = JSON.parse(event.data); } catch (e) { return; }
    if (msg.type === "hello") {
      accepted = String(msg.port) === String(window.location.port);
      writeBack = !!msg.writeBack;
      if (!accepted) console.warn("[hmr] ignoring the stream of the dev wiki on port " + msg.port);
      return;
    }
    if (!accepted) return;
    if (msg.type === "reload") {
      window.location.reload();
    } else if (msg.type === "plugin" && msg.tiddler) {
      applyTheme(msg.tiddler, msg.release || []);
    } else if (msg.type === "tiddlers" && msg.tiddlers) {
      // A real tiddler of the same title overrides the plugin's shadow and
      // re-renders reactively — in memory only: $:/config/SyncFilter (overridden
      // in this wiki) keeps the plugin prefix out of the tiddlyweb sync, so
      // nothing is persisted to disk or to the server store.
      msg.tiddlers.forEach(function (fields) {
        $tw.wiki.addTiddler(new $tw.Tiddler(fields));
      });
      console.log("[hmr] applied " + msg.tiddlers.length + " tiddler(s)");
    }
  };
};
})();
