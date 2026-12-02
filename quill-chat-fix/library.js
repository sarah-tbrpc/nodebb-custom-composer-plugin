'use strict';

/*
 * nodebb-plugin-composer-quill expects every chat message to arrive as a Quill
 * "delta" (JSON). NodeBB 4 edits chat messages in a plain textarea and sends
 * plain text, which Quill fails to convert and then stores as an empty message.
 *
 * This plugin sits either side of Quill's own hooks (Quill runs at the default
 * priority of 10):
 *   - before Quill saves: wrap plain text in a delta so Quill can convert it
 *   - after Quill loads a message for editing: hand the textarea plain text
 *     instead of raw delta JSON
 */

const db = require.main.require('./src/database');

const plugin = {};

function parseDelta(value) {
	if (typeof value !== 'string') {
		return null;
	}
	try {
		const delta = JSON.parse(value);
		return delta && Array.isArray(delta.ops) ? delta : null;
	} catch (e) {
		return null;
	}
}

function deltaToText(delta) {
	return delta.ops.map((op) => {
		if (typeof op.insert === 'string') {
			return op.insert;
		}
		// Embeds (e.g. emoji images) carry their text form in the alt attribute
		return (op.attributes && op.attributes.alt) || '';
	}).join('').replace(/\n+$/, '');
}

function textToDelta(text) {
	return JSON.stringify({ ops: [{ insert: `${text.replace(/\n+$/, '')}\n` }] });
}

plugin.toDelta = async (data) => {
	if (!data || data.system || typeof data.content !== 'string') {
		return data;
	}
	if (!parseDelta(data.content)) {
		data.content = textToDelta(data.content);
	}
	return data;
};

plugin.toPlainText = async (data) => {
	// Same condition Quill uses: only when the raw content alone is requested
	if (!data || !data.message || !Array.isArray(data.fields) ||
		data.fields.length !== 1 || data.fields[0] !== 'content') {
		return data;
	}

	const delta = parseDelta(data.message.content);
	if (delta) {
		data.message.content = deltaToText(delta);
	} else if (!data.message.content) {
		// Message has no stored delta (e.g. written before Quill was enabled)
		const stored = await db.getObjectField(`message:${data.mid}`, 'content');
		data.message.content = typeof stored === 'string' ? stored : '';
	}
	return data;
};

module.exports = plugin;
