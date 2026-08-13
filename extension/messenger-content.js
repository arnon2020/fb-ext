(() => {
  "use strict";

  const CHAT_WAIT_MS = 6000;
  const COMPOSER_WAIT_MS = 2000;
  const SEND_WAIT_MS = 2500;
  let chatCache = [];
  let refreshTimer;

  function clean(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function hrefId(href) {
    const match = String(href || "").match(/\/t\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  function visible(node) {
    return Boolean(node) && (typeof node.getClientRects !== "function" || node.getClientRects().length > 0);
  }

  function first(root, selectors) {
    for (const selector of selectors) {
      const node = root?.querySelector?.(selector);
      if (node) return node;
    }
    return null;
  }

  function unreadCountFromLabel(value) {
    const label = clean(value);
    const patterns = [
      /(?:chat|chats|แชท)\s*[·,:-]?\s*(\d[\d,.]*)\s*(?:unread|ยังไม่ได้อ่าน)/i,
      /(?:chat|chats|แชท).*?(?:unread|ยังไม่ได้อ่าน)\s*(\d[\d,.]*)/i
    ];
    for (const pattern of patterns) {
      const match = label.match(pattern);
      if (match) return Number(match[1].replaceAll(",", "")) || 0;
    }
    return 0;
  }

  function unreadMessageCount(doc = document) {
    let largest = 0;
    for (const node of doc.querySelectorAll("[aria-label]")) {
      largest = Math.max(largest, unreadCountFromLabel(node.getAttribute?.("aria-label")));
    }
    return largest;
  }

  function rowIsUnread(row, link) {
    const labels = [row, link, ...Array.from(row.querySelectorAll?.("[aria-label]") || [])]
      .map((node) => clean(node?.getAttribute?.("aria-label"))).join(" ");
    if (/(?:unread|ยังไม่ได้อ่าน)/i.test(labels)) return true;
    if (row.getAttribute?.("data-unread") === "true") return true;
    const view = row.ownerDocument?.defaultView;
    if (typeof view?.getComputedStyle !== "function") return false;
    return Array.from(row.querySelectorAll?.("span") || []).some((node) => {
      if (clean(node.textContent)) return false;
      const style = view.getComputedStyle(node);
      const rect = node.getBoundingClientRect?.();
      return rect?.width >= 6 && rect.width <= 14 && rect.height >= 6 && rect.height <= 14 &&
        Number.parseFloat(style.borderRadius) >= rect.width && style.backgroundColor !== "rgba(0, 0, 0, 0)";
    });
  }

  function extractChats(doc = document) {
    const listRoot = first(doc, [
      "[data-pagelet='MWThreadListContent']",
      "[data-pagelet='MWInboxHomeRootInbox']",
      "[data-pagelet='MWChatList']",
      "[aria-label='Chats']",
      "[role='grid']",
      "[role='navigation']"
    ]) || doc;
    let links = Array.from(listRoot.querySelectorAll("a[href*='/t/']"));
    if (!links.length && listRoot !== doc) {
      links = Array.from(doc.querySelectorAll("a[href*='/t/']"));
    }
    const seen = new Set();
    const chats = links.map((link) => {
      const row = link.closest?.("[data-pagelet='MWThreadListThreadListRow'], [role='row'], [role='listitem']") || link;
      const label = clean(link.getAttribute?.("aria-label"));
      const parts = Array.from(row.querySelectorAll?.("span[dir='auto'], div[dir='auto']") || [])
        .map((node) => clean(node.textContent)).filter(Boolean);
      const usefulLabel = /^(?:chat(?:\s|·|:)|แชท)/i.test(label) ? "" : label;
      const name = usefulLabel || parts[0] || clean(link.textContent);
      const preview = parts.find((part) => part !== name && part !== "·") || "";
      return { id: hrefId(link.href), name, preview, href: link.href, unread: rowIsUnread(row, link) };
    }).filter((chat) => {
      if (!chat.id || seen.has(chat.id)) return false;
      seen.add(chat.id);
      return true;
    });
    chatCache = chats;
    return chats;
  }

  function contactsFromChats(chats = chatCache) {
    return chats.map(({ id, name }) => ({ id, name }));
  }

  function messageContainer(doc = document) {
    const main = first(doc, ["[role='main']"]) || doc;
    return first(main, [
      "[role='log']",
      "[aria-label='Messages']",
      "[data-testid='message-container']",
      "[data-scope='messages_table']"
    ]);
  }

  function messageMetadata(label) {
    const thai = label.match(/^เมื่อ\s+(.+?),\s*([^:]+?)(?::|$)/);
    if (thai) return { timestamp: clean(thai[1]), sender: clean(thai[2]) };
    const english = label.match(/^(?:sent|delivered)\s+(.+?),\s*([^:]+?)(?::|$)/i);
    if (english) return { timestamp: clean(english[1]), sender: clean(english[2]) };
    const sender = label.match(/^([^:,]+)(?:,|:)/);
    return { timestamp: "", sender: clean(sender?.[1]) };
  }

  function extractMessages(doc = document) {
    const main = first(doc, ["[role='main']"]) || doc;
    const container = messageContainer(doc);
    let nodes = [];

    // A known message container is authoritative. Never widen to role=main
    // merely because one of its child selector variants is absent.
    if (container) {
      for (const selector of ["[role='article']", "[data-message-id]", "[role='row']", "[role='listitem']", "[role='gridcell']"]) {
        nodes = Array.from(container.querySelectorAll(selector));
        if (nodes.length) break;
      }
      if (!nodes.length) nodes = Array.from(container.querySelectorAll("div[dir='auto']"));
    } else {
      nodes = Array.from(main.querySelectorAll("[role='row']"));
      if (!nodes.length) nodes = Array.from(main.querySelectorAll("div[dir='auto']"));
    }

    const seen = new Set();
    return nodes.map((node, index) => {
      const textNodes = node.matches?.("div[dir='auto']")
        ? [node]
        : Array.from(node.querySelectorAll?.("div[dir='auto']") || [])
          .filter((item) => !item.querySelector?.("div[dir='auto']"));
      const text = clean(textNodes.map((item) => item.textContent).join(" "));
      const scope = first(node, ["[data-scope='messages_table'][aria-label]", "[data-scope='messages_table']"]);
      const label = clean(node.getAttribute?.("aria-label") || scope?.getAttribute?.("aria-label"));
      const metadata = messageMetadata(label);
      const timeNode = node.querySelector?.("time, abbr, [data-tooltip-content]");
      const timestamp = clean(timeNode?.getAttribute?.("datetime") || timeNode?.getAttribute?.("data-tooltip-content") || timeNode?.textContent) || metadata.timestamp;
      const id = node.getAttribute?.("data-message-id")
        || node.querySelector?.("[data-message-id]")?.getAttribute?.("data-message-id")
        || `visible-${index}`;
      return text ? { id, sender: metadata.sender, text, timestamp, ariaLabel: label } : null;
    }).filter((message) => {
      if (!message) return false;
      const key = `${message.id}\u0000${message.sender}\u0000${message.text}\u0000${message.timestamp}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function findChatLink(chatId, doc = document) {
    if (!chatId) return null;
    return Array.from(doc.querySelectorAll("a[href*='/t/']"))
      .find((link) => hrefId(link.href) === String(chatId)) || null;
  }

  function resolveChat(params, doc = document) {
    const hasId = typeof params?.chat_id === "string" && params.chat_id.trim() !== "";
    const hasName = typeof params?.chat_name === "string" && params.chat_name.trim() !== "";
    if (hasId === hasName) throw new Error("Exactly one of chat_id or chat_name is required");
    const chats = extractChats(doc);
    if (hasId) {
      const wanted = params.chat_id.trim();
      const chat = chats.find((candidate) => candidate.id === wanted);
      if (!chat) throw new Error(`Conversation not visible in the conversation list: ${wanted}`);
      return chat;
    }
    const wanted = clean(params.chat_name).toLocaleLowerCase();
    const matches = chats.filter((candidate) => clean(candidate.name).toLocaleLowerCase() === wanted);
    if (!matches.length) throw new Error(`No visible conversation named: ${clean(params.chat_name)}`);
    if (matches.length > 1) throw new Error(`Multiple visible conversations are named: ${clean(params.chat_name)}; use chat_id`);
    return matches[0];
  }

  function waitFor(predicate, timeoutMs, description) {
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const check = () => {
        let value;
        try { value = predicate(); } catch (_error) { value = false; }
        if (value) return resolve(value);
        if (Date.now() - started >= timeoutMs) return reject(new Error(`Timed out waiting for ${description}`));
        setTimeout(check, 50);
      };
      check();
    });
  }

  async function selectChat(chatId, env = { document, location }) {
    const wanted = String(chatId || "");
    if (!wanted || hrefId(env.location.href) === wanted) return;
    const link = findChatLink(wanted, env.document);
    if (!link) throw new Error(`Conversation not visible in the conversation list: ${wanted}`);
    const previousContainer = messageContainer(env.document);
    link.click();
    await waitFor(() => {
      if (hrefId(env.location.href) !== wanted) return false;
      const currentLink = findChatLink(wanted, env.document);
      const selected = currentLink?.getAttribute?.("aria-current") === "page"
        || currentLink?.getAttribute?.("aria-selected") === "true";
      const currentContainer = messageContainer(env.document);
      const replaced = Boolean(currentContainer) && currentContainer !== previousContainer;
      return selected || replaced;
    }, CHAT_WAIT_MS, `Messenger conversation ${wanted} to finish loading`);
  }

  async function openChat(params, env = { document, location }) {
    const chat = resolveChat(params, env.document);
    await selectChat(chat.id, env);
    return { success: true, chat: { id: chat.id, name: chat.name }, url: env.location.href };
  }

  function findComposer(doc = document) {
    const selectors = [
      "[role='textbox'][contenteditable='true'][aria-label*='Message']",
      "[role='textbox'][contenteditable='true'][aria-label*='message']",
      "textarea[aria-label*='Message']",
      "[role='textbox'][contenteditable='true']",
      "textarea"
    ];
    for (const selector of selectors) {
      const node = doc.querySelector(selector);
      if (visible(node)) return node;
    }
    return null;
  }

  function inputEvent(node, type, init = {}) {
    const view = node.ownerDocument?.defaultView || globalThis;
    const EventType = type === "beforeinput" || type === "input" ? view.InputEvent : view.Event;
    try { return new EventType(type, { bubbles: true, composed: true, ...init }); }
    catch (_error) { return new view.Event(type, { bubbles: true }); }
  }

  function setComposerText(composer, text) {
    composer.focus();
    const tag = clean(composer.tagName).toUpperCase();
    if (tag === "TEXTAREA" || tag === "INPUT") {
      const view = composer.ownerDocument?.defaultView || globalThis;
      const prototype = tag === "TEXTAREA" ? view.HTMLTextAreaElement?.prototype : view.HTMLInputElement?.prototype;
      const setter = prototype && Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(composer, text);
      else composer.value = text;
      composer.dispatchEvent(inputEvent(composer, "input", { inputType: "insertText", data: text }));
      composer.dispatchEvent(inputEvent(composer, "change"));
    } else {
      const doc = composer.ownerDocument || document;
      // execCommand emits the browser's native beforeinput/input sequence, which
      // Lexical consumes as one controlled edit. Dispatching those events again
      // makes Messenger insert the same text multiple times.
      const selection = doc.getSelection?.();
      const range = doc.createRange?.();
      if (selection && range) {
        range.selectNodeContents(composer);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      const inserted = typeof doc.execCommand === "function" && doc.execCommand("insertText", false, text);
      if (!inserted) {
        composer.textContent = text;
        composer.dispatchEvent(inputEvent(composer, "input", { inputType: "insertText", data: text }));
      } else {
        // In an extension message task Chrome can report execCommand success
        // without Lexical committing the edit. Verify the observable editor
        // state and fall back to one controlled DOM/input update if it stayed
        // unchanged. A normal Lexical commit wins before this timer fires.
        setTimeout(() => {
          if (composer.isConnected === false || composerText(composer) === text) return;
          composer.textContent = text;
          composer.dispatchEvent(inputEvent(composer, "input", { inputType: "insertText", data: text }));
        }, 100);
      }
    }
  }

  function composerText(composer) {
    return clean("value" in composer ? composer.value : composer.textContent);
  }

  async function sendReply(params, env = { document, location }) {
    const text = typeof params?.text === "string" ? params.text.trim() : "";
    if (!text) throw new Error("send_reply requires a non-empty params.text string");
    await selectChat(params?.chat_id, env);
    const composer = findComposer(env.document);
    if (!composer) throw new Error("Messenger composer not found; open an individual conversation and retry");
    const previousIds = new Set(extractMessages(env.document).map((message) => message.id));
    setComposerText(composer, text);
    // Messenger's Lexical editor commits native edits asynchronously across the
    // extension isolated-world boundary. Live Chrome can take well over 500 ms.
    await waitFor(() => composerText(composer) === text, COMPOSER_WAIT_MS, "Messenger composer to accept text");
    const sendButton = Array.from(env.document.querySelectorAll("[role='button'], button"))
      .find((node) => /^(send|ส่ง)$/i.test(clean(node.getAttribute?.("aria-label") || node.textContent)) && visible(node));
    if (sendButton) {
      sendButton.click();
    } else {
      const view = composer.ownerDocument?.defaultView || globalThis;
      const options = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
      composer.dispatchEvent(new view.KeyboardEvent("keydown", options));
      composer.dispatchEvent(new view.KeyboardEvent("keyup", options));
    }
    const verification = await waitFor(() => {
      if (!composerText(composer)) return "composer_cleared";
      const rendered = extractMessages(env.document)
        .find((message) => !previousIds.has(message.id) && message.text === text);
      return rendered ? "message_rendered" : false;
    }, SEND_WAIT_MS, "Messenger to acknowledge the send UI action");
    return {
      submitted: true,
      chat_id: params?.chat_id || hrefId(env.location.href),
      verification,
      delivery_verified: false
    };
  }

  function install(doc = document, runtime = chrome.runtime) {
    function scheduleRefresh() {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => extractChats(doc), 250);
    }
    new MutationObserver(scheduleRefresh).observe(doc.documentElement, { childList: true, subtree: true });
    extractChats(doc);
    runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message?.action) return false;
      if (message.action === "fb_control_ping") {
        sendResponse({ ready: true });
        return false;
      }
      if (message.action === "list_chats") {
        extractChats(doc);
        const limit = Math.max(1, Math.min(Number(message.params?.limit) || 30, 100));
        sendResponse({ result: { chats: chatCache.slice(0, limit), count: Math.min(chatCache.length, limit), url: location.href } });
        return false;
      }
      if (message.action === "list_contacts") {
        sendResponse({ result: contactsFromChats(extractChats(doc)) });
        return false;
      }
      if (message.action === "get_unread_message_count") {
        sendResponse({ result: { messages: unreadMessageCount(doc), url: location.href } });
        return false;
      }
      if (message.action === "open_chat") {
        openChat(message.params).then(
          (result) => sendResponse({ result }),
          (error) => sendResponse({ error: { code: -32013, message: error.message } })
        );
        return true;
      }
      if (message.action === "read_chat") {
        (async () => {
          await selectChat(message.params?.chat_id);
          const messages = extractMessages(doc);
          const limit = Math.max(1, Math.min(Number(message.params?.limit) || 50, 200));
          sendResponse({ result: { chat_id: message.params?.chat_id || hrefId(location.href), messages: messages.slice(-limit), count: Math.min(messages.length, limit), url: location.href } });
        })().catch((error) => sendResponse({ error: { code: -32011, message: error.message } }));
        return true;
      }
      if (message.action === "send_reply") {
        sendReply(message.params).then(
          (result) => sendResponse({ result }),
          (error) => sendResponse({ error: { code: -32012, message: error.message } })
        );
        return true;
      }
      return false;
    });
  }

  const api = { clean, hrefId, unreadCountFromLabel, unreadMessageCount, extractChats, contactsFromChats, extractMessages, messageContainer, findComposer, resolveChat, setComposerText, selectChat, openChat, sendReply };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document !== "undefined" && typeof chrome !== "undefined" && chrome.runtime) install();
})();
