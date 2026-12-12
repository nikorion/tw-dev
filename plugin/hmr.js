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
      why: "Pendant pnpm dev, ce wiki renvoie vos modifications dans les sources du thème : supprimer ce tiddler supprime aussi sa source, sinon il reviendrait.",
      file: "Fichier supprimé : $1",
      line: "Ligne « $2 » retirée de : $1",
      clean: "Récupérable avec git : git restore $1",
      modified: "Ce fichier a des modifications non commitées : git restore ne rendrait que sa dernière version commitée.",
      untracked: "Ce fichier n’a jamais été commité : il sera perdu définitivement.",
      unknown: "État git inconnu : vérifiez avant de confirmer."
    },
    en: {
      ask: "Delete the tiddler \"$1\"?",
      why: "While pnpm dev runs, this wiki writes your edits back into the theme sources: deleting this tiddler deletes its source too, otherwise it would come back.",
      file: "File deleted: $1",
      line: "Line \"$2\" removed from: $1",
      clean: "Can be recovered with git: git restore $1",
      modified: "This file has uncommitted changes: git restore would only give back its last committed version.",
      untracked: "This file was never committed: it will be lost for good.",
      unknown: "Unknown git state: check before confirming."
    }
  }[lang];
  function say(s, a, b) { return s.replace("$1", a).replace("$2", b || ""); }
  var Navigator = require("$:/core/modules/widgets/navigator.js").navigator;
  var coreDelete = Navigator.prototype.handleDeleteTiddlerEvent;
  Navigator.prototype.handleDeleteTiddlerEvent = function (event) {
    var self = this;
    if (!accepted || !writeBack || event.nkSourceConfirmed) return coreDelete.call(this, event);
    var title = event.param || event.tiddlerTitle,
      tiddler = this.wiki.getTiddler(title),
      target = tiddler && tiddler.fields["draft.of"] ? tiddler.fields["draft.of"] : title;
    askDelete(target, true).then(function (answer) {
      if (!answer.file) return coreDelete.call(self, event);
      var lines = [say(TEXT.ask, target), "", TEXT.why, "",
        answer.key ? say(TEXT.line, answer.file, answer.key) : say(TEXT.file, answer.file),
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
