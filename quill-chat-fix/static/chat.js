'use strict';

/*
 * Client-side fixes for the Quill editor inside NodeBB chat:
 *   1. Clicking a name in the @mention popup inserts it (it used to do nothing)
 *   2. The @mention popup is only attached once (Quill attached it twice)
 *   3. Ctrl+Enter (Cmd+Enter on Mac) sends the message, and the send button's
 *      tooltip says so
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
		if (e.target.closest && e.target.closest('.textcomplete-dropdown') && inQuillEditor(document.activeElement)) {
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
