"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  collectGroupPosts,
  collectPosts,
  compactCount,
  commentRenderedPost,
  createFeedReader,
  createRenderedPost,
  extractGroups,
  extractNotifications,
  getUnreadCounts,
  joinRenderedGroup,
  normalizedFacebookUrl,
  readRenderedPost,
  readProfile,
  reactRenderedPost,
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

test("group wrapper permalink wins over an earlier shared-post link and hidden stale feed", () => {
  const document = parseFixture(`<html>
    <div aria-hidden="true"><article role="article">
      <a href="/groups/123/user/1/">Stale Author</a>
      <a href="/groups/123/posts/old/"></a>
      <div data-ad-preview="message">Stale hidden post</div>
    </article></div>
    <article role="article">
      <a href="/groups/123/user/42/">Current Author</a>
      <a href="/source.page/posts/shared-first/">Shared source timestamp</a>
      <a href="/groups/123/posts/99/"></a>
      <div data-ad-rendering-role="story_message">Current wrapper text</div>
    </article>
  </html>`);
  document.location.href = "https://www.facebook.com/groups/123/";
  const feed = collectGroupPosts(document);
  assert.equal(feed.length, 1);
  assert.equal(feed[0].permalink, "https://www.facebook.com/groups/123/posts/99/");

  document.location.href = feed[0].permalink;
  const detail = readRenderedPost(document, undefined, 20);
  assert.equal(detail.post.author, "Current Author");
  assert.equal(detail.post.full_text, "Current wrapper text");
  assert.equal(detail.post.permalink, feed[0].permalink);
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

test("extracts typed visible notifications with deterministic unknown fallback", () => {
  const document = parseFixture(`<html><main role="main">
    <div role="listitem" aria-label="Unread notification"><a href="/example/posts/1/?notif_id=secret">Ada mentioned you <time datetime="2026-08-13T10:00:00Z">now</time></a></div>
    <div role="listitem"><a href="/example/posts/2/">Grace liked your post</a></div>
    <div role="listitem"><a href="/example/posts/3/">A new visible activity</a></div>
  </main></html>`);
  document.location.href = "https://www.facebook.com/notifications/";
  const notifications = extractNotifications(document);
  assert.deepEqual(notifications, [
    { type: "mention", text: "Ada mentioned you now", timestamp: "2026-08-13T10:00:00Z", url: "https://www.facebook.com/example/posts/1/" },
    { type: "reaction", text: "Grace liked your post", timestamp: "", url: "https://www.facebook.com/example/posts/2/" },
    { type: "unknown", text: "A new visible activity", timestamp: "", url: "https://www.facebook.com/example/posts/3/" }
  ]);
});

test("reads unread navigation badges without treating absent badges as unknown counts", () => {
  const document = parseFixture(`<html><nav>
    <a aria-label="Notifications, 7 unread"></a>
    <a aria-label="Messenger, unread 3"></a>
    <a aria-label="คำขอเป็นเพื่อน ใหม่ 2"></a>
  </nav></html>`);
  document.location.href = "https://www.facebook.com/";
  assert.deepEqual(getUnreadCounts(document), {
    notifications: 7,
    messages: 3,
    url: "https://www.facebook.com/"
  });
});

test("reads visible profile identity, bio, work and education", () => {
  const document = parseFixture(`<html><main role="main"><h1>Ada Example</h1>
    <div data-testid="profile_intro_card_bio">Builds robots</div>
    <div data-profile-section="work"><li>Robotics Lab</li></div>
    <div data-profile-section="education"><li>Example University</li></div>
  </main></html>`);
  document.location.href = "https://www.facebook.com/ada.example/";
  assert.deepEqual(readProfile(document), {
    name: "Ada Example",
    bio: "Builds robots",
    work: ["Robotics Lab"],
    education: ["Example University"]
  });
});

test("reacts only through the exact rendered reaction control", async () => {
  const document = parseFixture(`<html><article role="article">
    <a href="/example/posts/1/">now</a><div data-ad-preview="message">Post</div>
    <button role="button" aria-label="Like">Like</button>
  </article></html>`);
  document.location.href = "https://www.facebook.com/example/posts/1/";
  const button = document.querySelectorAll("button")[0];
  let clicks = 0;
  button.click = () => { clicks += 1; button.attributes["aria-pressed"] = "true"; };
  const result = await reactRenderedPost(document, { type: "like", confirm: true }, { setTimeout(callback) { callback(); } });
  assert.equal(clicks, 1);
  assert.deepEqual(result, { reacted: true, type: "like" });
});

test("reaction DOM action independently refuses missing confirmation", async () => {
  const document = parseFixture(`<html><article role="article"><a href="/example/posts/1/">now</a><div data-ad-preview="message">Post</div><button role="button" aria-label="Like">Like</button></article></html>`);
  document.location.href = "https://www.facebook.com/example/posts/1/";
  await assert.rejects(() => reactRenderedPost(document, { type: "like" }, { setTimeout }), /explicit confirmation/);
});

function writeEnvironment(document) {
  return {
    document,
    Event: class { constructor(type) { this.type = type; } },
    setTimeout(callback) { callback(); },
    getComputedStyle() { return { display: "block", visibility: "visible" }; }
  };
}

test("create_post uses the exact create dialog and reports only UI acknowledgement", async () => {
  const document = parseFixture(`<html>
    <button role="button">Create Post</button>
    <div role="dialog"><textarea aria-label="Write a post"></textarea><button role="button">Post</button></div>
  </html>`);
  const [opener, submit] = document.querySelectorAll("button");
  const editor = document.querySelectorAll("textarea")[0];
  editor.value = "";
  editor.focus = () => {};
  editor.dispatchEvent = () => true;
  let openerClicks = 0;
  let submittedText = "";
  opener.click = () => { openerClicks += 1; };
  submit.click = () => { submittedText = editor.value; editor.value = ""; };
  const result = await createRenderedPost(document, writeEnvironment(document), {
    target: "feed", text: "Fixture post", link: "https://example.com/resource#fragment", confirm: true
  });
  assert.equal(openerClicks, 1);
  assert.equal(submittedText, "Fixture post\nhttps://example.com/resource");
  assert.deepEqual(result, {
    submitted: true,
    target: { type: "feed" },
    link: "https://example.com/resource",
    verification: "editor_cleared",
    publication_verified: false
  });
});

test("comment_post scopes its editor and submit control to the requested post", async () => {
  const document = parseFixture(`<html><article role="article">
    <a href="/groups/123/posts/99/">now</a>
    <div data-ad-preview="message">Requested post</div>
    <textarea aria-label="Write a comment"></textarea>
    <button role="button">Comment</button>
  </article></html>`);
  document.location.href = "https://www.facebook.com/groups/123/posts/99/";
  const editor = document.querySelectorAll("textarea")[0];
  editor.value = "";
  editor.focus = () => {};
  editor.dispatchEvent = () => true;
  document.querySelectorAll("button")[0].click = () => { editor.value = ""; };
  const result = await commentRenderedPost(document, writeEnvironment(document), {
    post_url: document.location.href, text: "Fixture comment", confirm: true
  });
  assert.deepEqual(result, {
    submitted: true,
    post_url: document.location.href,
    verification: "editor_cleared",
    publication_verified: false
  });
});

test("post writes fail closed without explicit confirmation or exact controls", async () => {
  const createDocument = parseFixture(`<html></html>`);
  const createEnvironment = writeEnvironment(createDocument);
  await assert.rejects(createRenderedPost(createDocument, createEnvironment, { target: "feed", text: "x" }), /explicit confirmation/);
  await assert.rejects(createRenderedPost(createDocument, createEnvironment, { target: "feed", text: "x", confirm: true }), /control not found/);
  await assert.rejects(createRenderedPost(createDocument, createEnvironment, {
    target: "feed", text: "x", link: "file:///tmp/no", confirm: true
  }), /valid HTTP\(S\)/);
  const commentDocument = parseFixture(`<html><article role="article"><div data-ad-preview="message">Post</div></article></html>`);
  commentDocument.location.href = "https://www.facebook.com/example/posts/1/";
  await assert.rejects(commentRenderedPost(commentDocument, writeEnvironment(commentDocument), {
    post_url: commentDocument.location.href, text: "x", confirm: true
  }), /editor not found/);
});
