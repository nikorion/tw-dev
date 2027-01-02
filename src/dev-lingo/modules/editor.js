/*\
title: $:/plugins/nikorion/dev-lingo/modules/editor.js
type: application/javascript
module-type: nk-editor-extension

In the nikorion editor, the calls to dev-lingo and dev-lingo-text are replaced by the translated text, in the language of
the wiki, as if it were written in the tiddler. The tiddler itself keeps its calls: they come back when the text is saved.
\*/

(function () {
"use strict";

const PREFIX = "$:/nikorion/language/";
const FALLBACK = "en-GB";
const STRINGS = "$:/plugins/nikorion/dev-lingo/language/";

// Code blocks and inline code show a call as it is: matched first, so that the last part never sees them
const CODE_BLOCK = /(?:^|\n)```[^\n]*\n[\s\S]*?(?:\n```(?=\n|$)|$)/;
const INLINE_CODE = /``[^\n]*?``|`[^`\n]+`/;
const COMMENT = /<!--[\s\S]*?-->/;
const CALL = /(=\s*)?<<dev-lingo(?:-text)?\s+(?:title\s*[:=]\s*)?(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'<>]+))[^<>]*>>/;
const either = (...parts) => new RegExp(parts.map((part) => part.source).join("|"), "g");
const IN_TEXT = either(CODE_BLOCK, INLINE_CODE, COMMENT, CALL);
const IN_COMMENT = either(INLINE_CODE, CALL);

// The calls of a text: [{index, equals, call, key, comment}]. A comment is searched apart: a lone backtick in it must not
// reach the text that follows
function callsOf(source) {
	const calls = [];
	const add = (match, offset, comment) => {
		const key = match[2] ?? match[3] ?? match[4];
		const equals = match[1] || "";
		if (key) calls.push({index: offset + match.index + equals.length, equals, call: match[0].slice(equals.length), key, comment});
	};
	for (const match of source.matchAll(IN_TEXT)) {
		if (match[0].startsWith("<!--")) {
			for (const inner of match[0].matchAll(IN_COMMENT)) add(inner, match.index, true);
		} else add(match, 0, false);
	}
	return calls;
}

function currentLanguage() {
	return ($tw.wiki.getTiddlerText("$:/language") || "").split("/").pop() || FALLBACK;
}

// Title of the tiddler that dev-lingo reads for a key, with the same fallback; undefined if there is none
function titleOf(key) {
	return [currentLanguage(), FALLBACK]
		.map((language) => PREFIX + language + "/" + key)
		.find((title) => $tw.wiki.getTiddlerText(title));
}

// The value of an attribute needs its quotes; undefined if none suits the text
function quoted(text) {
	if (!text.includes("\"")) return "\"" + text + "\"";
	return text.includes("\"\"\"") || text.endsWith("\"") ? undefined : "\"\"\"" + text + "\"\"\"";
}

// The text with its calls replaced, and where: [{from, to, text, call, title}]
function expand(source) {
	const ranges = [];
	let result = "", last = 0;
	source = source.replace(/\r\n?/g, "\n");
	for (const {index, equals, call, key, comment} of callsOf(source)) {
		const title = titleOf(key);
		if (!title) continue;
		const plain = $tw.wiki.getTiddlerText(title).replace(/\r\n?/g, "\n");
		// Nothing is an attribute in a comment, and a text with its closing mark would end it
		if (comment && plain.includes("-->")) continue;
		const text = equals && !comment ? quoted(plain) : plain;
		if (text === undefined) continue;
		result += source.slice(last, index);
		ranges.push({from: result.length, to: result.length + text.length, text, call, title});
		result += text;
		last = index + call.length;
	}
	return {text: result + source.slice(last), ranges};
}

// The translated texts after a change. One that has been altered becomes ordinary text; one that the change takes away
// and writes again (a line that moves, a button of the toolbar) is found in what it writes
function follow(ranges, changes, doc) {
	const kept = [], lost = [];
	for (const range of ranges) {
		const from = changes.mapPos(range.from, 1), to = changes.mapPos(range.to, -1);
		if (from < to && doc.sliceString(from, to) === range.text) kept.push(Object.assign({}, range, {from, to}));
		else lost.push(range);
	}
	if (lost.length) {
		const taken = [];
		changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
			const written = inserted.toString();
			for (const range of lost) {
				if (taken.includes(range)) continue;
				let at = written.indexOf(range.text);
				while (at >= 0) {
					const from = fromB + at, to = from + range.text.length;
					if (!kept.some((other) => other.from < to && other.to > from)) {
						kept.push(Object.assign({}, range, {from, to}));
						taken.push(range);
						break;
					}
					at = written.indexOf(range.text, at + 1);
				}
			}
		});
		kept.sort((a, b) => a.from - b.from);
	}
	return kept;
}

function string(key) {
	return $tw.wiki.getTiddlerText(STRINGS + currentLanguage() + "/Editor/" + key) ||
		$tw.wiki.getTiddlerText(STRINGS + FALLBACK + "/Editor/" + key) || "";
}

exports.create = function (codemirror, widget) {
	const {Decoration, EditorState, EditorView, StateEffect, StateField, WidgetType, hoverTooltip, invertedEffects, showTooltip} = codemirror;
	const type = $tw.wiki.getTiddler(widget.editTitle)?.fields.type;
	if (widget.editField !== "text" || (type && type !== "text/vnd.tiddlywiki")) return null;
	// A wiki that saves on a server writes into its sources: an altered text would replace the call there, for good
	const locked = !!$tw.syncer;

	// The sign that follows a translated text; a widget, for a mark can be cut in several pieces. Its letters are in the
	// stylesheet: as text, the spell checker of Firefox would join them to the word before
	class Sign extends WidgetType {
		eq() { return true; }
		ignoreEvent() { return false; }
		toDOM() {
			const dom = document.createElement("span");
			dom.className = "nk-dev-lingo-sign";
			dom.setAttribute("aria-hidden", "true");
			return dom;
		}
	}
	const sign = Decoration.widget({widget: new Sign(), side: 1});

	const setRanges = StateEffect.define({
		map: (ranges, changes) => ranges
			.map((range) => Object.assign({}, range, {from: changes.mapPos(range.from, 1), to: changes.mapPos(range.to, -1)}))
			.filter((range) => range.from < range.to)
	});
	const field = StateField.define({
		create: () => [],
		update(ranges, transaction) {
			const given = transaction.effects.filter((effect) => effect.is(setRanges)).pop();
			if (given) return given.value.filter((range) => transaction.newDoc.sliceString(range.from, range.to) === range.text);
			return transaction.docChanged ? follow(ranges, transaction.changes, transaction.newDoc) : ranges;
		},
		provide: (self) => EditorView.decorations.from(self, (ranges) => Decoration.set(ranges.map((range) => sign.range(range.to))))
	});

	const tooltip = (range) => ({
		pos: range.from,
		end: range.to,
		above: true,
		create() {
			const dom = document.createElement("div");
			dom.className = "nk-dev-lingo-source";
			dom.append(string("Source") + " ");
			const link = document.createElement("button");
			link.type = "button";
			link.className = "tc-btn-invisible";
			link.textContent = range.title;
			link.addEventListener("click", () => new $tw.Story().navigateTiddler(range.title));
			dom.append(link);
			if (locked) {
				const note = document.createElement("div");
				note.textContent = string("Locked");
				dom.append(note);
			}
			return {dom};
		}
	});
	// Strictly inside: a tiddler that begins with a translated text would open with the tooltip
	const atCursor = (state) => {
		const {empty, head} = state.selection.main;
		return empty ? state.field(field).find((range) => range.from < head && head < range.to) : undefined;
	};

	const extensions = [
		field,
		// Undoing a change also puts the links to the translations back
		invertedEffects.of((transaction) => {
			const before = transaction.startState.field(field, false);
			if (!before || !transaction.docChanged) return [];
			const given = transaction.effects.some((effect) => effect.is(setRanges));
			return given || follow(before, transaction.changes, transaction.newDoc).length < before.length ? [setRanges.of(before)] : [];
		}),
		showTooltip.compute([field, "selection"], (state) => {
			const range = atCursor(state);
			return range ? tooltip(range) : null;
		}),
		hoverTooltip((view, pos) => {
			const range = view.state.field(field).find((one) => one.from <= pos && pos <= one.to);
			return range && range !== atCursor(view.state) ? tooltip(range) : null;
		})
	];
	if (locked) {
		// A text can be taken away whole, not altered
		extensions.push(EditorState.changeFilter.of((transaction) => {
			const untouchable = new Set();
			transaction.changes.iterChanges((from, to) => {
				for (const range of transaction.startState.field(field)) {
					if (from < range.to && to > range.from && !(from <= range.from && to >= range.to)) untouchable.add(range);
				}
			});
			return untouchable.size ? [...untouchable].sort((a, b) => a.from - b.from).flatMap((range) => [range.from, range.to]) : true;
		}));
	}

	return {
		extensions,
		read(source) {
			const {text, ranges} = expand(source);
			return {text, effects: [setRanges.of(ranges)]};
		},
		write(text, state) {
			let result = "", last = 0;
			for (const range of state.field(field)) {
				result += text.slice(last, range.from) + range.call;
				last = range.to;
			}
			return result + text.slice(last);
		}
	};
};

})();
