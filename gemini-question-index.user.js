// ==UserScript==
// @name         Gemini 对话侧边快速索引
// @name:en      Gemini Question Index
// @namespace    http://tampermonkey.net/
// @version      1.5.3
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
// @sandbox      raw
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const isChatGPT = location.hostname === 'chatgpt.com';
    const chatGPTBubble = '[data-user-message-bubble], .user-message-bubble';
    const chatGPTMessageIds = 'data-chatgpt-search-message-ids';
    const chatGPTScroller = 'main [data-app-action-timeline-scroll]';
    const querySelector = isChatGPT ? '[data-message-author-role="user"], [data-user-message-bubble]' :
        'user-query, [data-test-id="user-query"], [data-testid="user-query"], .user-query-container';
    const chatGPTPath = /^\/(?:$|(?:g\/g-[^/]+\/)?c\/[^/]+\/?$)/;
    const container = document.createElement('div');
    container.id = 'gemini-toc-container';
    if (document.getElementById(container.id)) return;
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

    function normalizeText(text) {
        return (text || '').replace(/\s+/g, ' ').trim();
    }

    let route = '';
    let entries = [];
    let selectedIndex = -1;
    let highlightedNode;
    let highlightTimer;
    let pendingChatGPTJump;
    let activeScroll;
    let rememberedQuestions = [];
    let lastScrollTop = 0;
    let temporaryStars = new WeakSet();

    function readEntry(node) {
        if (isChatGPT) {
            const target = node.querySelector(chatGPTBubble) || node;
            const content = target.querySelector('.whitespace-pre-wrap') || target;
            const searchId = target.closest(`[${chatGPTMessageIds}]`)
                ?.getAttribute(chatGPTMessageIds).trim().split(/\s+/)[0];
            const messageId = node.closest('[data-message-id]')?.getAttribute('data-message-id') ||
                searchId || node.closest('[data-turn-id]')?.getAttribute('data-turn-id') ||
                target.closest('[data-turn-key]')?.getAttribute('data-turn-key');
            const text = target.getAttribute('data-user-message-has-prompt') === 'false' ? '' :
                normalizeText(content.innerText || content.textContent);
            return {
                node, target, searchId,
                key: messageId ? `star:chatgpt:${messageId}` : '',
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
        return entry.key ? entry.key === other.key : entry.node === other.node;
    }

    function resolveEntryIndex(index) {
        const intended = entries[index];
        const previousRoute = route;
        const sameList = updateIndex();
        if (!intended || route !== previousRoute) return -1;

        return sameList ? index : entries.findIndex((entry) =>
            sameMessage(entry, intended) && entry.text === intended.text);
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

    function cancelChatGPTJump() {
        const jump = pendingChatGPTJump;
        if (!jump) return;
        pendingChatGPTJump = null;
        clearTimeout(jump.timer);
        if (location.href === jump.requestURL && history.state?.key === jump.key) {
            history.replaceState(jump.state, '', jump.originalURL);
        }
    }

    function chatGPTMessageSelector(searchId) {
        return `[${chatGPTMessageIds}~="${CSS.escape(searchId)}"] :is(${chatGPTBubble})`;
    }

    function jumpToChatGPTMessage(entry) {
        // ChatGPT's message link can place a turn even when the transcript unmounts its DOM.
        const originalURL = location.href;
        const url = new URL(originalURL);
        url.searchParams.set('messageId', entry.searchId);
        const state = history.state;
        const key = crypto.randomUUID();
        const nextState = { ...state, key };
        const jump = { originalURL, requestURL: url.href, state, key, timer: 0 };
        const deadline = performance.now() + 2500;
        pendingChatGPTJump = jump;
        history.replaceState(nextState, '', url);
        window.dispatchEvent(new PopStateEvent('popstate', { state: nextState }));

        function waitForMessage() {
            if (location.pathname !== url.pathname) {
                cancelChatGPTJump();
                return;
            }
            if (location.href !== jump.requestURL || history.state?.key !== key) {
                const target = document.querySelector(`main ${chatGPTMessageSelector(entry.searchId)}`);
                if (target) {
                    cancelChatGPTJump();
                    highlightQuestion(target);
                    return;
                }
            }
            if (performance.now() >= deadline) {
                cancelChatGPTJump();
                if (entry.target?.isConnected) scrollToQuestion(entry.target);
                return;
            }
            jump.timer = setTimeout(waitForMessage, 50);
        }

        waitForMessage();
    }

    function stopChatGPTScroll() {
        if (activeScroll) {
            cancelAnimationFrame(activeScroll.frame);
            activeScroll.input.abort();
            activeScroll = null;
        }
        cancelChatGPTJump();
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

    function scrollChatGPT(entry, index) {
        const scroller = document.querySelector(chatGPTScroller);
        if (!scroller || matchMedia('(prefers-reduced-motion: reduce)').matches) {
            jumpToChatGPTMessage(entry);
            return;
        }

        function distanceTo(target) {
            const viewport = scroller.getBoundingClientRect();
            const bubble = target.getBoundingClientRect();
            return (bubble.top - viewport.top + (Math.min(bubble.height, viewport.height) - viewport.height) / 2) /
                (scroller.currentCSSZoom || 1);
        }

        let nearestIndex = selectedIndex;
        let nearestDistance = Infinity;
        entries.forEach(({ target }, candidateIndex) => {
            if (!target?.isConnected) return;
            const distance = Math.abs(distanceTo(target));
            if (distance < nearestDistance) {
                nearestIndex = candidateIndex;
                nearestDistance = distance;
            }
        });
        const controller = getChatGPTScrollController(scroller);
        const selector = chatGPTMessageSelector(entry.searchId);
        const input = new AbortController();
        const scroll = { frame: 0, input };
        activeScroll = scroll;

        for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
            scroller.addEventListener(event, stopChatGPTScroll, { passive: true, signal: input.signal });
        }
        window.addEventListener('blur', stopChatGPTScroll, { signal: input.signal });

        let direction = index < nearestIndex ? -1 : 1;
        let speed = 0;
        let stoppedFrames = 0;
        let alignedFrames = 0;
        const started = performance.now();
        let previousFrame = started;

        function move(now) {
            if (!scroller.isConnected || route !== location.pathname) {
                stopChatGPTScroll();
                return;
            }

            const target = scroller.querySelector(selector);
            const distance = target ? distanceTo(target) : direction * Infinity;
            const remaining = Math.abs(distance);
            alignedFrames = remaining < 2 ? alignedFrames + 1 : 0;

            if (alignedFrames >= 3 || stoppedFrames >= 12 || (!controller && now - started > 12000)) {
                stopChatGPTScroll();
                const viewport = scroller.getBoundingClientRect();
                const bubble = target?.getBoundingClientRect();
                if (bubble && bubble.bottom > viewport.top && bubble.top < viewport.bottom) highlightQuestion(target);
                else jumpToChatGPTMessage(entry);
                return;
            }

            const seconds = Math.min((now - previousFrame) / 1000, .032);
            previousFrame = now;
            if (remaining >= 2) {
                const nextDirection = Math.sign(distance);
                if (nextDirection !== direction) speed = 0;
                direction = nextDirection;
                const viewportHeight = scroller.clientHeight;
                const distanceInScreens = remaining / Math.max(1, viewportHeight);
                const longJumpBoost = 1 + 0.65 * Math.min(1, Math.max(0, (distanceInScreens - 1) / 4));
                const brakingSpeed = Math.sqrt(remaining) * 50 * longJumpBoost;
                speed = Math.min(9000, viewportHeight * 12, brakingSpeed, speed + 14000 * seconds);
                const frameStep = Math.min(speed * seconds, viewportHeight * 0.3);
                const step = direction * Math.min(remaining, Math.max(1, frameStep));
                const before = scroller.scrollTop;
                if (controller) {
                    const fromBottom = controller.getLastScrollDistanceFromBottomPx();
                    controller.scrollToDistanceFromBottomPx(fromBottom - step, 'instant', 'user');
                } else {
                    scroller.scrollBy({ top: step, behavior: 'instant' });
                }
                stoppedFrames = Math.abs(scroller.scrollTop - before) < .25 ? stoppedFrames + 1 : 0;
            }
            scroll.frame = requestAnimationFrame(move);
        }

        scroll.frame = requestAnimationFrame(move);
    }

    function jumpToQuestion(index) {
        const liveIndex = resolveEntryIndex(index);
        const entry = entries[liveIndex];
        if (!entry) return;

        stopChatGPTScroll();
        if (entry.searchId) scrollChatGPT(entry, liveIndex);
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

    function mergeChatGPTQuestions(mounted, scrollTop) {
        // Match overlapping turns to keep their order as ChatGPT recycles the transcript.
        const known = new Set(rememberedQuestions.map(({ key }) => key));
        const live = new Map();
        const before = new Map();
        let insertions = [];
        let lastMatch;
        for (const entry of mounted) {
            if (!known.has(entry.key)) {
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

        if (mounted.length) lastScrollTop = scrollTop;
        rememberedQuestions = merged.filter(({ searchId }) => searchId)
            .map(({ key, searchId, text }) => ({ key, searchId, text, node: null, target: null }));
        return merged;
    }

    function updateIndex() {
        if (!container.isConnected) document.body.append(container);

        const nextRoute = location.pathname;
        const routeChanged = route !== nextRoute;
        route = nextRoute;
        if (routeChanged) {
            stopChatGPTScroll();
            clearHighlight();
            temporaryStars = new WeakSet();
            rememberedQuestions = [];
            lastScrollTop = 0;
        }
        const chatGPTChat = isChatGPT && chatGPTPath.test(route);
        const scroller = chatGPTChat && route !== '/' ? document.querySelector(chatGPTScroller) : null;
        const nodes = isChatGPT && !chatGPTChat ? [] :
            document.querySelectorAll(isChatGPT ?
                `main :is(${querySelector}):not([data-message-author-role="assistant"] *)` : querySelector);
        const mounted = Array.from(nodes)
            .filter((node) => !node.parentElement?.closest(querySelector) && !node.closest('[hidden], [aria-hidden="true"]'))
            .map(readEntry);
        const next = chatGPTChat && (scroller || rememberedQuestions.length) ?
            mergeChatGPTQuestions(mounted, scroller?.scrollTop ?? lastScrollTop) : mounted;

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
            ['hidden', 'aria-hidden', 'data-message-author-role', 'data-user-message-bubble',
                'data-user-message-has-prompt', 'data-message-id', 'data-turn-id', chatGPTMessageIds,
                'data-turn-key'] :
            ['hidden', 'aria-hidden', 'id']
    });
    window.navigation?.addEventListener('currententrychange', scheduleUpdate);
    window.addEventListener('popstate', scheduleUpdate);

    updateIndex();
})();
