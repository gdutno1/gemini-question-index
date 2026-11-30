// ==UserScript==
// @name         Gemini 对话侧边快速索引
// @name:en      Gemini Question Index
// @namespace    http://tampermonkey.net/
// @version      1.6.0
// @description  在 Gemini 和 ChatGPT 的聊天侧边列出已加载的提问，支持跳转和星标。
// @description:en Jump to and star your prompts in a collapsible Gemini or ChatGPT outline.
// @author       gdutno1
// @homepageURL  https://github.com/gdutno1/gemini-question-index
// @supportURL   https://github.com/gdutno1/gemini-question-index/issues
// @match        https://gemini.google.com/*
// @match        https://chatgpt.com/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        unsafeWindow
// @sandbox      raw
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const isChatGPT = location.hostname === 'chatgpt.com';
    const chatGPTBubble = '[data-user-message-bubble], .user-message-bubble, .user-message-bubble-color';
    const chatGPTMessageIds = 'data-chatgpt-search-message-ids';
    const chatGPTScroller = 'main [data-app-action-timeline-scroll]';
    const chatGPTJumpBudget = 960; // Leave time for the browser to paint the final frame.
    const chatGPTSearchBudget = 12000;
    const querySelector = isChatGPT ?
        '[data-message-author-role="user"], [data-user-message-bubble], .user-message-bubble' :
        'user-query, [data-test-id="user-query"], [data-testid="user-query"], .user-query-container';
    const chatGPTPath = /^\/(?:$|(?:g\/g-[^/]+\/)?c\/[^/]+\/?$)/;
    const chatGPTConvPath = /^\/(?:g\/g-[^/]+\/)?c\/([^/]+)\/?$/;
    const chatGPTConvApiPath = /^\/backend-(?:api|anon)\/conversation\/([^/]+)$/;

    function normalizeText(text) {
        return (text || '').replace(/\s+/g, ' ').trim();
    }

    function getChatGPTConversationId(pathname = location.pathname) {
        const match = pathname.match(chatGPTConvPath);
        return match ? decodeURIComponent(match[1]) : '';
    }

    // Track per-conversation data fetched by ChatGPT so virtualized turns stay indexed
    // and conversations never leak into one another during SPA route transitions.
    const chatGPTConversations = new Map();
    const chatGPTKeyOwner = new Map();
    let uiReady = false;
    let notifyUpdate = null;

    function rememberKeyOwner(key, convId) {
        if (!key || !convId) return;
        if (chatGPTKeyOwner.size >= 5000 && !chatGPTKeyOwner.has(key)) {
            const oldest = chatGPTKeyOwner.keys().next().value;
            if (oldest !== undefined) chatGPTKeyOwner.delete(oldest);
        }
        chatGPTKeyOwner.set(key, convId);
    }

    function extractChatGPTPayloadPrompt(message) {
        if (!message || message.author?.role !== 'user') return null;
        const metadata = message.metadata || {};
        if (metadata.is_visually_hidden_from_conversation || metadata.is_user_system_message) return null;
        if (message.recipient && message.recipient !== 'all') return null;
        const content = message.content || {};
        const contentType = content.content_type;
        if (contentType === 'user_editable_context' || contentType === 'model_editable_context') return null;

        let text = '';
        let hasAttachment = Array.isArray(metadata.attachments) && metadata.attachments.length > 0;
        if (Array.isArray(content.parts)) {
            const chunks = [];
            for (const part of content.parts) {
                if (typeof part === 'string') {
                    chunks.push(part);
                } else if (part && typeof part === 'object') {
                    if (typeof part.text === 'string' && part.text.trim()) chunks.push(part.text);
                    else hasAttachment = true;
                }
            }
            text = normalizeText(chunks.join(' '));
        } else if (typeof content.text === 'string') {
            text = normalizeText(content.text);
        }

        if (!text && !hasAttachment) return null;
        return text || '图片或附件';
    }

    function ingestChatGPTConversation(convId, data) {
        if (!convId || !data || typeof data !== 'object' || !data.mapping || typeof data.mapping !== 'object') return;
        const nodes = new Map();
        const nodeByMessageId = new Map();
        let rootId = '';
        let fallbackLeafId = '';
        let latestCreateTime = -Infinity;

        for (const [nodeId, raw] of Object.entries(data.mapping)) {
            if (!raw || typeof raw !== 'object') continue;
            const message = raw.message;
            const messageId = typeof message?.id === 'string' ? message.id : '';
            const promptText = extractChatGPTPayloadPrompt(message);
            const children = Array.isArray(raw.children) ? raw.children.slice() : [];
            const parent = typeof raw.parent === 'string' ? raw.parent : null;
            const node = {
                id: nodeId,
                parent,
                children,
                messageId,
                isUserPrompt: promptText !== null,
                text: promptText || ''
            };
            nodes.set(nodeId, node);
            if (!parent && !rootId) rootId = nodeId;
            if (messageId) {
                nodeByMessageId.set(messageId, nodeId);
                if (node.isUserPrompt) rememberKeyOwner(`star:chatgpt:${messageId}`, convId);
            }
            if (children.length === 0) {
                const createTime = typeof message?.create_time === 'number' ? message.create_time : -Infinity;
                if (!fallbackLeafId || createTime >= latestCreateTime) {
                    fallbackLeafId = nodeId;
                    latestCreateTime = createTime;
                }
            }
        }

        if (!nodes.size) return;
        const currentNode = (typeof data.current_node === 'string' && nodes.has(data.current_node)) ?
            data.current_node : fallbackLeafId;
        if (!currentNode) return;

        if (chatGPTConversations.has(convId)) chatGPTConversations.delete(convId);
        chatGPTConversations.set(convId, {
            id: convId,
            nodes,
            nodeByMessageId,
            rootId,
            currentNode,
            syntheticByDom: new WeakMap()
        });
        while (chatGPTConversations.size > 30) {
            const oldest = chatGPTConversations.keys().next().value;
            if (oldest !== undefined) chatGPTConversations.delete(oldest);
        }
        if (uiReady && getChatGPTConversationId() === convId) notifyUpdate?.();
    }

    function installChatGPTFetchHook() {
        const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (typeof pageWindow.fetch !== 'function' || pageWindow.__geminiTocFetchHooked) return;
        pageWindow.__geminiTocFetchHooked = true;
        const originalFetch = pageWindow.fetch;
        pageWindow.fetch = function (...args) {
            const promise = originalFetch.apply(this, args);
            try {
                const input = args[0];
                const init = args[1];
                const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
                if (method === 'GET') {
                    const rawUrl = typeof input === 'string' ? input :
                        (input instanceof URL ? input.href : input?.url);
                    if (rawUrl) {
                        const url = new URL(rawUrl, location.href);
                        const match = url.origin === location.origin && url.pathname.match(chatGPTConvApiPath);
                        if (match) {
                            const convId = decodeURIComponent(match[1]);
                            promise.then((response) => {
                                if (!response?.ok) return;
                                const contentType = response.headers?.get('content-type') || '';
                                if (!contentType.includes('application/json')) return;
                                response.clone().json().then((data) => {
                                    ingestChatGPTConversation(convId, data);
                                }).catch(() => {});
                            }).catch(() => {});
                        }
                    }
                }
            } catch {}
            return promise;
        };
    }

    if (isChatGPT) installChatGPTFetchHook();

    function init() {
        if (uiReady || !document.body) return;
        if (document.getElementById('gemini-toc-container')) return;
        uiReady = true;

        const container = document.createElement('div');
        container.id = 'gemini-toc-container';
        container.hidden = isChatGPT;

        GM_addStyle(`
            #gemini-toc-container {
                --toc-surface: light-dark(#fff, #202124);
                --toc-text: light-dark(#202124, #e8eaed);
                --toc-muted: light-dark(#5f6368, #bdc1c6);
                --toc-border: light-dark(#dadce0, #4c4f54);
                --toc-accent: light-dark(#174ea6, #a8c7fa);
                --toc-hover: light-dark(#e8f0fe, #303e55);
                --toc-star: light-dark(#8a4b08, #ffcf79);
                --toc-star-surface: light-dark(#fff4dc, #3a2c1d);
                color-scheme: light dark;
                position: fixed;
                inset: 84px 16px auto auto;
                z-index: 9999;
                display: flex;
                flex-direction: column;
                align-items: flex-end;
                width: min(290px, calc(100vw - 32px));
                color: var(--toc-text);
                font: 13px/1.45 "Segoe UI", sans-serif;
                pointer-events: none;
            }

            #gemini-toc-container[hidden] { display: none; }

            html.light #gemini-toc-container, body.light-theme #gemini-toc-container { color-scheme: light; }
            html.dark #gemini-toc-container, body.dark-theme #gemini-toc-container { color-scheme: dark; }

            #gemini-toc-container button {
                color: inherit;
                font: inherit;
                cursor: pointer;
            }

            #gemini-toc-container button:focus-visible {
                outline: 2px solid var(--toc-accent);
                outline-offset: 1px;
            }

            #gemini-toc-toggle, #gemini-toc-panel {
                pointer-events: auto;
                background: var(--toc-surface);
                border: 1px solid var(--toc-border);
                box-shadow: 0 4px 16px rgb(0 0 0 / 12%);
            }

            #gemini-toc-toggle {
                border-radius: 20px;
                padding: 7px 13px;
            }

            #gemini-toc-panel-area {
                box-sizing: border-box;
                width: 100%;
                padding-top: 8px;
                pointer-events: auto;
            }

            #gemini-toc-panel-area[hidden] {
                display: none;
            }

            #gemini-toc-panel {
                display: flex;
                flex-direction: column;
                width: 100%;
                max-height: min(65vh, calc(100dvh - 140px));
                overflow: hidden;
                border-radius: 12px;
            }

            #gemini-toc-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 8px 12px;
                border-bottom: 1px solid var(--toc-border);
                font-weight: 600;
            }

            #gemini-toc-refresh {
                border: 0;
                border-radius: 5px;
                background: transparent;
                padding: 4px 7px;
            }

            #gemini-toc-list {
                margin: 0;
                padding: 6px;
                overflow-y: auto;
                overscroll-behavior: contain;
                list-style: none;
            }

            #gemini-toc-list li {
                display: grid;
                grid-template-columns: minmax(0, 1fr) 34px;
                align-items: center;
                border-radius: 6px;
            }

            #gemini-toc-list li[data-starred] {
                background: var(--toc-star-surface);
            }

            #gemini-toc-list .gemini-toc-jump {
                display: grid;
                grid-template-columns: minmax(1.65em, auto) minmax(0, 1fr);
                gap: 5px;
                width: 100%;
                padding: 8px;
                border: 0;
                border-radius: 6px;
                background: transparent;
                text-align: start;
            }

            #gemini-toc-container button:hover, #gemini-toc-list button[aria-current] {
                background: var(--toc-hover);
            }

            #gemini-toc-list .gemini-toc-star {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                padding: 0;
                border: 0;
                border-radius: 6px;
                background: transparent;
                color: var(--toc-muted);
                font-size: 18px;
            }

            #gemini-toc-list .gemini-toc-star:hover {
                background: var(--toc-hover);
            }

            #gemini-toc-list li[data-starred] :is(.gemini-toc-summary, .gemini-toc-star) {
                color: var(--toc-star);
            }

            #gemini-toc-list li[data-starred] .gemini-toc-summary {
                font-weight: 600;
            }

            .gemini-toc-index {
                color: var(--toc-accent);
                font-variant-numeric: tabular-nums;
            }

            .gemini-toc-summary {
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
                overflow: hidden;
                overflow-wrap: anywhere;
            }

            #gemini-toc-empty {
                margin: 0;
                padding: 14px 12px;
                color: var(--toc-muted);
            }

            .gemini-toc-highlight {
                outline: 2px solid #6d9deb !important;
                outline-offset: 4px;
                border-radius: 10px;
            }
        `);

        function makeButton(label, id) {
            const button = document.createElement('button');
            button.type = 'button';
            if (id) button.id = id;
            button.textContent = label;
            return button;
        }

        const toggle = makeButton('提问目录 · 0', 'gemini-toc-toggle');
        const panelArea = document.createElement('div');
        panelArea.id = 'gemini-toc-panel-area';
        panelArea.hidden = true;
        const panel = document.createElement('nav');
        panel.id = 'gemini-toc-panel';
        panel.setAttribute('aria-label', '当前对话的提问');
        toggle.setAttribute('aria-controls', panel.id);
        toggle.setAttribute('aria-expanded', 'false');

        const header = document.createElement('div');
        header.id = 'gemini-toc-header';
        header.append(document.createTextNode('当前对话'));
        const refresh = makeButton('刷新', 'gemini-toc-refresh');
        refresh.setAttribute('aria-label', '刷新提问目录');
        header.append(refresh);

        const list = document.createElement('ol');
        list.id = 'gemini-toc-list';
        const empty = document.createElement('p');
        empty.id = 'gemini-toc-empty';
        empty.textContent = '当前没有已加载的提问';
        panel.append(header, list, empty);
        panelArea.append(panel);
        container.append(toggle, panelArea);
        document.body.append(container);

        function setPanelOpen(open) {
            if (panelArea.hidden === !open) return;
            if (!open && panel.contains(document.activeElement)) {
                toggle.focus({ preventScroll: true });
            }
            panelArea.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
            if (open) updateIndex();
        }

        container.addEventListener('pointerenter', (event) => {
            if (event.pointerType === 'mouse') setPanelOpen(true);
        });
        container.addEventListener('pointerleave', (event) => {
            if (event.pointerType === 'mouse') setPanelOpen(false);
        });
        toggle.addEventListener('click', () => setPanelOpen(panelArea.hidden));
        refresh.addEventListener('click', updateIndex);

        function readGeminiQuestion(node) {
            const lines = node.querySelectorAll('.query-text-line');
            if (lines.length) {
                const text = Array.from(lines, (line) => line.innerText || line.textContent).join(' ');
                return normalizeText(text) || '图片或附件';
            }

            const content = node.querySelector('.query-text') ||
                node.querySelector('.user-query-bubble-with-background') || node;
            const narration = content.querySelector('.screen-reader-user-query-label, .cdk-visually-hidden');
            if (!narration) return normalizeText(content.innerText || content.textContent) || '图片或附件';

            // Gemini includes a second copy of the prompt for screen readers.
            const copy = content.cloneNode(true);
            for (const label of copy.querySelectorAll('.screen-reader-user-query-label, .cdk-visually-hidden')) {
                label.remove();
            }
            for (const lineBreak of copy.querySelectorAll('br')) lineBreak.replaceWith(' ');
            for (const block of copy.querySelectorAll('p, div, li, pre, blockquote')) block.append(' ');
            return normalizeText(copy.textContent) || '图片或附件';
        }

        let route = '';
        let entries = [];
        let selectedIndex = -1;
        let highlightedNode;
        let highlightTimer;
        let activeScroll;
        let rememberedQuestions = [];
        let lastScrollTop = 0;
        let temporaryStars = new WeakSet();
        let lastChatGPTConvId = '';
        let lastChatGPTMountedNodes = [];
        const chatGPTNodeOwner = new WeakMap();

        function isElementHidden(node, main) {
            for (let el = node; el && el !== document.documentElement; el = el.parentElement) {
                if (el.hidden || el.hasAttribute('inert')) return true;
                // Only respect aria-hidden inside <main>; dialogs/popovers set aria-hidden on app root.
                if (main && el !== main && main.contains(el) && el.getAttribute('aria-hidden') === 'true') return true;
                const style = el.style;
                if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
                if (!main || el === main || !main.contains(el)) {
                    const computed = getComputedStyle(el);
                    if (computed.display === 'none' || computed.visibility === 'hidden') return true;
                }
            }
            return false;
        }

        function getActiveChatGPTMain() {
            const mains = document.querySelectorAll('main');
            for (const main of mains) {
                if (!isElementHidden(main, main)) return main;
            }
            return mains[0] || null;
        }

        function readEntry(node) {
            if (isChatGPT) {
                const target = node.querySelector(chatGPTBubble) || node;
                const content = target.querySelector('.whitespace-pre-wrap') ||
                    node.querySelector('.whitespace-pre-wrap') || target;
                const searchContainer = target.closest(`[${chatGPTMessageIds}]`) ||
                    node.querySelector(`[${chatGPTMessageIds}]`);
                const searchIds = searchContainer?.getAttribute(chatGPTMessageIds)?.trim().split(/\s+/).filter(Boolean) || [];
                const messageId = node.getAttribute('data-message-id') ||
                    node.closest('[data-message-id]')?.getAttribute('data-message-id') ||
                    node.querySelector('[data-message-id]')?.getAttribute('data-message-id') || '';
                const turnId = node.closest('[data-turn-id]')?.getAttribute('data-turn-id') || '';
                const turnKey = target.closest('[data-turn-key]')?.getAttribute('data-turn-key') || '';
                const searchId = (messageId && searchIds.includes(messageId) ? messageId : searchIds[0]) || messageId || '';
                const primaryId = messageId || searchId || turnId || turnKey;
                const text = target.getAttribute('data-user-message-has-prompt') === 'false' ? '' :
                    normalizeText(content.innerText || content.textContent);
                return {
                    node, target, messageId, searchId, turnId, turnKey,
                    key: primaryId ? `star:chatgpt:${primaryId}` : '',
                    text: text || '图片或附件'
                };
            }

            const target = node.querySelector('.query-content[id^="user-query-content-"]') || node;
            return {
                node, target,
                key: target.id ? `star:gemini:${route}:${target.id}` : '',
                text: readGeminiQuestion(node)
            };
        }

        function clearHighlight() {
            highlightedNode?.classList.remove('gemini-toc-highlight');
            highlightedNode = null;
            clearTimeout(highlightTimer);
        }

        function renderSelection() {
            list.querySelector('[aria-current]')?.removeAttribute('aria-current');
            list.children[selectedIndex]?.firstElementChild.setAttribute('aria-current', 'location');
        }

        function sameMessage(entry, other) {
            if (entry.key && other.key) return entry.key === other.key;
            if (entry.messageId && other.messageId) return entry.messageId === other.messageId;
            if (entry.searchId && other.searchId) return entry.searchId === other.searchId;
            return entry.node && other.node && entry.node === other.node;
        }

        function resolveEntryIndex(index) {
            const intended = entries[index];
            const previousRoute = route;
            const sameList = updateIndex();
            if (!intended || route !== previousRoute) return -1;
            if (sameList && index < entries.length) return index;

            const byId = entries.findIndex((entry) => sameMessage(entry, intended));
            if (byId >= 0) return byId;
            return entries.findIndex((entry) => entry.text === intended.text);
        }

        function highlightQuestion(target) {
            clearHighlight();
            highlightedNode = target;
            highlightedNode.classList.add('gemini-toc-highlight');
            highlightTimer = setTimeout(clearHighlight, 1600);
        }

        function scrollToQuestion(target) {
            const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
            target.scrollIntoView({ behavior: instant ? 'instant' : 'smooth', block: 'center', inline: 'nearest' });
            highlightQuestion(target);
        }

        function hasScrollOverflowY(el) {
            if (!el || !el.isConnected) return false;
            const overflowY = getComputedStyle(el).overflowY;
            return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
        }

        function isScrollableY(el) {
            return hasScrollOverflowY(el) && el.scrollHeight > el.clientHeight + 1;
        }

        function findChatGPTScroller(main) {
            const root = main || getActiveChatGPTMain();
            if (root) {
                const timeline = root.querySelector('[data-app-action-timeline-scroll]');
                if (isScrollableY(timeline)) return timeline;

                const scrollRoot = root.querySelector('[data-scroll-root="true"]') ||
                    root.closest('[data-scroll-root="true"]');
                if (isScrollableY(scrollRoot)) return scrollRoot;

                const sample = root.querySelector('[data-message-author-role], [data-user-message-bubble], article');
                for (let el = sample?.parentElement; el && el !== document.documentElement; el = el.parentElement) {
                    if (isScrollableY(el)) return el;
                }

                const minWidth = Math.max(200, root.clientWidth * 0.5);
                let best = null;
                let bestScore = -1;
                for (const el of root.querySelectorAll('div, section')) {
                    if (el.clientWidth < minWidth || !isScrollableY(el)) continue;
                    const containsMessages = Boolean(el.querySelector('[data-message-author-role], article'));
                    const score = (containsMessages ? 1e9 : 0) + el.scrollHeight;
                    if (score > bestScore) {
                        best = el;
                        bestScore = score;
                    }
                }
                if (best) return best;

                if (document.scrollingElement &&
                    document.scrollingElement.scrollHeight > document.scrollingElement.clientHeight + 1) {
                    return document.scrollingElement;
                }
                if (hasScrollOverflowY(timeline)) return timeline;
                if (hasScrollOverflowY(scrollRoot)) return scrollRoot;
            }
            return document.querySelector(chatGPTScroller);
        }

        function resolveVisibleTarget(candidate) {
            if (!candidate || !candidate.isConnected) return null;
            const bubble = candidate.matches?.(chatGPTBubble) ? candidate :
                (candidate.querySelector?.(chatGPTBubble) || candidate);
            if (bubble.getClientRects().length) return bubble;
            const textNode = bubble.querySelector?.('.whitespace-pre-wrap') ||
                candidate.querySelector?.('.whitespace-pre-wrap');
            if (textNode?.getClientRects().length) return textNode;
            if (candidate.getClientRects().length) return candidate;
            return null;
        }

        function findChatGPTMessageTarget(scope, entry) {
            if (!scope || !entry) return null;
            if (entry.target && scope.contains(entry.target)) {
                const resolved = resolveVisibleTarget(entry.target);
                if (resolved) return resolved;
            }
            if (entry.node && scope.contains(entry.node)) {
                const resolved = resolveVisibleTarget(entry.node);
                if (resolved) return resolved;
            }

            if (entry.messageId) {
                const escaped = CSS.escape(entry.messageId);
                const el = scope.querySelector(`[data-message-id="${escaped}"]`);
                const resolved = resolveVisibleTarget(el);
                if (resolved) return resolved;
            }
            if (entry.searchId) {
                const escaped = CSS.escape(entry.searchId);
                const turn = scope.querySelector(`[${chatGPTMessageIds}~="${escaped}"]`);
                if (turn) {
                    const inner = turn.querySelector(`[data-message-id="${escaped}"]`) ||
                        turn.querySelector(chatGPTBubble) ||
                        turn.querySelector('[data-message-author-role="user"]') || turn;
                    const resolved = resolveVisibleTarget(inner);
                    if (resolved) return resolved;
                }
            }
            if (entry.turnId) {
                const escaped = CSS.escape(entry.turnId);
                const turn = scope.querySelector(`[data-turn-id="${escaped}"]`);
                if (turn) {
                    const inner = turn.querySelector(chatGPTBubble) ||
                        turn.querySelector('[data-message-author-role="user"]') || turn;
                    const resolved = resolveVisibleTarget(inner);
                    if (resolved) return resolved;
                }
            }
            if (entry.turnKey) {
                const escaped = CSS.escape(entry.turnKey);
                const turn = scope.querySelector(`[data-turn-key="${escaped}"]`);
                if (turn) {
                    const inner = turn.querySelector(chatGPTBubble) ||
                        turn.querySelector('[data-message-author-role="user"]') || turn;
                    const resolved = resolveVisibleTarget(inner);
                    if (resolved) return resolved;
                }
            }
            return null;
        }

        function requestChatGPTMessage(scroll, messageId) {
            // Let ChatGPT find a turn that the virtualized transcript hasn't mounted.
            if (!messageId) return;
            const originalURL = location.href;
            const url = new URL(originalURL);
            url.searchParams.set('messageId', messageId);
            const state = history.state;
            const key = crypto.randomUUID();
            const nextState = { ...state, key };
            const requestURL = url.href;
            const isPending = () => location.href === requestURL && history.state?.key === key;
            scroll.messageLink = {
                expiresAt: performance.now() + 2500,
                restore() {
                    if (isPending()) history.replaceState(state, '', originalURL);
                }
            };
            history.replaceState(nextState, '', url);
            window.dispatchEvent(new PopStateEvent('popstate', { state: nextState }));
        }

        function stopChatGPTScroll() {
            const scroll = activeScroll;
            if (!scroll) return;
            activeScroll = null;
            cancelAnimationFrame(scroll.frame);
            scroll.input.abort();
            scroll.messageLink?.restore();
        }

        function getChatGPTScrollController(scroller) {
            // Use the transcript's own scroll bookkeeping while it recycles distant turns.
            const fiberKey = Object.keys(scroller).find((name) => name.startsWith('__reactFiber$'));
            if (!fiberKey) return null;
            for (let fiber = scroller[fiberKey]; fiber; fiber = fiber.return) {
                const controller = fiber.memoizedProps?.value;
                if (typeof controller?.scrollToDistanceFromBottomPx === 'function' &&
                    typeof controller.getLastScrollDistanceFromBottomPx === 'function' &&
                    controller.getScrollElement?.() === scroller) {
                    return controller;
                }
            }
            return null;
        }

        function distanceToChatGPTQuestion(scroller, target) {
            const isRootScroller = scroller === document.scrollingElement || scroller === document.documentElement ||
                scroller === document.body;
            const viewportTop = isRootScroller ? 0 : scroller.getBoundingClientRect().top;
            const bubble = target.getBoundingClientRect();
            const zoom = scroller.currentCSSZoom || 1;
            const height = isRootScroller ? window.innerHeight : scroller.clientHeight;
            const clientTop = isRootScroller ? 0 : scroller.clientTop;
            return (bubble.top - viewportTop) / zoom - clientTop +
                (Math.min(bubble.height / zoom, height) - height) / 2;
        }

        function chatGPTSearchDirection(scroller, scope, entry, index) {
            const currentIndex = entries.findIndex((candidate) => sameMessage(entry, candidate));
            const targetIndex = currentIndex < 0 ? index : currentIndex;
            let nearestIndex = -1;
            let nearestDistance = Infinity;
            entries.forEach((candidate, candidateIndex) => {
                const target = findChatGPTMessageTarget(scope, candidate);
                if (!target) return;
                const distance = Math.abs(distanceToChatGPTQuestion(scroller, target));
                if (distance < nearestDistance) {
                    nearestIndex = candidateIndex;
                    nearestDistance = distance;
                }
            });
            if (nearestIndex >= 0) {
                return { direction: targetIndex < nearestIndex ? -1 : 1, known: true };
            }
            const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
            const currentRatio = scroller.scrollTop / maxScroll;
            const targetRatio = entries.length > 1 ? targetIndex / (entries.length - 1) : 0;
            return { direction: targetRatio < currentRatio ? -1 : 1, known: false };
        }

        function scrollChatGPT(entry, index, deadline) {
            const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
            const input = new AbortController();
            const scroll = { frame: 0, input, messageLink: null };
            activeScroll = scroll;

            const transcript = getActiveChatGPTMain();
            for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
                transcript?.addEventListener(event, stopChatGPTScroll, { passive: true, signal: input.signal });
            }
            window.addEventListener('blur', stopChatGPTScroll, { signal: input.signal });

            let scroller;
            let controller;
            let controllerTrusted = true;
            let animationStart;
            let duration;
            let previousEased = 0;
            let search;
            let lastDirection;

            function scrollBy(step, useController = true) {
                if (!scroller || !step) return;
                const beforeTop = scroller.scrollTop;
                const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
                const canMove = (step < 0 && beforeTop > 0.5) || (step > 0 && beforeTop < maxTop - 0.5);

                if (controller && controllerTrusted && useController) {
                    const actualFromBottom = Math.max(0, maxTop - beforeTop);
                    const reported = controller.getLastScrollDistanceFromBottomPx();
                    if (typeof reported === 'number' && Number.isFinite(reported) &&
                        Math.abs(reported - actualFromBottom) <= 80) {
                        controller.scrollToDistanceFromBottomPx(Math.max(0, reported - step), 'instant', 'user');
                        if (!canMove || Math.abs(step) < 2 || Math.abs(scroller.scrollTop - beforeTop) >= 0.5) {
                            return;
                        }
                    }
                    controllerTrusted = false;
                }

                scroller.scrollBy({ top: step, behavior: 'instant' });
                if (canMove && Math.abs(step) >= 2 && Math.abs(scroller.scrollTop - beforeTop) < 0.5) {
                    scroller.scrollTop = beforeTop + step;
                }
            }

            function searchForTarget(now, scope) {
                const height = scroller?.clientHeight;
                if (!height || scroller.scrollHeight <= height + 1) return false;
                if (!search || search.scroller !== scroller) {
                    const guess = lastDirection ? { direction: lastDirection, known: true } :
                        chatGPTSearchDirection(scroller, scope, entry, index);
                    search = {
                        scroller,
                        direction: guess.direction,
                        directionKnown: guess.known,
                        reversed: false,
                        deadline: now + chatGPTSearchBudget,
                        previousFrame: now - (reducedMotion ? 100 : 16),
                        speed: 0,
                        useController: true,
                        stalledSince: null
                    };
                }
                if (now >= search.deadline) return false;
                if (search.stalledSince !== null && now - search.stalledSince >= 260) {
                    if (!search.reversed && !search.directionKnown) {
                        search.direction = -search.direction;
                        search.reversed = true;
                        search.stalledSince = null;
                        search.speed = 0;
                    } else {
                        return false;
                    }
                }

                const elapsed = now - search.previousFrame;
                if (reducedMotion && elapsed < 100) return true;
                const seconds = Math.min(elapsed, 32) / 1000;
                search.previousFrame = now;
                search.speed = Math.min(9000, height * 12, search.speed + 14000 * seconds);
                // Advance in overlapping viewports so ChatGPT can mount turns along the way.
                const step = reducedMotion ? height * 0.85 : Math.min(height * 0.3, Math.max(1, search.speed * seconds));
                const previousTop = scroller.scrollTop;
                if (search.stalledSince !== null && now - search.stalledSince >= 80) search.useController = false;
                scrollBy(search.direction * step, search.useController);
                search.stalledSince = Math.abs(scroller.scrollTop - previousTop) < 0.5 ?
                    search.stalledSince ?? now : null;
                return true;
            }

            function finish(target) {
                stopChatGPTScroll();
                if (target?.isConnected) highlightQuestion(target);
            }

            function isTargetVisibleInViewport(target) {
                const bubble = target.getBoundingClientRect();
                const viewport = scroller && scroller !== document.scrollingElement ?
                    scroller.getBoundingClientRect() :
                    { top: 0, bottom: window.innerHeight };
                const visTop = Math.max(viewport.top, 0);
                const visBottom = Math.min(viewport.bottom, window.innerHeight);
                return bubble.bottom > visTop + 8 && bubble.top < visBottom - 8;
            }

            function move(now) {
                if (activeScroll !== scroll) return;
                if (route !== location.pathname) {
                    stopChatGPTScroll();
                    return;
                }

                const main = getActiveChatGPTMain();
                if (!scroller?.isConnected || !isScrollableY(scroller)) {
                    const nextScroller = findChatGPTScroller(main);
                    if (nextScroller !== scroller) {
                        scroller = nextScroller;
                        controller = scroller && getChatGPTScrollController(scroller);
                        controllerTrusted = true;
                    }
                }
                const scope = main || scroller;
                const target = findChatGPTMessageTarget(scope, entry);
                const messageLink = scroll.messageLink;
                const lookupId = entry.searchId || entry.messageId;
                if (!target) {
                    if (messageLink && now >= messageLink.expiresAt) {
                        stopChatGPTScroll();
                        return;
                    }
                    if (!messageLink && !searchForTarget(now, scope)) {
                        if (lookupId) {
                            requestChatGPTMessage(scroll, lookupId);
                        } else if (search && !search.reversed) {
                            search.direction = -search.direction;
                            search.reversed = true;
                            search.stalledSince = null;
                            search.speed = 0;
                        } else {
                            stopChatGPTScroll();
                            return;
                        }
                    }
                    animationStart = undefined;
                    scroll.frame = requestAnimationFrame(move);
                    return;
                }

                if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) {
                    target.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'center', inline: 'nearest' });
                    finish(target);
                    return;
                }
                const rawDistance = distanceToChatGPTQuestion(scroller, target);
                const top = scroller.scrollTop;
                const distance = Math.max(-top, Math.min(rawDistance, scroller.scrollHeight - scroller.clientHeight - top));
                if (Math.abs(distance) >= 1) lastDirection = Math.sign(distance);
                if (animationStart === undefined) {
                    animationStart = now;
                    const screens = Math.abs(distance) / Math.max(1, scroller.clientHeight);
                    const budget = Math.max(180, deadline - now);
                    duration = Math.min(budget, Math.max(220, 180 + screens * 120));
                    previousEased = 0;
                }
                if (reducedMotion || now >= animationStart + duration || Math.abs(distance) < 1) {
                    scrollBy(distance, false);
                    if (target.isConnected) {
                        if (!isTargetVisibleInViewport(target)) {
                            target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
                        }
                        finish(target);
                        return;
                    }
                    animationStart = undefined;
                } else {
                    const progress = Math.max(0, (now - animationStart) / duration);
                    const eased = progress * progress * (3 - 2 * progress);
                    // Recalculate the remaining distance when the transcript changes height.
                    scrollBy(distance * (eased - previousEased) / (1 - previousEased));
                    previousEased = eased;
                }
                scroll.frame = requestAnimationFrame(move);
            }

            move(performance.now());
        }

        function jumpToQuestion(index) {
            const deadline = performance.now() + chatGPTJumpBudget;
            const liveIndex = resolveEntryIndex(index);
            const entry = entries[liveIndex];
            if (!entry) return;

            stopChatGPTScroll();
            if (isChatGPT) scrollChatGPT(entry, liveIndex, deadline);
            else scrollToQuestion(entry.target);
            selectedIndex = liveIndex;
            renderSelection();
        }

        function isStarred(entry) {
            return entry.key ? GM_getValue(entry.key, false) : temporaryStars.has(entry.node);
        }

        function renderStar(row, button, starred) {
            row.toggleAttribute('data-starred', starred);
            button.setAttribute('aria-pressed', String(starred));
            button.textContent = starred ? '★' : '☆';
            button.title = starred ? '取消星标' : '加星标';
        }

        function toggleStar(index) {
            const liveIndex = resolveEntryIndex(index);
            const entry = entries[liveIndex];
            if (!entry) return;

            const starred = !isStarred(entry);
            if (entry.key) {
                if (starred) GM_setValue(entry.key, true);
                else GM_deleteValue(entry.key);
            } else if (starred) {
                temporaryStars.add(entry.node);
            } else {
                temporaryStars.delete(entry.node);
            }
            const row = list.children[liveIndex];
            renderStar(row, row.lastElementChild, starred);
        }

        function buildChatGPTEntriesFromHistory(convData, mounted, main) {
            const mountedById = new Map();
            for (const entry of mounted) {
                if (entry.messageId) mountedById.set(entry.messageId, entry);
                if (entry.searchId && !mountedById.has(entry.searchId)) mountedById.set(entry.searchId, entry);
            }

            // Inspect all mounted message IDs (user & assistant) in DOM order to detect
            // active branch switches and newly sent / edited prompts.
            const domMessageIds = [];
            if (main) {
                const seenDomIds = new Set();
                for (const el of main.querySelectorAll(`[data-message-id], [${chatGPTMessageIds}]`)) {
                    if (isElementHidden(el, main)) continue;
                    const mid = el.getAttribute('data-message-id');
                    if (mid && !seenDomIds.has(mid)) {
                        seenDomIds.add(mid);
                        domMessageIds.push(mid);
                    }
                    const sids = el.getAttribute(chatGPTMessageIds);
                    if (sids) {
                        for (const sid of sids.trim().split(/\s+/)) {
                            if (sid && !seenDomIds.has(sid)) {
                                seenDomIds.add(sid);
                                domMessageIds.push(sid);
                            }
                        }
                    }
                }
            }

            const isOnPath = (leafId, targetId) => {
                const seen = new Set();
                for (let id = leafId; id && !seen.has(id); id = convData.nodes.get(id)?.parent) {
                    seen.add(id);
                    if (id === targetId) return true;
                }
                return false;
            };

            const walkToLeaf = (startId) => {
                let id = startId;
                const seen = new Set();
                while (id && !seen.has(id)) {
                    seen.add(id);
                    const children = convData.nodes.get(id)?.children;
                    if (!children?.length) break;
                    id = children[children.length - 1];
                }
                return id;
            };

            let anchorNodeId = '';
            for (let i = domMessageIds.length - 1; i >= 0; i--) {
                const nodeId = convData.nodeByMessageId.get(domMessageIds[i]);
                if (nodeId) {
                    anchorNodeId = nodeId;
                    break;
                }
            }
            if (anchorNodeId && !isOnPath(convData.currentNode, anchorNodeId)) {
                convData.currentNode = walkToLeaf(anchorNodeId);
            }

            // Integrate newly sent or edited user prompts that aren't in the fetched mapping yet.
            const pendingUnkeyed = [];
            for (let i = 0; i < mounted.length; i++) {
                const entry = mounted[i];
                const id = entry.messageId || entry.searchId;
                if (!id) {
                    const prevId = i > 0 ? (mounted[i - 1].messageId || mounted[i - 1].searchId) : '';
                    pendingUnkeyed.push({ entry, afterId: prevId });
                    continue;
                }
                if (convData.nodeByMessageId.has(id)) continue;

                const existingSynId = entry.node && convData.syntheticByDom.get(entry.node);
                if (existingSynId && convData.nodes.has(existingSynId)) {
                    const synNode = convData.nodes.get(existingSynId);
                    if (synNode.messageId && convData.nodeByMessageId.get(synNode.messageId) === existingSynId) {
                        convData.nodeByMessageId.delete(synNode.messageId);
                    }
                    synNode.messageId = id;
                    synNode.text = entry.text;
                    convData.nodeByMessageId.set(id, existingSynId);
                    rememberKeyOwner(`star:chatgpt:${id}`, convData.id);
                    continue;
                }

                let parentNodeId = '';
                const domIndex = domMessageIds.indexOf(id);
                for (let j = domIndex - 1; j >= 0; j--) {
                    const candidate = convData.nodeByMessageId.get(domMessageIds[j]);
                    if (candidate) {
                        parentNodeId = candidate;
                        break;
                    }
                }
                if (!parentNodeId) {
                    parentNodeId = anchorNodeId ? convData.currentNode : (domIndex === 0 ? convData.rootId : convData.currentNode);
                }

                const synId = `syn:${id}`;
                const synNode = {
                    id: synId,
                    parent: parentNodeId || null,
                    children: [],
                    messageId: id,
                    isUserPrompt: true,
                    text: entry.text
                };
                convData.nodes.set(synId, synNode);
                if (parentNodeId && convData.nodes.has(parentNodeId)) {
                    convData.nodes.get(parentNodeId).children.push(synId);
                }
                convData.nodeByMessageId.set(id, synId);
                if (entry.node) convData.syntheticByDom.set(entry.node, synId);
                convData.currentNode = synId;
                rememberKeyOwner(`star:chatgpt:${id}`, convData.id);
            }

            const path = [];
            const seen = new Set();
            for (let id = convData.currentNode; id && !seen.has(id); id = convData.nodes.get(id)?.parent) {
                seen.add(id);
                const node = convData.nodes.get(id);
                if (node?.isUserPrompt) path.push(node);
            }
            path.reverse();

            const result = path.map((node) => {
                const live = node.messageId ? mountedById.get(node.messageId) : null;
                if (live) {
                    return {
                        ...live,
                        messageId: live.messageId || node.messageId,
                        searchId: live.searchId || node.messageId,
                        key: live.key || (node.messageId ? `star:chatgpt:${node.messageId}` : ''),
                        text: (live.text && live.text !== '图片或附件') ? live.text : (node.text || live.text)
                    };
                }
                return {
                    node: null,
                    target: null,
                    messageId: node.messageId,
                    searchId: node.messageId,
                    turnId: '',
                    turnKey: '',
                    key: node.messageId ? `star:chatgpt:${node.messageId}` : '',
                    text: node.text || '图片或附件'
                };
            });

            for (const { entry, afterId } of pendingUnkeyed) {
                const pos = afterId ? result.findIndex((item) =>
                    item.messageId === afterId || item.searchId === afterId) : -1;
                if (pos >= 0) result.splice(pos + 1, 0, entry);
                else result.push(entry);
            }
            return result;
        }

        function mergeChatGPTQuestions(mounted, scrollTop) {
            if (!mounted.length) return rememberedQuestions.slice();
            // Match overlapping turns to keep their order as ChatGPT recycles the transcript.
            const known = new Set(rememberedQuestions.map(({ key }) => key).filter(Boolean));
            const live = new Map();
            const before = new Map();
            let insertions = [];
            let lastMatch = '';
            for (const entry of mounted) {
                if (!entry.key || !known.has(entry.key)) {
                    insertions.push(entry);
                    continue;
                }
                before.set(entry.key, insertions);
                insertions = [];
                live.set(entry.key, entry);
                lastMatch = entry.key;
            }

            const merged = lastMatch ? rememberedQuestions.flatMap((entry) => [
                ...(before.get(entry.key) || []),
                live.get(entry.key) || entry,
                ...(entry.key === lastMatch ? insertions : [])
            ]) : scrollTop < lastScrollTop ?
                [...mounted, ...rememberedQuestions] : [...rememberedQuestions, ...mounted];

            lastScrollTop = scrollTop;
            rememberedQuestions = merged
                .filter(({ key }) => Boolean(key))
                .map(({ key, messageId, searchId, turnId, turnKey, text }) => ({
                    key, messageId, searchId, turnId, turnKey, text, node: null, target: null
                }));
            return merged;
        }

        function updateIndex() {
            if (!container.isConnected) document.body.append(container);

            const nextRoute = location.pathname;
            const routeChanged = route !== nextRoute;
            const nextConvId = isChatGPT ? getChatGPTConversationId(nextRoute) : '';
            if (routeChanged) {
                if (isChatGPT && lastChatGPTConvId && lastChatGPTConvId !== nextConvId) {
                    for (const oldNode of lastChatGPTMountedNodes) chatGPTNodeOwner.set(oldNode, lastChatGPTConvId);
                    for (const oldEntry of entries) rememberKeyOwner(oldEntry.key, lastChatGPTConvId);
                }
                stopChatGPTScroll();
                clearHighlight();
                temporaryStars = new WeakSet();
                rememberedQuestions = [];
                lastScrollTop = 0;
            }
            route = nextRoute;

            const chatGPTChat = isChatGPT && chatGPTPath.test(route);
            const main = chatGPTChat ? getActiveChatGPTMain() : null;
            const scroller = chatGPTChat ? findChatGPTScroller(main) : null;
            const rawNodes = isChatGPT ?
                (chatGPTChat && main ? main.querySelectorAll(`:is(${querySelector}):not([data-message-author-role="assistant"] *)`) : []) :
                document.querySelectorAll(querySelector);

            let mounted = Array.from(rawNodes)
                .filter((node) => !node.parentElement?.closest(querySelector) &&
                    (isChatGPT ? !isElementHidden(node, main) : !node.closest('[hidden], [aria-hidden="true"]')))
                .map(readEntry);

            if (isChatGPT) {
                // During SPA navigation, ChatGPT may keep the previous chat's DOM mounted
                // while the new conversation is fetching. If any mounted node belongs to a
                // different conversation, ignore the entire transitioning DOM for this frame.
                const hasForeignNode = mounted.some((entry) => {
                    const nodeOwner = chatGPTNodeOwner.get(entry.node);
                    if (nodeOwner && nodeOwner !== nextConvId) return true;
                    const keyOwner = entry.key && chatGPTKeyOwner.get(entry.key);
                    return Boolean(keyOwner && keyOwner !== nextConvId);
                });
                if (hasForeignNode) {
                    mounted = [];
                } else {
                    lastChatGPTMountedNodes = mounted.map(({ node }) => node);
                    if (nextConvId) {
                        for (const entry of mounted) {
                            chatGPTNodeOwner.set(entry.node, nextConvId);
                            rememberKeyOwner(entry.key, nextConvId);
                        }
                    }
                }
                lastChatGPTConvId = nextConvId;
            }

            let next;
            if (chatGPTChat) {
                const convData = nextConvId ? chatGPTConversations.get(nextConvId) : null;
                if (convData) {
                    next = buildChatGPTEntriesFromHistory(convData, mounted, main);
                } else if (scroller || rememberedQuestions.length) {
                    next = mergeChatGPTQuestions(mounted, scroller?.scrollTop ?? lastScrollTop);
                } else {
                    next = mounted;
                }
            } else {
                next = mounted;
            }

            const sameList = !routeChanged && next.length === entries.length &&
                next.every((entry, index) => entry.text === entries[index].text &&
                    entry.key === entries[index].key && (entry.key || entry.node === entries[index].node));
            const previousSelection = entries[selectedIndex];
            const nextSelection = routeChanged || !previousSelection ? -1 :
                next.findIndex((entry) => sameMessage(entry, previousSelection));
            entries = next;
            if (sameList) return true;

            selectedIndex = nextSelection;
            const focused = document.activeElement;
            const focusedIndex = Array.prototype.indexOf.call(list.children, focused?.parentElement);
            const focusedStar = focused?.classList.contains('gemini-toc-star');
            if (isChatGPT) {
                container.hidden = entries.length === 0;
                if (container.hidden) setPanelOpen(false);
            }
            toggle.textContent = `提问目录 · ${entries.length}`;
            empty.hidden = entries.length > 0;
            list.hidden = entries.length === 0;

            const rows = entries.map((entry, index) => {
                const row = document.createElement('li');
                const button = makeButton('');
                button.className = 'gemini-toc-jump';
                button.title = entry.text;
                const number = document.createElement('span');
                number.className = 'gemini-toc-index';
                number.textContent = `${index + 1}.`;
                const summary = document.createElement('span');
                summary.className = 'gemini-toc-summary';
                summary.textContent = entry.text;
                button.append(number, summary);
                button.addEventListener('click', () => jumpToQuestion(index));
                const star = makeButton('');
                star.className = 'gemini-toc-star';
                star.setAttribute('aria-label', `第 ${index + 1} 条提问的星标`);
                renderStar(row, star, isStarred(entry));
                star.addEventListener('click', () => toggleStar(index));
                row.append(button, star);
                return row;
            });
            list.replaceChildren(...rows);
            renderSelection();

            if (focusedIndex >= 0) {
                const focusTarget = (!routeChanged && rows[focusedIndex]?.children[focusedStar ? 1 : 0]) || toggle;
                focusTarget.focus({ preventScroll: true });
            }
            return false;
        }

        let updatePending = false;
        function scheduleUpdate() {
            if (updatePending) return;
            updatePending = true;
            requestAnimationFrame(() => {
                updatePending = false;
                updateIndex();
            });
        }
        notifyUpdate = scheduleUpdate;

        function affectsQuestions(change) {
            if (container.contains(change.target)) return false;
            if (isChatGPT && (change.attributeName === 'data-message-author-role' ||
                change.attributeName === 'data-user-message-bubble')) return true;
            const element = change.target instanceof Element ? change.target : change.target.parentElement;
            if (element?.closest(querySelector)) return true;
            if (change.type === 'attributes') return Boolean(element?.querySelector(querySelector));
            return [...change.addedNodes, ...change.removedNodes].some((node) =>
                node instanceof Element && (node.matches(querySelector) || node.querySelector(querySelector)));
        }

        new MutationObserver((changes) => {
            if (!container.isConnected || route !== location.pathname || changes.some(affectsQuestions)) {
                scheduleUpdate();
            }
        }).observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: isChatGPT ?
                ['hidden', 'aria-hidden', 'inert', 'data-message-author-role', 'data-user-message-bubble',
                    'data-user-message-has-prompt', 'data-message-id', 'data-turn-id', chatGPTMessageIds,
                    'data-turn-key'] :
                ['hidden', 'aria-hidden', 'id']
        });
        window.navigation?.addEventListener('currententrychange', scheduleUpdate);
        window.addEventListener('popstate', scheduleUpdate);

        updateIndex();
    }

    if (document.readyState === 'loading' || !document.body) {
        window.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
