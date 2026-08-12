"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { collectPosts, createFeedReader, normalizedFacebookUrl, requestedLimit } = require("../extension/facebook-content");

class FixtureElement {
  constructor(tagName, attributes, parent = null) {
    this.tagName = tagName.toUpperCase();
    this.attributes = attributes;
    this.parent = parent;
    this.children = [];
    this.ownText = "";
    this.hidden = Object.hasOwn(attributes, "hidden");
  }

  get textContent() {
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }

  get innerText() { return this.textContent; }
  get href() { return this.getAttribute("href"); }
  getAttribute(name) { return this.attributes[name] ?? null; }

  closest(selector) {
    for (let node = this; node; node = node.parent) {
      if (selector.split(",").some((part) => matchesSimple(node, part.trim()))) return node;
    }
    return null;
  }

  querySelectorAll(selector) {
    const selectors = selector.split(",").map((part) => part.trim());
    return descendants(this).filter((node) => selectors.some((part) => matchesSelector(node, part)));
  }
}

function descendants(root) {
  return root.children.flatMap((child) => [child, ...descendants(child)]);
}

function matchesSimple(node, selector) {
  const tag = selector.match(/^[a-z0-9]+/i)?.[0];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  for (const match of selector.matchAll(/\[([\w-]+)(?:([*^]?=)['"]([^'"]*)['"])?\]/g)) {
    const [, name, operator, expected] = match;
    const actual = node.getAttribute(name);
    if (actual === null) return false;
    if (operator === "=" && actual !== expected) return false;
    if (operator === "*=" && !actual.includes(expected)) return false;
    if (operator === "^=" && !actual.startsWith(expected)) return false;
  }
  return true;
}

function matchesSelector(node, selector) {
  const parts = selector.trim().split(/\s+/);
  if (!matchesSimple(node, parts.pop())) return false;
  let ancestor = node.parent;
  while (parts.length) {
    const wanted = parts.pop();
    while (ancestor && !matchesSimple(ancestor, wanted)) ancestor = ancestor.parent;
    if (!ancestor) return false;
    ancestor = ancestor.parent;
  }
  return true;
}

function parseFixture(html) {
  const root = new FixtureElement("document", {});
  const stack = [root];
  for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
    if (token.startsWith("</")) {
      stack.pop();
    } else if (token.startsWith("<") && !token.startsWith("<!")) {
      const tag = token.match(/^<([\w-]+)/)?.[1];
      if (!tag) continue;
      const attributes = {};
      for (const match of token.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
        if (match[1] !== tag) attributes[match[1]] = (match[2] || "").replaceAll("&amp;", "&");
      }
      const element = new FixtureElement(tag, attributes, stack.at(-1));
      stack.at(-1).children.push(element);
      if (!token.endsWith("/>") && !["meta", "link", "input"].includes(tag)) stack.push(element);
    } else {
      stack.at(-1).ownText += token;
    }
  }
  root.location = { href: "https://www.facebook.com/" };
  root.documentElement = root.children[0];
  root.querySelectorAll = FixtureElement.prototype.querySelectorAll.bind(root);
  return root;
}

function fixtureDocument() {
  const html = fs.readFileSync(path.join(__dirname, "fixtures/facebook-feed.html"), "utf8");
  return parseFixture(html);
}

test("extracts visible semantic feed posts and deduplicates normalized permalinks", () => {
  const posts = collectPosts(fixtureDocument());
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0], {
    id: "https://www.facebook.com/Ada-Test/posts/555",
    author: "Ada Test",
    text: "A sanitized first post.",
    timestamp: "12 August at 09:30",
    permalink: "https://www.facebook.com/Ada-Test/posts/555"
  });
  assert.equal(posts[1].author, "Grace Test");
  assert.equal(posts[1].text, "Fallback text selected without an unstable class.");
  assert.equal(posts[1].timestamp, "Yesterday");
  assert.equal(posts.some((post) => post.author === "Hidden Person"), false);
});

test("normalizes only Facebook permalinks and clamps request limits", () => {
  assert.equal(normalizedFacebookUrl("https://evil.example/posts/1", "https://www.facebook.com/"), "");
  assert.equal(requestedLimit(undefined), 20);
  assert.equal(requestedLimit(0), 1);
  assert.equal(requestedLimit("7.9"), 7);
  assert.equal(requestedLimit(999), 100);
});

test("MutationObserver refreshes cached posts after a dynamic insert", () => {
  const document = fixtureDocument();
  let mutationCallback;
  let listener;
  class FakeObserver {
    constructor(callback) { mutationCallback = callback; }
    observe() {}
    disconnect() {}
  }
  const environment = {
    document,
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } } } },
    MutationObserver: FakeObserver,
    setTimeout(callback) { callback(); return 1; },
    clearTimeout() {}
  };
  const reader = createFeedReader(environment);
  assert.equal(reader.getPosts().length, 2);

  const article = new FixtureElement("article", { role: "article" }, document.documentElement);
  const message = new FixtureElement("div", { "data-ad-preview": "message" }, article);
  message.ownText = "Dynamically inserted post";
  article.children.push(message);
  document.documentElement.children.push(article);
  mutationCallback();
  assert.equal(reader.getPosts().length, 3);

  let response;
  listener({ action: "read_feed", params: { limit: 1 } }, null, (value) => { response = value; });
  assert.equal(response.result.posts.length, 1);
  assert.equal(response.result.count, 1);
  reader.disconnect();
});
