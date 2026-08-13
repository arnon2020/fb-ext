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
    closest() { return closest; },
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

module.exports = { conversationFixture, messagesFixture, composerFixture, selectionFixture };
