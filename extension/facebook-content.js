(() => {
  "use strict";

  const POST_SELECTORS = [
    "[role='article']",
    "[data-pagelet^='FeedUnit_']",
    "[data-pagelet*='FeedUnit']"
  ];
  const MAX_POSTS = 100;
  const MAX_ARTICLES_SCANNED = 500;
  const TRACKING_PARAMS = ["__cft__", "__tn__", "comment_id", "notif_id", "ref", "refid"];

  function clean(value) {
    return (value || "").replace(/\s+/g, " ").trim();
  }

  function isVisible(node, view) {
    if (!node || node.hidden || node.getAttribute?.("aria-hidden") === "true") return false;
    if (node.closest?.("[hidden], [aria-hidden='true']")) return false;
    const style = view?.getComputedStyle?.(node);
    return !style || (style.display !== "none" && style.visibility !== "hidden");
  }

  function firstVisible(root, selectors, view) {
    for (const selector of selectors) {
      const nodes = root.querySelectorAll(selector);
      for (const node of nodes) {
        if (isVisible(node, view) && clean(node.innerText || node.textContent)) return node;
      }
    }
    return null;
  }

  function normalizedFacebookUrl(value, baseUrl) {
    if (!value) return "";
    try {
      const url = new URL(value, baseUrl || "https://www.facebook.com/");
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return "";
      url.hash = "";
      for (const param of TRACKING_PARAMS) url.searchParams.delete(param);
      url.searchParams.sort();
      return url.href;
    } catch {
      return "";
    }
  }

  function permalinkNode(article, view) {
    return firstVisible(article, [
      "a[href*='/posts/']",
      "a[href*='/permalink/']",
      "a[href*='story_fbid=']",
      "a[href*='/videos/']",
      "a[href*='/reel/']"
    ], view);
  }

  function extractTimestamp(article, link, view) {
    const node = firstVisible(article, ["time", "abbr"], view) || link;
    return clean(
      node?.getAttribute?.("datetime") ||
      node?.getAttribute?.("aria-label") ||
      node?.getAttribute?.("title") ||
      node?.textContent
    );
  }

  function extractBody(article, author, timestamp, view) {
    const semantic = firstVisible(article, [
      "[data-ad-rendering-role='story_message']",
      "[data-ad-preview='message']",
      "[data-ad-comet-preview='message']"
    ], view);
    if (semantic) return clean(semantic.innerText || semantic.textContent);

    const candidates = Array.from(article.querySelectorAll("div[dir='auto'], span[dir='auto']"))
      .filter((node) => isVisible(node, view))
      .filter((node) => !node.closest?.("a, button, [role='button'], h1, h2, h3, header"))
      .map((node) => clean(node.innerText || node.textContent))
      .filter((text) => text && text !== author && text !== timestamp);
    return candidates.sort((left, right) => right.length - left.length)[0] || "";
  }

  function fingerprint(parts) {
    let hash = 2166136261;
    for (const char of parts.join("\u0000")) {
      hash ^= char.codePointAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return `visible-${(hash >>> 0).toString(36)}`;
  }

  function extractPost(article, context = {}) {
    const view = context.view;
    if (!isVisible(article, view)) return null;

    const authorNode = firstVisible(article, [
      "[data-ad-rendering-role='profile_name'] a[role='link']",
      "header h2 a[role='link']",
      "header h3 a[role='link']",
      "h2 a[role='link']",
      "h3 a[role='link']",
      "strong a[role='link']"
    ], view);
    const author = clean(authorNode?.innerText || authorNode?.textContent);
    const linkNode = permalinkNode(article, view);
    const permalink = normalizedFacebookUrl(
      linkNode?.getAttribute?.("href") || linkNode?.href,
      context.baseUrl
    );
    const timestamp = extractTimestamp(article, linkNode, view);
    const text = extractBody(article, author, timestamp, view);
    if (!author && !text) return null;

    return {
      id: permalink || fingerprint([author, text, timestamp]),
      author,
      text,
      timestamp,
      permalink
    };
  }

  function collectPosts(doc, view) {
    const articles = [];
    const nodesSeen = new Set();
    for (const selector of POST_SELECTORS) {
      for (const node of doc.querySelectorAll(selector)) {
        if (!nodesSeen.has(node) && articles.length < MAX_ARTICLES_SCANNED) {
          nodesSeen.add(node);
          articles.push(node);
        }
      }
    }

    const keysSeen = new Set();
    const posts = [];
    for (const article of articles) {
      const post = extractPost(article, { baseUrl: doc.location?.href, view });
      if (!post) continue;
      const key = post.permalink || [post.author, post.text, post.timestamp].join("\u0000");
      if (keysSeen.has(key)) continue;
      keysSeen.add(key);
      posts.push(post);
      if (posts.length === MAX_POSTS) break;
    }
    return posts;
  }

  function requestedLimit(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 20;
    return Math.max(1, Math.min(Math.trunc(parsed), MAX_POSTS));
  }

  function createFeedReader(environment) {
    const { document: doc, chrome, MutationObserver: Observer } = environment;
    let cache = [];
    let refreshTimer;

    function refresh() {
      cache = collectPosts(doc, environment);
      return cache;
    }

    function scheduleRefresh() {
      environment.clearTimeout?.(refreshTimer);
      refreshTimer = environment.setTimeout(refresh, 250);
    }

    const observer = new Observer(scheduleRefresh);
    observer.observe(doc.documentElement, { childList: true, subtree: true });
    refresh();

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.action === "fb_control_ping") {
        sendResponse({ ready: true });
        return false;
      }
      if (message?.action !== "read_feed") return false;
      refresh();
      const limit = requestedLimit(message.params?.limit);
      const posts = cache.slice(0, limit);
      sendResponse({ result: { posts, count: posts.length, url: doc.location.href } });
      return false;
    });

    return {
      refresh,
      getPosts: () => cache.slice(),
      disconnect: () => {
        environment.clearTimeout?.(refreshTimer);
        observer.disconnect();
      }
    };
  }

  const api = { clean, collectPosts, createFeedReader, extractPost, normalizedFacebookUrl, requestedLimit };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document !== "undefined" && typeof chrome !== "undefined" && typeof MutationObserver !== "undefined") {
    createFeedReader(globalThis);
  }
})();
