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
  source.onmessage = function (event) {
    var msg;
    try { msg = JSON.parse(event.data); } catch (e) { return; }
    if (msg.type === "hello") {
      accepted = String(msg.port) === String(window.location.port);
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
