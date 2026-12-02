/*\
title: $:/plugins/nikorion/detect-language/modules/startup.js
type: application/javascript
module-type: startup

Browser-language detection, run once at boot: the wiki opens in the visitor's
language when a matching language plugin is installed, in English otherwise.

── How the language is set ────────────────────────────────────────────────
The detected language is not written to $:/language. It is given as the
*default* value of $:/language: a shadow tiddler, baked into a small in-memory
plugin ($:/temp/nikorion/detect-language), the way the core bakes its
$:/info/… tiddlers. So:
  • a language chosen by hand (Control Panel) is a real $:/language tiddler,
    which overrides the shadow: the choice is always respected;
  • nothing detected is ever saved ($:/temp/ is never saved or synced), and
    detection runs again at every load while nobody has chosen.
The in-memory plugin has its own plugin type (not "plugin"), so it is not
listed in the Control Panel, and a high plugin-priority, so its shadow wins
over the core's default $:/language (en-GB).

── Why a JS startup module, before core's `startup` ───────────────────────
Core's `startup` module builds $tw.languageSwitcher, which reads $:/language
once to decide which language plugin is active (the whole core UI), then runs
the startup actions, then calls $tw.wiki.clearTiddlerEventQueue(). A startup
action that changes $:/language therefore comes too late: its change event is
discarded before the switcher's listener sees it, and the core UI stays in
English (TiddlyWiki 5.3.7 and later; see "Planned fix in TiddlyWiki" in the
repository README). Running before `startup` avoids this: the default value is
in place when the switcher is built.

It runs after core's `info` module, which fills $:/info/browser/language
(navigator.language) — read here, so the plugin relies on the core's own
source of the browser language.

Resolution of the browser language against the installed language plugins:
1. exact BCP-47 tag (fr-FR → fr-FR);
2. primary subtag (fr-CA → fr-FR);
3. otherwise en-GB, TiddlyWiki's built-in language.
\*/

"use strict";

var PLUGIN_TITLE = "$:/temp/nikorion/detect-language";

exports.name = "nikorion-detect-language";
exports.platforms = ["browser"];
exports.after = ["load-modules","info"];
exports.before = ["startup"];
exports.synchronous = true;

exports.startup = function() {
	var browserLanguage = $tw.wiki.getTiddlerText("$:/info/browser/language") || "en-GB";
	var primary = browserLanguage.split("-")[0].toLowerCase();
	var languageTitles = $tw.wiki.filterTiddlers("[plugin-type[language]]");
	var exactMatch, primaryMatch;
	$tw.utils.each(languageTitles,function(title) {
		var code = title.replace(/^\$:\/languages\//,"");
		if(!exactMatch && code.toLowerCase() === browserLanguage.toLowerCase()) {
			exactMatch = title;
		}
		if(!primaryMatch && code.split("-")[0].toLowerCase() === primary) {
			primaryMatch = title;
		}
	});
	var detected = exactMatch || primaryMatch || "$:/languages/en-GB";
	// Bake the default $:/language into an in-memory plugin (see the header)
	$tw.wiki.addTiddler(new $tw.Tiddler({
		title: PLUGIN_TITLE,
		type: "application/json",
		"plugin-type": "nikorion-language-default",
		"plugin-priority": "1000",
		text: JSON.stringify({tiddlers: {"$:/language": {title: "$:/language", text: detected}}})
	}));
	$tw.wiki.readPluginInfo([PLUGIN_TITLE]);
	$tw.wiki.registerPluginTiddlers("nikorion-language-default",[PLUGIN_TITLE]);
	$tw.wiki.unpackPluginTiddlers();
};
