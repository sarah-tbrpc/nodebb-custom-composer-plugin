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
const User = require.main.require('./src/user');
const Notifications = require.main.require('./src/notifications');
const tx = require.main.require('./src/translator');
const validator = require.main.require('validator');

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
 * message, and is never told they were added. List the room for them (as
 * unread) as soon as they are added, and send them a notification.
 */
function roomLabel(roomData, roomId) {
	return tx.escape(validator.escape(String(roomData.roomName || ''))) || `Room ${roomId}`;
}

async function isPrivateRoom(roomId) {
	const isPublic = await db.getObjectField(`chat:room:${roomId}`, 'public');
	return parseInt(isPublic, 10) !== 1;
}

async function welcomeNewMembers(adderUid, uids, roomId) {
	if (!await isPrivateRoom(roomId)) {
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

	const unlisted = uids.filter((uid, idx) => inRoom[idx] && !alreadyListed[idx]);
	if (unlisted.length) {
		await Messaging.addRoomToUsers(roomId, unlisted, Date.now());
		await Messaging.markUnread(unlisted, roomId);
		Messaging.pushUnreadCount(unlisted);
		unlisted.forEach((uid) => {
			sockets.in(`uid_${uid}`).emit('event:quill-chat-fix.addedToRoom', { roomId });
		});
	}

	const toNotify = uids.filter((uid, idx) => inRoom[idx] && uid !== String(adderUid));
	if (!toNotify.length) {
		return;
	}
	const [roomData, displayname] = await Promise.all([
		Messaging.getRoomData(roomId),
		User.getNotificationDisplayname(adderUid),
	]);
	if (!roomData) {
		return;
	}
	const notification = await Notifications.create({
		type: 'new-group-chat',
		bodyShort: `<strong>${displayname}</strong> added you to the chat room <strong>${roomLabel(roomData, roomId)}</strong>`,
		nid: `quill-chat-fix:added:${roomId}:${adderUid}:${Date.now()}`,
		from: adderUid,
		roomId: roomId,
		path: `/chats/${roomId}`,
	});
	await Notifications.push(notification, toNotify);
}

plugin.onAddUsersToRoom = async (payload) => {
	// This hook fires just before the users are added, so act shortly afterwards
	if (payload && payload.inRoom && Array.isArray(payload.uids) && payload.uids.length) {
		const { uid, uids, roomId } = payload;
		setTimeout(() => {
			welcomeNewMembers(uid, uids, roomId).catch((err) => {
				winston.warn(`[quill-chat-fix] Could not welcome new members of room ${roomId}: ${err.message}`);
			});
		}, 500);
	}
	return payload;
};

/*
 * The mentions plugin only notifies about @mentions in public rooms. Do the
 * same for private rooms: tell a mentioned member right away, unless they are
 * looking at the room or have muted it.
 */
function mentionedSlugs(text) {
	const slugs = new Set();
	const regex = /(?:^|[\s (>])@([^\s @<>()"']+)/gu;
	let match = regex.exec(text);
	while (match) {
		const slug = match[1].replace(/[.,;:!?]+$/, '').toLowerCase();
		if (slug) {
			slugs.add(slug);
		}
		match = regex.exec(text);
	}
	return [...slugs];
}

async function mentionedUids(text) {
	// Block tags separate words; inline tags (the mention link wraps the name in
	// its own elements) must vanish without splitting "@" from the name.
	const plain = String(text || '')
		.replace(/<\/?(?:p|br|div|li|ul|ol|blockquote|pre|h[1-6])\b[^>]*>/gi, ' ')
		.replace(/<[^>]*>/g, '');
	const slugs = mentionedSlugs(plain);
	if (!slugs.length) {
		return [];
	}
	const uids = await db.sortedSetScores('userslug:uid', slugs);
	return [...new Set(uids.filter(Boolean).map(String))];
}

function messageText(message) {
	const delta = parseDelta(message.quillDelta);
	return delta ? deltaToText(delta) : String(message.content || '');
}

plugin.notifyPrivateMention = async ({ message }) => {
	try {
		if (!message || message.system || !await isPrivateRoom(message.roomId)) {
			return;
		}
		const { roomId, mid } = message;
		const fromuid = String(message.fromuid);
		const uids = (await mentionedUids(messageText(message))).filter(uid => uid !== fromuid);
		if (!uids.length) {
			return;
		}

		const [viewing, inRoom, settings, roomData, displayname, parsedMessage] = await Promise.all([
			sockets.getUidsInRoom(`chat_room_${roomId}`),
			Messaging.isUsersInRoom(uids, roomId),
			Messaging.getUidsNotificationSetting(uids, roomId),
			Messaging.getRoomData(roomId),
			User.getNotificationDisplayname(fromuid),
			Messaging.parse(message.content, message.fromuid, 0, roomId, false),
		]);
		const viewingUids = (viewing || []).map(String);
		const toNotify = uids.filter((uid, idx) => inRoom[idx] && !viewingUids.includes(uid) &&
			settings[idx] !== Messaging.notificationSettings.NONE);
		if (!roomData || !toNotify.length) {
			return;
		}

		const notification = await Notifications.create({
			type: 'mention',
			bodyShort: tx.compile(
				'notifications:user-mentioned-you-in-room', displayname, Messaging.getRoomIcon(roomData), roomLabel(roomData, roomId)
			),
			bodyLong: parsedMessage,
			nid: `chat_${roomId}_${fromuid}_${mid}`,
			mid: mid,
			from: message.fromuid,
			roomId: roomId,
			path: `/chats/${roomId}`,
			importance: 6,
		});
		await Notifications.push(notification, toNotify);
	} catch (err) {
		winston.warn(`[quill-chat-fix] Could not send mention notification: ${err.message}`);
	}
};

// A mentioned member gets the mention notification above, so drop them from
// NodeBB's generic "new message" notification for that same message.
plugin.skipDuplicateChatNotification = async (data) => {
	try {
		const { notification } = data;
		if (notification && Array.isArray(data.uids) && notification.roomId && notification.bodyLong &&
			['new-chat', 'new-group-chat'].includes(notification.type) && await isPrivateRoom(notification.roomId)) {
			const mentioned = await mentionedUids(notification.bodyLong);
			if (mentioned.length) {
				data.uids = data.uids.filter(uid => !mentioned.includes(String(uid)));
			}
		}
	} catch (err) {
		winston.warn(`[quill-chat-fix] Could not check for duplicate notification: ${err.message}`);
	}
	return data;
};

module.exports = plugin;
