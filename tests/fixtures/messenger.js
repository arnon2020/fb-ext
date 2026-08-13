"use strict";

class FixtureEvent {
  constructor(type, init = {}) { this.type = type; Object.assign(this, init); }
}
class FixtureInputEvent extends FixtureEvent {}
class FixtureKeyboardEvent extends FixtureEvent {}
class FixtureTextArea {
  constructor(doc) { this.ownerDocument = doc; this.tagName = "TEXTAREA"; this.events = []; this._value = ""; }
  focus() { this.focused = true; }
  dispatchEvent(event) { this.events.push(event.type); return true; }
  getClientRects() { return [{}]; }
}
Object.defineProperty(FixtureTextArea.prototype, "value", {
  get() { return this._value; },
  set(value) { this.nativeSetterUsed = true; this._value = value; }
});

function node({ attrs = {}, text = "", selectors = {}, matches = [], closest = null } = {}) {
  return {
    textContent: text,
    href: attrs.href,
    getAttribute(name) { return attrs[name] ?? null; },
    querySelector(selector) { return (selectors[selector] || [])[0] || null; },
    querySelectorAll(selector) { return selectors[selector] || []; },
    matches(selector) { return matches.includes(selector); },
    closest(selector) { return typeof closest === "function" ? closest(selector) : closest; },
    getClientRects() { return [{}]; },
    click() { this.clicked = true; }
  };
}

function conversationFixture({ duplicateName = false } = {}) {
  const aliceRow = node({ selectors: { "span[dir='auto'], div[dir='auto']": [node({ text: "Alice" }), node({ text: "See you tomorrow" })] } });
  const aliceLink = node({ attrs: { href: "https://www.messenger.com/t/1001" }, closest: aliceRow });
  const duplicate = node({ attrs: { href: "https://www.messenger.com/t/1001" }, closest: aliceRow });
  const bobRow = node({ selectors: { "span[dir='auto'], div[dir='auto']": [node({ text: "Bob" })] } });
  const bobLink = node({ attrs: { href: "https://www.messenger.com/t/group%3A42", "aria-label": "Bob's group" }, closest: bobRow });
  const links = [aliceLink, duplicate, bobLink];
  if (duplicateName) {
    const secondAliceRow = node({ selectors: { "span[dir='auto'], div[dir='auto']": [node({ text: "Alice" })] } });
    links.push(node({ attrs: { href: "https://www.messenger.com/t/2002" }, closest: secondAliceRow }));
  }
  const list = node({ selectors: { "a[href*='/t/']": links } });
  return node({ selectors: { "[data-pagelet='MWChatList']": [list] } });
}

function messagesFixture() {
  const time = node({ attrs: { datetime: "2026-08-12T10:00:00Z" } });
  const message = node({
    attrs: { "data-message-id": "m-1", "aria-label": "Alice: Hello" },
    selectors: { "div[dir='auto']": [node({ text: "Hello" })], "time, abbr, [data-tooltip-content]": [time] }
  });
  const container = node({ selectors: { "[data-message-id]": [message] } });
  const main = node({ selectors: { "[data-scope='messages_table']": [container], "div[dir='auto']": [node({ text: "Settings and navigation" })] } });
  return node({ selectors: { "[role='main']": [main] } });
}

function currentMessengerFixture() {
  const selfRow = node({ selectors: { "span[dir='auto'], div[dir='auto']": [
    node({ text: "Phetcharat Arnon" }), node({ text: "Latest message" }), node({ text: "·" }), node({ text: "1 week" })
  ] } });
  const otherRow = node({ attrs: { "data-unread": "true" }, selectors: { "span[dir='auto'], div[dir='auto']": [
    node({ text: "Alice" }), node({ text: "See you tomorrow" }), node({ text: "·" }), node({ text: "2 days" })
  ] } });
  const self = node({
    attrs: { href: "https://www.messenger.com/e2ee/t/9490517984378986/" },
    closest: (selector) => selector.includes("MWThreadListThreadListRow") ? selfRow : null
  });
  const other = node({
    attrs: { href: "https://www.messenger.com/t/1001/", "aria-label": "แชทกลุ่ม: Alice" },
    closest: (selector) => selector.includes("MWThreadListThreadListRow") ? otherRow : null
  });
  const threadList = node({ selectors: { "a[href*='/t/']": [self, other] } });
  const generic = node({ attrs: { href: "https://www.messenger.com/t/8053742007969056/", "aria-label": "แชท · 3 ยังไม่ได้อ่าน" } });
  const navigation = node({ selectors: { "a[href*='/t/']": [generic] } });
  return node({ selectors: {
    "[data-pagelet='MWThreadListContent']": [threadList],
    "[role='navigation']": [navigation],
    "a[href*='/t/']": [generic, self, other]
  } });
}

function currentMessagesFixture() {
  const body = node({ text: "Hello from the current DOM" });
  const scope = node({ attrs: { "data-scope": "messages_table", "aria-label": "เมื่อ 11 มีนาคม 2023 20:42, คุณ: Hello from the current DOM" } });
  const message = node({ attrs: { "data-message-id": "mid.current-dom" } });
  const article = node({
    attrs: { role: "article" },
    selectors: {
      "div[dir='auto']": [body],
      "[data-scope='messages_table'][aria-label]": [scope],
      "[data-scope='messages_table']": [scope],
      "[data-message-id]": [message]
    }
  });
  const log = node({ selectors: { "[role='article']": [article] } });
  const spacer = node();
  const main = node({ selectors: { "[role='log']": [log], "[data-scope='messages_table']": [spacer] } });
  return node({ selectors: { "[role='main']": [main] } });
}

function composerFixture() {
  const doc = node();
  doc.defaultView = {
    Event: FixtureEvent,
    InputEvent: FixtureInputEvent,
    KeyboardEvent: FixtureKeyboardEvent,
    HTMLTextAreaElement: FixtureTextArea
  };
  const composer = new FixtureTextArea(doc);
  const send = node({ attrs: { "aria-label": "Send" } });
  send.click = () => { send.clicked = true; composer.value = ""; };
  doc.querySelector = (selector) => selector.includes("textarea") ? composer : null;
  doc.querySelectorAll = (selector) => selector === "[role='button'], button" ? [send] : [];
  return { doc, composer, send };
}

function lexicalComposerFixture({ commitDelay = 0, skipCommit = false } = {}) {
  const doc = node();
  doc.defaultView = { Event: FixtureEvent, InputEvent: FixtureInputEvent, KeyboardEvent: FixtureKeyboardEvent };
  const composer = node({ attrs: { role: "textbox", contenteditable: "true", "data-lexical-editor": "true" } });
  composer.tagName = "DIV";
  composer.ownerDocument = doc;
  composer.events = [];
  composer.focus = () => { composer.focused = true; };
  composer.dispatchEvent = (event) => { composer.events.push(event.type); return true; };
  const range = {
    selectNodeContents(target) { range.selected = target; }
  };
  const selection = {
    removeAllRanges() { selection.removed = true; },
    addRange(value) { selection.added = value; }
  };
  doc.createRange = () => range;
  doc.getSelection = () => selection;
  doc.execCommands = [];
  doc.execCommand = (command, _showUi, value) => {
    doc.execCommands.push([command, value]);
    if (command === "insertText" && !skipCommit) {
      const commit = () => { composer.textContent = value; };
      if (commitDelay) setTimeout(commit, commitDelay);
      else commit();
    }
    return true;
  };
  const send = node({ attrs: { "aria-label": "Send" } });
  send.click = () => { send.clicked = true; composer.textContent = ""; };
  doc.querySelector = (selector) => selector.includes("[role='textbox']") ? composer : null;
  doc.querySelectorAll = (selector) => selector === "[role='button'], button" ? [send] : [];
  return { doc, composer, range, selection, send };
}

function selectionFixture() {
  const location = { href: "https://www.messenger.com/t/old" };
  let selected = false;
  let container = node();
  const row = node({ selectors: { "span[dir='auto'], div[dir='auto']": [node({ text: "Alice" })] } });
  const link = node({ attrs: { href: "https://www.messenger.com/t/1001" }, closest: row });
  link.getAttribute = (name) => name === "aria-current" && selected ? "page" : null;
  link.click = () => {
    setTimeout(() => {
      location.href = "https://www.messenger.com/t/1001";
      selected = true;
      container = node();
    }, 10);
  };
  const main = node();
  main.querySelector = (selector) => selector === "[data-scope='messages_table']" ? container : null;
  const list = node({ selectors: { "a[href*='/t/']": [link] } });
  const doc = node();
  doc.querySelector = (selector) => selector === "[role='main']" ? main : selector === "[data-pagelet='MWChatList']" ? list : null;
  doc.querySelectorAll = (selector) => selector === "a[href*='/t/']" ? [link] : [];
  return { doc, location };
}

module.exports = {
  conversationFixture,
  currentMessengerFixture,
  messagesFixture,
  currentMessagesFixture,
  composerFixture,
  lexicalComposerFixture,
  selectionFixture
};
