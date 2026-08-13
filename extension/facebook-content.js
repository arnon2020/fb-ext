(() => {
  "use strict";

  const POST_SELECTORS = [
    "[role='article']",
    "[data-pagelet^='FeedUnit_']",
    "[data-pagelet*='FeedUnit']"
  ];
  const MAX_POSTS = 100;
  const MAX_GROUPS = 100;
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
      for (const key of [...url.searchParams.keys()]) {
        if (TRACKING_PARAMS.some((param) => key === param || key.startsWith(`${param}[`))) url.searchParams.delete(key);
      }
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
    const node = firstVisible(article, [
      "time",
      "abbr",
      "a[href*='multi_permalinks='][aria-label]",
      "a[href*='hoisted_section_header_type'][aria-label]"
    ], view) || link;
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

  function compactCount(value) {
    const text = clean(value).toLowerCase().replaceAll(",", "");
    const match = text.match(/(\d+(?:\.\d+)?)\s*(พัน|หมื่น|แสน|ล้าน|k|m)?/i);
    if (!match) return null;
    const multipliers = { k: 1e3, m: 1e6, "พัน": 1e3, "หมื่น": 1e4, "แสน": 1e5, "ล้าน": 1e6 };
    return Math.round(Number(match[1]) * (multipliers[match[2]?.toLowerCase()] || 1));
  }

  function groupPath(value, baseUrl) {
    try {
      const url = new URL(value, baseUrl || "https://www.facebook.com/");
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
      const match = url.pathname.match(/^\/groups\/([^/]+)\/?$/i);
      if (!match || ["feed", "discover", "joins", "create"].includes(match[1].toLowerCase())) return null;
      return { id: decodeURIComponent(match[1]), url: `https://www.facebook.com/groups/${match[1]}/` };
    } catch {
      return null;
    }
  }

  function extractGroups(doc, view) {
    const groups = [];
    const seen = new Set();
    for (const link of doc.querySelectorAll("a[href*='/groups/']")) {
      if (!isVisible(link, view) || link.closest?.("[role='article']")) continue;
      const identity = groupPath(link.getAttribute?.("href") || link.href, doc.location?.href);
      if (!identity || seen.has(identity.id)) continue;
      const text = clean(link.innerText || link.textContent || link.getAttribute?.("aria-label"));
      if (!text) continue;
      const activityMatch = text.match(/(?:ใช้งานล่าสุด|last active)\s+(.+)$/i);
      const memberMatch = text.match(/(?:สมาชิก|members?)\s*[:·]?\s*([\d,.]+\s*(?:พัน|หมื่น|แสน|ล้าน|k|m)?)\s*(?:คน)?/i) ||
        text.match(/([\d,.]+\s*(?:พัน|หมื่น|แสน|ล้าน|k|m)?)\s*(?:คน\s*)?(?:สมาชิก|members?)/i);
      let name = text;
      if (activityMatch) name = clean(name.slice(0, activityMatch.index));
      if (memberMatch) name = clean(name.replace(memberMatch[0], "").replace(/[\s·|]+$/g, ""));
      if (!name) continue;
      seen.add(identity.id);
      groups.push({
        id: identity.id,
        name,
        member_count: memberMatch ? compactCount(memberMatch[1]) : null,
        url: identity.url,
        last_activity: activityMatch ? clean(activityMatch[1]) : ""
      });
      if (groups.length === MAX_GROUPS) break;
    }
    return groups;
  }

  function searchGroupResults(doc, view) {
    const groups = [];
    const seen = new Set();
    for (const article of doc.querySelectorAll("[role='article']")) {
      if (!isVisible(article, view) || article.parentElement?.closest?.("[role='article']")) continue;
      const links = Array.from(article.querySelectorAll("a[href*='/groups/']"));
      const identity = links.map((link) => groupPath(link.getAttribute?.("href") || link.href, doc.location?.href)).find(Boolean);
      if (!identity || seen.has(identity.id)) continue;
      const nameNode = links.find((link) => {
        const text = clean(link.innerText || link.textContent || link.getAttribute?.("aria-label"));
        return text && !/^(?:รูปโปรไฟล์ของ|profile picture of)\s+/i.test(text);
      });
      const name = clean(nameNode?.innerText || nameNode?.textContent || nameNode?.getAttribute?.("aria-label"));
      if (!name) continue;
      const text = clean(article.innerText || article.textContent);
      const privacyMatch = text.match(/(?:^|\s|·)(สาธารณะ|ส่วนตัว|public|private)(?:\s|·|$)/i);
      const privacyToken = privacyMatch?.[1]?.toLowerCase();
      const privacy = ["สาธารณะ", "public"].includes(privacyToken) ? "public"
        : ["ส่วนตัว", "private"].includes(privacyToken) ? "private" : "unknown";
      const memberMatch = text.match(/(?:สมาชิก|members?)\s*([\d,.]+\s*(?:พัน|หมื่น|แสน|ล้าน|k|m)?)\s*(?:คน)?/i) ||
        text.match(/([\d,.]+\s*(?:พัน|หมื่น|แสน|ล้าน|k|m)?)\s*(?:คน\s*)?(?:สมาชิก|members?)/i);
      const categoryNode = firstVisible(article, ["[data-group-category]", "[aria-label*='หมวดหมู่']", "[aria-label*='Category']"], view);
      let description = text.replace(name, "");
      if (privacyMatch) description = description.replace(privacyMatch[0], " ");
      if (memberMatch) description = description.replace(memberMatch[0], " ");
      description = clean(description
        .replace(/(?:เข้าร่วมกลุ่ม|เข้าร่วม|join group|join)$/i, "")
        .replace(/(?:เพื่อน\s+\d+\s+คนเป็นสมาชิก|\d+\s+friends? are members?)/ig, "")
        .replace(/^[·\s]+|[·\s]+$/g, ""));
      seen.add(identity.id);
      groups.push({
        id: identity.id,
        name,
        member_count: memberMatch ? compactCount(memberMatch[1]) : null,
        url: identity.url,
        description,
        privacy,
        category: clean(categoryNode?.innerText || categoryNode?.textContent || categoryNode?.getAttribute?.("aria-label"))
      });
      if (groups.length === MAX_GROUPS) break;
    }
    return groups;
  }

  function visibleControl(doc, labels, view) {
    return Array.from(doc.querySelectorAll("button, [role='button']")).find((node) => {
      if (!isVisible(node, view)) return false;
      const label = clean(node.innerText || node.textContent || node.getAttribute?.("aria-label")).toLowerCase();
      return labels.includes(label);
    });
  }

  async function joinRenderedGroup(doc, environment) {
    const joinLabels = ["เข้าร่วมกลุ่ม", "เข้าร่วม", "join group", "join"];
    const joinedLabels = ["เข้าร่วมแล้ว", "joined", "เป็นสมาชิกแล้ว"];
    const pendingLabels = ["ยกเลิกคำขอ", "cancel request", "รอดำเนินการ", "pending"];
    const heading = firstVisible(doc, ["h1", "h2", "[role='heading']"], environment);
    const groupName = clean(heading?.innerText || heading?.textContent);
    if (visibleControl(doc, joinedLabels, environment)) return { joined: true, group_name: groupName };
    if (visibleControl(doc, pendingLabels, environment)) {
      return { joined: false, pending: true, reason: "requires admin approval", group_name: groupName };
    }
    const control = visibleControl(doc, joinLabels, environment);
    if (!control) return { joined: false, pending: false, reason: "join control not found", group_name: groupName };
    control.click();
    await new Promise((resolve) => environment.setTimeout(resolve, 1500));
    if (visibleControl(doc, pendingLabels, environment)) {
      return { joined: false, pending: true, reason: "requires admin approval", group_name: groupName };
    }
    const stillJoinable = visibleControl(doc, joinLabels, environment);
    const joined = Boolean(visibleControl(doc, joinedLabels, environment)) || !stillJoinable;
    return joined
      ? { joined: true, group_name: groupName }
      : { joined: false, pending: false, reason: "Facebook did not acknowledge the join action", group_name: groupName };
  }

  function groupAuthor(article, view) {
    return clean(firstVisible(article, [
      "a[href*='/groups/'][href*='/user/']",
      "a[href*='/groups/'][href*='/profile/']",
      "a[href*='profile.php']"
    ], view)?.innerText);
  }

  function engagementCount(article, kind) {
    const patterns = kind === "comments"
      ? [/(\d[\d,.]*\s*(?:พัน|หมื่น|แสน|ล้าน|k|m)?)\s*(?:ความคิดเห็น|comments?)/i]
      : [/(\d[\d,.]*\s*(?:พัน|หมื่น|แสน|ล้าน|k|m)?)\s*(?:คนแสดงความรู้สึก|people reacted|reactions?)/i];
    let largest = 0;
    const candidates = article.querySelectorAll("[aria-label], a, button, span");
    for (const node of candidates) {
      if (node.closest?.("[role='article']") !== article) continue;
      const value = `${node.getAttribute?.("aria-label") || ""} ${node.innerText || node.textContent || ""}`;
      for (const pattern of patterns) {
        const match = value.match(pattern);
        const count = match ? compactCount(match[1]) : null;
        if (count !== null) largest = Math.max(largest, count);
      }
    }
    return largest;
  }

  function extractGroupPost(article, context = {}) {
    const base = extractPost(article, context);
    if (!base) return null;
    const author = groupAuthor(article, context.view) || base.author;
    return {
      ...base,
      author,
      reactions_count: engagementCount(article, "reactions"),
      comments_count: engagementCount(article, "comments")
    };
  }

  function topLevelArticles(doc) {
    return Array.from(doc.querySelectorAll(POST_SELECTORS.join(",")))
      .filter((article) => !article.parentElement?.closest?.("[role='article']"));
  }

  function collectGroupPosts(doc, view) {
    const posts = [];
    const seen = new Set();
    for (const article of topLevelArticles(doc).slice(0, MAX_ARTICLES_SCANNED)) {
      const post = extractGroupPost(article, { baseUrl: doc.location?.href, view });
      if (!post || !post.permalink) continue;
      const key = post.permalink || post.id;
      if (seen.has(key)) continue;
      seen.add(key);
      posts.push(post);
      if (posts.length === MAX_POSTS) break;
    }
    return posts;
  }

  function mediaUrls(article, baseUrl, view) {
    const urls = new Set();
    for (const node of article.querySelectorAll("img[src], video[src], video source[src]")) {
      if (!isVisible(node, view) || node.closest?.("[role='article']") !== article ||
        node.closest?.("a[href*='/user/'], a[href*='profile.php']")) continue;
      const value = node.currentSrc || node.getAttribute?.("src");
      if (!value) continue;
      const width = node.naturalWidth || node.videoWidth || node.getBoundingClientRect?.().width || 0;
      const height = node.naturalHeight || node.videoHeight || node.getBoundingClientRect?.().height || 0;
      if (width && height && width < 96 && height < 96) continue;
      try {
        const url = new URL(value, baseUrl);
        if (["http:", "https:"].includes(url.protocol)) urls.add(url.href);
      } catch {}
    }
    return [...urls];
  }

  function renderedPostRoot(doc, view) {
    const roots = topLevelArticles(doc);
    const current = normalizedFacebookUrl(doc.location?.href, doc.location?.href);
    const linked = roots.find((article) => {
      const link = permalinkNode(article, view);
      return normalizedFacebookUrl(link?.getAttribute?.("href") || link?.href, doc.location?.href) === current;
    });
    if (linked) return linked;
    if (/(?:\/posts\/|\/permalink\/|story_fbid=)/i.test(current)) {
      const dialogPost = roots.find((article) => article.closest?.("[role='dialog']") &&
        article.querySelectorAll("[data-ad-rendering-role='story_message'], [data-ad-preview='message']").length);
      if (dialogPost) return dialogPost;
    }
    return roots[0];
  }

  function extractComment(article, context = {}) {
    const authorNode = firstVisible(article, [
      "a[href*='/groups/'][href*='/user/']",
      "a[href*='profile.php']",
      "h3 a[role='link']",
      "strong a[role='link']"
    ], context.view);
    const author = clean(authorNode?.innerText || authorNode?.textContent);
    const link = permalinkNode(article, context.view);
    const timestamp = extractTimestamp(article, link, context.view);
    const text = extractBody(article, author, timestamp, context.view);
    if (!author && !text) return null;
    return { author, text, timestamp };
  }

  function readRenderedPost(doc, view, commentLimit) {
    const root = renderedPostRoot(doc, view);
    if (!root) return { post: null, comments: [], count: 0, url: doc.location.href };
    const summary = extractGroupPost(root, { baseUrl: doc.location?.href, view });
    const comments = [];
    for (const article of root.querySelectorAll("[role='article']")) {
      const comment = extractComment(article, { baseUrl: doc.location?.href, view });
      if (comment) comments.push(comment);
      if (comments.length === commentLimit) break;
    }
    const post = summary ? {
      author: summary.author,
      full_text: summary.text,
      timestamp: summary.timestamp,
      permalink: summary.permalink || normalizedFacebookUrl(doc.location?.href, doc.location?.href),
      media_urls: mediaUrls(root, doc.location?.href, view),
      reactions_count: summary.reactions_count,
      comments_count: Math.max(summary.comments_count, comments.length)
    } : null;
    return { post, comments, count: comments.length, url: doc.location.href };
  }

  async function expandRenderedPost(doc, environment) {
    const deadline = Date.now() + 10000;
    let root = renderedPostRoot(doc, environment);
    while ((!root || !root.querySelectorAll("[data-ad-rendering-role='story_message'], [data-ad-preview='message']").length) && Date.now() < deadline) {
      await new Promise((resolve) => environment.setTimeout(resolve, 100));
      root = renderedPostRoot(doc, environment);
    }
    if (!root) return;
    const labels = ["ดูเพิ่มเติม", "see more"];
    const control = Array.from(root.querySelectorAll("button, [role='button']")).find((node) => {
      const label = clean(node.innerText || node.textContent || node.getAttribute?.("aria-label")).toLowerCase();
      return isVisible(node, environment) && labels.includes(label);
    });
    if (!control) return;
    control.click();
    await new Promise((resolve) => environment.setTimeout(resolve, 100));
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
      if (message?.action === "list_groups") {
        const groups = extractGroups(doc, environment);
        sendResponse({ result: { groups, count: groups.length } });
        return false;
      }
      if (message?.action === "search_groups") {
        const limit = requestedLimit(message.params?.limit);
        const groups = searchGroupResults(doc, environment).slice(0, limit);
        sendResponse({ result: { groups, count: groups.length } });
        return false;
      }
      if (message?.action === "join_group") {
        joinRenderedGroup(doc, environment).then(
          (result) => sendResponse({ result }),
          (error) => sendResponse({ error: { code: -32021, message: error.message || String(error) } })
        );
        return true;
      }
      if (["read_group_feed", "search_in_group"].includes(message?.action)) {
        const limit = requestedLimit(message.params?.limit);
        const posts = collectGroupPosts(doc, environment).slice(0, limit);
        sendResponse({ result: { posts, count: posts.length, url: doc.location.href } });
        return false;
      }
      if (message?.action === "read_post") {
        const limit = requestedLimit(message.params?.comment_limit);
        expandRenderedPost(doc, environment).then(
          () => sendResponse({ result: readRenderedPost(doc, environment, limit) }),
          (error) => sendResponse({ error: { code: -32022, message: error.message || String(error) } })
        );
        return true;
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

  const api = {
    clean,
    collectGroupPosts,
    collectPosts,
    compactCount,
    createFeedReader,
    extractGroups,
    expandRenderedPost,
    extractPost,
    normalizedFacebookUrl,
    readRenderedPost,
    requestedLimit,
    searchGroupResults,
    joinRenderedGroup
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document !== "undefined" && typeof chrome !== "undefined" && typeof MutationObserver !== "undefined") {
    createFeedReader(globalThis);
  }
})();
