'use strict';

/*
 * Client-side fixes for the Quill editor inside NodeBB chat:
 *   1. Clicking a name in the @mention popup inserts it (it used to do nothing)
 *   2. The @mention popup is only attached once (Quill attached it twice)
 *   3. Ctrl+Enter (Cmd+Enter on Mac) sends the message, and the send button's
 *      tooltip says so
 *   4. In a private room the @mention popup only offers that room's members
 *   5. A room you have just been added to appears in your chat list at once
 *   7. The popup opens upwards from the chat box instead of off the page
 *   6. The @mention popup closes when you abandon the tag (delete it, click
 *      away, move the cursor) instead of staying on screen
 */

$(document).ready(function () {
	const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
	const shortcutLabel = isMac ? 'Cmd+Enter' : 'Ctrl+Enter';
	const chatSelector = '.expanded-chat, .chat-modal';

	function inQuillEditor(el) {
		return !!(el && el.closest && el.closest('.ql-editor'));
	}

	// 1. A mouse press on the popup used to pull the cursor out of the editor,
	// so the click that followed had nowhere to insert the name.
	document.addEventListener('mousedown', function (e) {
		if (e.target.closest && e.target.closest('.textcomplete-dropdown')) {
			e.preventDefault();
		}
	}, true);

	// 2. Quill initialises autocomplete twice on the chat editor; let only the
	// first one through so there is a single popup.
	$(window).on('composer:autocomplete:init', function (ev, data) {
		const el = data && data.element && data.element.get(0);
		if (!el || !el.classList.contains('ql-editor') || !el.closest(chatSelector)) {
			return;
		}
		if (el.dataset.quillChatFixAutocomplete) {
			data.element = $();
			return;
		}
		el.dataset.quillChatFixAutocomplete = '1';
	});

	// 4. In private rooms, only offer the room's members in the @mention popup.
	// The mentions plugin adds its strategy on the same events; depending on
	// script order that is before or after us, so cover both.
	const roomInfoCache = {};

	function getRoomInfo(roomId) {
		const cached = roomInfoCache[roomId];
		if (cached && Date.now() - cached.time < 30000) {
			return cached.promise;
		}
		const promise = (async () => {
			const api = await app.require('api');
			let isPublic;
			if (ajaxify.data && parseInt(ajaxify.data.roomId, 10) === parseInt(roomId, 10) &&
				ajaxify.data.hasOwnProperty('public')) {
				isPublic = !!ajaxify.data.public;
			} else {
				isPublic = !!(await api.get(`/chats/${roomId}`, {})).public;
			}
			if (isPublic) {
				return { isPublic, users: [] };
			}
			const users = [];
			for (let start = 0; start < 2000; start += 40) {
				// eslint-disable-next-line no-await-in-loop
				const page = (await api.get(`/chats/${roomId}/users`, { start })).users || [];
				users.push(...page);
				if (page.length < 40) {
					break;
				}
			}
			return { isPublic, users };
		})();
		roomInfoCache[roomId] = { time: Date.now(), promise };
		promise.catch(() => { delete roomInfoCache[roomId]; });
		return promise;
	}

	// For public rooms a bare "@" lists forum users, so people can see that
	// typing "@" started a tag; typing more searches the whole forum as before.
	let forumUsersCache = null;

	function getForumUsers() {
		if (forumUsersCache && Date.now() - forumUsersCache.time < 60000) {
			return forumUsersCache.promise;
		}
		const promise = (async () => {
			const api = await app.require('api');
			const users = [];
			for (let page = 1; page <= 2; page += 1) {
				// eslint-disable-next-line no-await-in-loop
				const result = await api.get('/api/users', { section: 'joindate', page });
				users.push(...(result.users || []));
				if (!result.pagination || page >= result.pagination.pageCount) {
					break;
				}
			}
			return users;
		})();
		forumUsersCache = { time: Date.now(), promise };
		promise.catch(() => { forumUsersCache = null; });
		return promise;
	}

	function isMentionStrategy(strategy) {
		return strategy && strategy.match instanceof RegExp && strategy.match.source.includes('@') &&
			typeof strategy.search === 'function' && !strategy.quillChatFixWrapped;
	}

	function limitToRoomMembers(strategy, roomId) {
		const original = {
			search: strategy.search,
			template: strategy.template,
			replace: strategy.replace,
		};
		let helpers;
		let slugify;
		strategy.quillChatFixWrapped = true;

		strategy.search = function (term, callback, ...rest) {
			Promise.all([
				getRoomInfo(roomId), app.require('helpers'), app.require('slugify'),
			]).then(([room, _helpers, _slugify]) => {
				helpers = _helpers;
				slugify = _slugify;
				const needle = String(term || '').toLocaleLowerCase();
				const toEntries = users => users.filter(
					user => user && user.username && parseInt(user.uid, 10) > 0 &&
						parseInt(user.uid, 10) !== parseInt(app.user.uid, 10)
				).map(user => ({ ...user, quillChatFixMember: true }))
					.sort((a, b) => a.username.localeCompare(b.username));

				if (room.isPublic) {
					if (needle) {
						return original.search.call(strategy, term, callback, ...rest);
					}
					return getForumUsers().then(users => callback(toEntries(users)));
				}
				callback(toEntries(room.users.filter(user => !needle || (
					user && [user.username, user.userslug, user.displayname, user.fullname].some(
						name => name && String(name).toLocaleLowerCase().includes(needle)
					)
				))));
			}).catch(() => original.search.call(strategy, term, callback, ...rest));
		};

		strategy.template = function (entry, ...rest) {
			if (!entry || !entry.quillChatFixMember) {
				return original.template.call(strategy, entry, ...rest);
			}
			const fullname = entry.fullname ? ` (${helpers.escape(entry.fullname)})` : '';
			return `${helpers.buildAvatar(entry, '24px', true)} ${helpers.escape(entry.username)}${fullname}`;
		};

		strategy.replace = function (entry, ...rest) {
			if (!entry || !entry.quillChatFixMember) {
				return original.replace.call(strategy, entry, ...rest);
			}
			return `@${entry.userslug || slugify(entry.username)} `;
		};
	}

	$(window).on('composer:autocomplete:init chat:autocomplete:init', function (ev, data) {
		const el = data && data.element && data.element.get(0);
		const roomEl = el && el.closest('[data-roomid]');
		const roomId = roomEl && parseInt(roomEl.getAttribute('data-roomid'), 10);
		if (!roomId || !Array.isArray(data.strategies)) {
			return;
		}
		const wrap = (strategy) => {
			if (isMentionStrategy(strategy)) {
				limitToRoomMembers(strategy, roomId);
			}
		};
		data.strategies.forEach(wrap);
		const push = data.strategies.push;
		data.strategies.push = function (...strategies) {
			strategies.forEach(wrap);
			return push.apply(this, strategies);
		};
	});

	// 6. The autocomplete library only re-evaluates the popup while the cursor
	// sits in text that could be a tag, so it stays open if the text is deleted,
	// the cursor moves away or the editor loses focus. Close it in those cases
	// by sending the editor the same Escape signal the library listens for.
	function textBeforeCursor(el) {
		if (el.nodeName === 'TEXTAREA' || el.nodeName === 'INPUT') {
			return el.value.slice(0, el.selectionStart);
		}
		const selection = window.getSelection();
		if (!selection || !selection.rangeCount) {
			return null;
		}
		const range = selection.getRangeAt(0);
		if (!range.collapsed || !el.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) {
			return null;
		}
		return range.startContainer.wholeText.substring(0, range.startOffset);
	}

	function closeStalePopup(el, state) {
		const popups = Array.from(document.querySelectorAll(`.${state.dropdownClass}`));
		if (!popups.some(popup => popup.offsetParent !== null)) {
			return;
		}
		let stale = !document.body.contains(el) || document.activeElement !== el;
		if (!stale) {
			const before = textBeforeCursor(el);
			stale = before === null || !state.strategies.some((strategy) => {
				if (!(strategy.match instanceof RegExp)) {
					return true; // unknown kind of trigger: leave the popup alone
				}
				strategy.match.lastIndex = 0;
				return strategy.match.test(before);
			});
		}
		if (stale) {
			// Not bubbling, so nothing else (e.g. closing a chat window) reacts
			el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }));
		}
	}

	$(window).on('composer:autocomplete:init chat:autocomplete:init', function (ev, data) {
		const el = data && data.element && data.element.get(0);
		const className = data && data.options && data.options.className;
		if (!el || !className || !el.closest('[data-roomid]') || el.quillChatFixPopup) {
			return;
		}
		const state = { dropdownClass: className.split(/\s+/)[0], strategies: data.strategies };
		el.quillChatFixPopup = state;

		// 7. Open the popup upwards when the editor sits in the lower half of the
		// window (the chat box does), so the list is not cut off by the page edge.
		if (el.getBoundingClientRect().top > window.innerHeight / 2) {
			data.options.placement = 'top';
		}

		const check = () => closeStalePopup(el, state);
		const checkSoon = () => { setTimeout(check, 0); setTimeout(check, 400); };
		['input', 'keyup', 'mouseup', 'blur'].forEach(name => el.addEventListener(name, checkSoon));

		// Search results can arrive after the tag was abandoned and reopen the
		// popup, so also check whenever a popup becomes visible.
		setTimeout(() => {
			document.querySelectorAll(`.${state.dropdownClass}`).forEach((popup) => {
				if (!popup.quillChatFixObserved) {
					popup.quillChatFixObserved = true;
					new MutationObserver(checkSoon).observe(popup, { attributes: true, attributeFilter: ['style'] });
				}
			});
		}, 0);
	});

	// 5. Show a room in the chat list as soon as the server says we were added.
	function onAddedToRoom(data) {
		if (!data || !data.roomId || !ajaxify.data || !ajaxify.data.template || !ajaxify.data.template.chats) {
			return;
		}
		require(['forum/chats'], function (Chats) {
			Chats.updateTeaser(data.roomId, null).catch(() => {});
		});
	}
	$(window).on('action:app.load', function () {
		socket.removeListener('event:quill-chat-fix.addedToRoom', onAddedToRoom);
		socket.on('event:quill-chat-fix.addedToRoom', onAddedToRoom);
	});

	// 3. Ctrl/Cmd+Enter sends. Capture phase so Quill never sees the keypress
	// and does not add a blank line first.
	document.addEventListener('keydown', function (e) {
		if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) {
			return;
		}
		if (!inQuillEditor(e.target)) {
			return;
		}
		const chatEl = e.target.closest(chatSelector);
		const sendBtn = chatEl && chatEl.querySelector('[data-action="send"]');
		if (!sendBtn) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		sendBtn.click();
	}, true);

	function labelSendButton(containerEl) {
		$(containerEl).find('[data-action="send"]').each(function () {
			if (this.dataset.quillChatFixLabel) {
				return;
			}
			const base = this.getAttribute('data-bs-original-title') || this.getAttribute('title') ||
				this.getAttribute('aria-label') || 'Send';
			const label = `${base} (${shortcutLabel})`;
			this.dataset.quillChatFixLabel = '1';
			this.setAttribute('aria-label', label);
			if (this.hasAttribute('data-bs-original-title')) {
				this.setAttribute('data-bs-original-title', label);
			} else {
				this.setAttribute('title', label);
			}
		});
	}

	$(window).on('action:chat.loaded', function (ev, containerEl) {
		labelSendButton(containerEl);
	});
});
