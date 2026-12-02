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

const winston = require.main.require('winston');
const db = require.main.require('./src/database');
const Messaging = require.main.require('./src/messaging');
const sockets = require.main.require('./src/socket.io');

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

/*
 * NodeBB only lists a private room for a user once a message arrives in it, so
 * someone added through "Manage Room" cannot see the room until the next
 * message. List it for them (as unread) as soon as they are added.
 */
async function showRoomToNewMembers(uids, roomId) {
	const isPublic = await db.getObjectField(`chat:room:${roomId}`, 'public');
	if (parseInt(isPublic, 10) === 1) {
		return;
	}

	// Local users only, and only those the add actually went through for
	uids = [...new Set(uids.map(String))].filter(uid => /^\d+$/.test(uid));
	if (!uids.length) {
		return;
	}
	const [inRoom, alreadyListed] = await Promise.all([
		Messaging.isUsersInRoom(uids, roomId),
		db.isMemberOfSortedSets(uids.map(uid => `uid:${uid}:chat:rooms`), roomId),
	]);
	const newUids = uids.filter((uid, idx) => inRoom[idx] && !alreadyListed[idx]);
	if (!newUids.length) {
		return;
	}

	await Messaging.addRoomToUsers(roomId, newUids, Date.now());
	await Messaging.markUnread(newUids, roomId);
	Messaging.pushUnreadCount(newUids);
	newUids.forEach((uid) => {
		sockets.in(`uid_${uid}`).emit('event:quill-chat-fix.addedToRoom', { roomId });
	});
}

plugin.onAddUsersToRoom = async (payload) => {
	// This hook fires just before the users are added, so act shortly afterwards
	if (payload && payload.inRoom && Array.isArray(payload.uids) && payload.uids.length) {
		const { uids, roomId } = payload;
		setTimeout(() => {
			showRoomToNewMembers(uids, roomId).catch((err) => {
				winston.warn(`[quill-chat-fix] Could not list room ${roomId} for new members: ${err.message}`);
			});
		}, 500);
	}
	return payload;
};

module.exports = plugin;
