"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  collectGroupPosts,
  collectPosts,
  compactCount,
  createFeedReader,
  extractGroups,
  joinRenderedGroup,
  normalizedFacebookUrl,
  readRenderedPost,
  requestedLimit,
  searchGroupResults
} = require("../extension/facebook-content");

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
  get parentElement() { return this.parent; }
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
  assert.equal(
    normalizedFacebookUrl("/groups/1/posts/2/?__cft__[0]=secret&ref=share", "https://www.facebook.com/"),
    "https://www.facebook.com/groups/1/posts/2/"
  );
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

function groupDocument() {
  const document = parseFixture(`
    <html>
      <nav role="navigation">
        <a href="/groups/123/">Robotics Lab ใช้งานล่าสุด 2 ชั่วโมงที่แล้ว</a>
        <a href="/groups/my.group/">Garden Club · 1.2K members · Last active yesterday</a>
        <a href="/groups/feed/">Groups feed</a>
      </nav>
      <div role="feed">
        <article role="article">
          <a href="/groups/123/">Robotics Lab</a>
          <a href="/groups/123/user/42/">Ada Member</a>
          <a href="/groups/123/posts/99/" aria-label="13 August 2026">1 hour</a>
          <div data-ad-rendering-role="story_message">A poll with a photo</div>
          <span aria-label="1.5K people reacted">1.5K</span>
          <span>24 comments</span>
          <img src="https://scontent.example/post.jpg" />
          <article role="article">
            <a href="/groups/123/user/77/">Grace Commenter</a>
            <a href="/groups/123/posts/99/?comment_id=7" aria-label="Today at 09:00">now</a>
            <div dir="auto">Useful comment</div>
            <img src="https://scontent.example/comment.jpg" />
          </article>
        </article>
      </div>
    </html>
  `);
  document.location.href = "https://www.facebook.com/groups/123/posts/99/";
  return document;
}

test("extracts joined groups with activity and localized member counts", () => {
  const groups = extractGroups(groupDocument());
  assert.deepEqual(groups, [
    { id: "123", name: "Robotics Lab", member_count: null, url: "https://www.facebook.com/groups/123/", last_activity: "2 ชั่วโมงที่แล้ว" },
    { id: "my.group", name: "Garden Club", member_count: 1200, url: "https://www.facebook.com/groups/my.group/", last_activity: "yesterday" }
  ]);
});

test("extracts only top-level group posts with engagement fields", () => {
  const posts = collectGroupPosts(groupDocument());
  assert.equal(posts.length, 1);
  assert.equal(posts[0].author, "Ada Member");
  assert.equal(posts[0].text, "A poll with a photo");
  assert.equal(posts[0].reactions_count, 1500);
  assert.equal(posts[0].comments_count, 24);
});

test("group search extraction ignores profile cards without post permalinks", () => {
  const document = parseFixture(`<html>
    <article role="article"><div dir="auto">Profile suggestion</div></article>
    <article role="article">
      <a href="/groups/123/user/42/">Ada Member</a>
      <a href="/groups/123/posts/99/" aria-label="Today">now</a>
      <div data-ad-preview="message">Actual result</div>
    </article>
  </html>`);
  document.location.href = "https://www.facebook.com/groups/123/search/?q=actual";
  const posts = collectGroupPosts(document);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].text, "Actual result");
});

test("reads a full rendered post, media, and bounded nested comments", () => {
  const result = readRenderedPost(groupDocument(), undefined, 20);
  assert.equal(result.post.author, "Ada Member");
  assert.equal(result.post.full_text, "A poll with a photo");
  assert.deepEqual(result.post.media_urls, ["https://scontent.example/post.jpg"]);
  assert.deepEqual(result.comments, [{ author: "Grace Commenter", text: "Useful comment", timestamp: "Today at 09:00" }]);
  assert.equal(result.count, 1);
});

test("read_post prefers the permalink dialog over unrelated feed articles", () => {
  const document = parseFixture(`<html>
    <div role="feed"><article role="article"><div data-ad-preview="message">Recommendation</div></article></div>
    <div role="dialog"><article role="article">
      <a href="/groups/123/user/42/">Ada Member</a>
      <a href="/groups/123/?multi_permalinks=99" aria-label="Yesterday">Yesterday</a>
      <div data-ad-rendering-role="story_message">Requested full post</div>
    </article></div>
  </html>`);
  document.location.href = "https://www.facebook.com/groups/123/posts/99/";
  const result = readRenderedPost(document, undefined, 20);
  assert.equal(result.post.author, "Ada Member");
  assert.equal(result.post.full_text, "Requested full post");
  assert.equal(result.post.timestamp, "Yesterday");
  assert.equal(result.post.permalink, "https://www.facebook.com/groups/123/posts/99/");
});

test("parses compact Thai and English counts", () => {
  assert.equal(compactCount("2.4 พัน"), 2400);
  assert.equal(compactCount("1.5K"), 1500);
  assert.equal(compactCount("3 ล้าน"), 3000000);
  assert.equal(compactCount("unknown"), null);
});

test("extracts public group search cards without generated classes", () => {
  const document = parseFixture(`
    <html><article role="article">
      <a href="/groups/robot.club/">Profile picture of Robot Club</a>
      <a href="/groups/robot.club/">Robot Club</a>
      <span> Public · 4.6 หมื่น members · 20+ posts per day </span>
      <span data-group-category="true">Science technology</span>
      <button>Join</button>
    </article></html>
  `);
  document.location.href = "https://www.facebook.com/search/groups/?q=robot";
  const groups = searchGroupResults(document);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, "robot.club");
  assert.equal(groups[0].name, "Robot Club");
  assert.equal(groups[0].member_count, 46000);
  assert.equal(groups[0].privacy, "public");
  assert.equal(groups[0].category, "Science technology");
  assert.match(groups[0].description, /20\+ posts per day/);
});

test("join action clicks only the exact visible join control and verifies acknowledgement", async () => {
  const document = parseFixture(`<html><h1>Robot Club</h1><button role="button">Join Group</button></html>`);
  const button = document.querySelectorAll("button")[0];
  let clicks = 0;
  button.click = () => { clicks += 1; button.ownText = "Joined"; };
  const result = await joinRenderedGroup(document, { setTimeout(callback) { callback(); } });
  assert.equal(clicks, 1);
  assert.deepEqual(result, { joined: true, group_name: "Robot Club" });
});

test("join action reports an existing private-group request as pending without clicking", async () => {
  const document = parseFixture(`<html><h1>Private Club</h1><button role="button">Cancel Request</button></html>`);
  const button = document.querySelectorAll("button")[0];
  let clicks = 0;
  button.click = () => { clicks += 1; };
  const result = await joinRenderedGroup(document, { setTimeout(callback) { callback(); } });
  assert.equal(clicks, 0);
  assert.deepEqual(result, { joined: false, pending: true, reason: "requires admin approval", group_name: "Private Club" });
});
