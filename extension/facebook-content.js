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

  function permalinkNode(article, view, baseUrl) {
    const candidates = Array.from(article.querySelectorAll([
      "a[href*='/posts/']",
      "a[href*='/permalink/']",
      "a[href*='story_fbid=']",
      "a[href*='/videos/']",
      "a[href*='/reel/']"
    ].join(","))).filter((node) => isVisible(node, view));
    const current = normalizedFacebookUrl(baseUrl, baseUrl);
    return candidates.find((node) => normalizedFacebookUrl(node.getAttribute?.("href") || node.href, baseUrl) === current)
      || candidates.find((node) => /\/groups\/[^/]+\/(?:posts|permalink)\//i.test(node.getAttribute?.("href") || node.href))
      || candidates[0]
      || null;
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
    const roots = topLevelArticles(doc).filter((article) => isVisible(article, view));
    const current = normalizedFacebookUrl(doc.location?.href, doc.location?.href);
    const linked = roots.find((article) => {
      const link = permalinkNode(article, view, doc.location?.href);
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
    const link = permalinkNode(article, context.view, context.baseUrl);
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

  function exactVisibleControl(root, labels, view) {
    const wanted = labels.map((label) => label.toLowerCase());
    return Array.from(root.querySelectorAll("button, [role='button']")).find((node) => {
      const label = clean(node.innerText || node.textContent || node.getAttribute?.("aria-label")).toLowerCase();
      return isVisible(node, view) && wanted.includes(label);
    });
  }

  function visibleEditor(root, selectors, view) {
    for (const selector of selectors) {
      const editor = Array.from(root.querySelectorAll(selector)).find((node) => isVisible(node, view));
      if (editor) return editor;
    }
    return null;
  }

  function editorText(editor) {
    return clean("value" in editor ? editor.value : editor.innerText || editor.textContent);
  }

  function setEditorText(editor, text, environment) {
    editor.focus?.();
    if ("value" in editor) {
      const tag = clean(editor.tagName).toUpperCase();
      const prototype = tag === "TEXTAREA" ? environment.HTMLTextAreaElement?.prototype : environment.HTMLInputElement?.prototype;
      const setter = prototype && Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(editor, text);
      else editor.value = text;
      editor.dispatchEvent?.(new environment.Event("input", { bubbles: true, composed: true }));
    } else {
      const inserted = typeof environment.document.execCommand === "function"
        && environment.document.execCommand("selectAll", false, null)
        && environment.document.execCommand("insertText", false, text);
      if (!inserted) {
        editor.textContent = text;
        editor.dispatchEvent?.(new environment.Event("input", { bubbles: true, composed: true }));
      }
    }
    if (editorText(editor) !== clean(text)) throw new Error("Facebook editor did not accept the requested text");
  }

  function confirmedText(params, action) {
    if (params?.confirm !== true) throw new Error(`${action} requires explicit confirmation`);
    const text = typeof params?.text === "string" ? params.text.trim() : "";
    if (!text) throw new Error(`${action} requires non-empty text`);
    if (params.text.length > 10000) throw new Error(`${action} text is too long`);
    return text;
  }

  function assertCreateTarget(doc, params) {
    const isFeed = params?.target === "feed";
    const isGroup = params?.target === "group";
    const hasGroup = typeof params?.group_id === "string" && /^[\w.-]+$/u.test(params.group_id.trim());
    if ((!isFeed && !isGroup) || (isFeed && params?.group_id !== undefined) || (isGroup && !hasGroup)) {
      throw new Error("create_post requires an exact valid feed or group target");
    }
    const current = new URL(doc.location.href);
    if (!/(^|\.)facebook\.com$/i.test(current.hostname)) throw new Error("create_post target is not Facebook");
    if (isFeed && current.pathname !== "/") throw new Error("create_post feed target is not the Facebook home feed");
    if (isGroup && current.pathname.replace(/\/+$/, "") !== `/groups/${params.group_id.trim()}`) {
      throw new Error("create_post rendered group does not match params.group_id");
    }
  }

  function postText(params) {
    const text = confirmedText(params, "create_post");
    if (params?.link === undefined) return text;
    let link;
    try {
      link = new URL(params.link.trim());
      if (!["http:", "https:"].includes(link.protocol)) throw new Error("not HTTP(S)");
      link.hash = "";
    } catch (_error) {
      throw new Error("create_post link must be a valid HTTP(S) URL");
    }
    return `${text}\n${link.href}`;
  }

  function assertCommentTarget(doc, params) {
    const expected = normalizedFacebookUrl(params?.post_url, doc.location.href);
    const current = normalizedFacebookUrl(doc.location.href, doc.location.href);
    if (!expected || expected !== current || !/(?:\/posts\/|\/permalink\/|story_fbid=|\/videos\/|\/reel\/)/i.test(expected)) {
      throw new Error("comment_post rendered post does not match params.post_url");
    }
  }

  async function createRenderedPost(doc, environment, params) {
    const text = postText(params);
    assertCreateTarget(doc, params);
    const opener = exactVisibleControl(doc, ["สร้างโพสต์", "create post", "create a post", "คุณกำลังคิดอะไรอยู่", "what's on your mind?"], environment);
    if (!opener) throw new Error("Facebook create-post control not found");
    opener.click();
    await new Promise((resolve) => environment.setTimeout(resolve, 100));
    const dialog = Array.from(doc.querySelectorAll("[role='dialog']")).find((node) => isVisible(node, environment));
    if (!dialog) throw new Error("Facebook create-post dialog did not open");
    const editor = visibleEditor(dialog, [
      "[role='textbox'][contenteditable='true']",
      "textarea[aria-label*='post']",
      "textarea[aria-label*='โพสต์']"
    ], environment);
    if (!editor) throw new Error("Facebook create-post editor not found");
    setEditorText(editor, text, environment);
    const submit = exactVisibleControl(dialog, ["โพสต์", "post"], environment);
    if (!submit) throw new Error("Facebook create-post submit control not found");
    submit.click();
    await new Promise((resolve) => environment.setTimeout(resolve, 250));
    const dialogClosed = typeof doc.documentElement?.contains === "function"
      ? !doc.documentElement.contains(dialog)
      : !isVisible(dialog, environment);
    const acknowledged = dialogClosed || !editorText(editor)
      || collectPosts(doc, environment).some((post) => post.text === text);
    if (!acknowledged) throw new Error("Facebook did not acknowledge the create-post action");
    return {
      submitted: true,
      target: params.target === "feed" ? { type: "feed" } : { type: "group", id: params.group_id.trim() },
      ...(params.link === undefined ? {} : { link: text.slice(text.lastIndexOf("\n") + 1) }),
      verification: dialogClosed ? "dialog_closed" : !editorText(editor) ? "editor_cleared" : "post_rendered",
      publication_verified: false
    };
  }

  async function commentRenderedPost(doc, environment, params) {
    const text = confirmedText(params, "comment_post");
    assertCommentTarget(doc, params);
    const root = renderedPostRoot(doc, environment);
    if (!root) throw new Error("Facebook post surface not found");
    const editor = visibleEditor(root, [
      "[role='textbox'][contenteditable='true'][aria-label*='comment']",
      "[role='textbox'][contenteditable='true'][aria-label*='comment' i]",
      "[role='textbox'][contenteditable='true'][aria-label*='ความคิดเห็น']",
      "textarea[aria-label*='comment']",
      "textarea[aria-label*='comment' i]",
      "textarea[aria-label*='ความคิดเห็น']"
    ], environment);
    if (!editor) throw new Error("Facebook comment editor not found on the requested post");
    setEditorText(editor, text, environment);
    const submit = exactVisibleControl(root, ["แสดงความคิดเห็น", "comment", "ส่งความคิดเห็น", "post comment"], environment);
    if (!submit) throw new Error("Facebook comment submit control not found on the requested post");
    submit.click();
    await new Promise((resolve) => environment.setTimeout(resolve, 250));
    const rendered = Array.from(root.querySelectorAll("[role='article'] div[dir='auto'], [data-ad-preview='message']"))
      .some((node) => clean(node.innerText || node.textContent) === text);
    const cleared = !editorText(editor);
    if (!cleared && !rendered) throw new Error("Facebook did not acknowledge the comment action");
    return {
      submitted: true,
      post_url: normalizedFacebookUrl(doc.location.href, doc.location.href),
      verification: rendered ? "comment_rendered" : "editor_cleared",
      publication_verified: false
    };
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
    const linkNode = permalinkNode(article, view, context.baseUrl);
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

  function notificationType(text, url) {
    let token = "";
    try { token = new URL(url).searchParams.get("notif_t") || ""; } catch {}
    const value = `${token} ${clean(text)}`.toLowerCase();
    if (/mention|tagged|กล่าวถึง|แท็ก/.test(value)) return "mention";
    if (/reaction|liked|reacted|ถูกใจ|แสดงความรู้สึก/.test(value)) return "reaction";
    if (/comment|replied|ความคิดเห็น|ตอบกลับ/.test(value)) return "comment";
    if (/friend_request|friend request|คำขอเป็นเพื่อน/.test(value)) return "friend_request";
    if (/birthday|วันเกิด/.test(value)) return "birthday";
    if (/group|กลุ่ม/.test(value)) return "group";
    return "unknown";
  }

  function extractNotifications(doc, view) {
    const root = firstVisible(doc, ["[role='main']", "[aria-label='Notifications']", "[aria-label='การแจ้งเตือน']"], view) || doc;
    const notifications = [];
    const seen = new Set();
    for (const link of root.querySelectorAll("a[href]")) {
      if (!isVisible(link, view)) continue;
      const row = link.closest?.("[role='listitem'], [role='article'], [data-visualcompletion='ignore-dynamic']") || link;
      const text = clean(row.innerText || row.textContent || link.getAttribute?.("aria-label"));
      if (!text) continue;
      const href = normalizedFacebookUrl(link.getAttribute?.("href") || link.href, doc.location?.href);
      if (!href || seen.has(href)) continue;
      const time = firstVisible(row, ["time", "abbr", "[data-tooltip-content]"], view);
      const timestamp = clean(time?.getAttribute?.("datetime") || time?.getAttribute?.("data-tooltip-content") || time?.textContent);
      seen.add(href);
      notifications.push({ type: notificationType(text, href), text, timestamp, url: href });
      if (notifications.length === MAX_POSTS) break;
    }
    return notifications;
  }

  function labeledUnreadCount(doc, labels) {
    let largest = 0;
    for (const node of doc.querySelectorAll("a[aria-label], [role='button'][aria-label]")) {
      const label = clean(node.getAttribute?.("aria-label")).toLowerCase();
      if (!labels.some((token) => label.includes(token))) continue;
      const match = label.match(/(\d[\d,.]*)\s*(?:unread|new|ยังไม่ได้อ่าน|ใหม่)/i) ||
        label.match(/(?:unread|new|ยังไม่ได้อ่าน|ใหม่)\s*(\d[\d,.]*)/i);
      if (match) largest = Math.max(largest, Number(match[1].replaceAll(",", "")) || 0);
    }
    return largest;
  }

  function getUnreadCounts(doc) {
    return {
      notifications: labeledUnreadCount(doc, ["notification", "การแจ้งเตือน"]),
      messages: labeledUnreadCount(doc, ["messenger", "message", "ข้อความ"]),
      url: doc.location.href
    };
  }

  function profileValues(main, field, headingPattern, view) {
    const values = Array.from(main.querySelectorAll(`[data-profile-field='${field}'], [data-profile-section='${field}'] li`))
      .filter((node) => isVisible(node, view))
      .map((node) => clean(node.innerText || node.textContent)).filter(Boolean);
    if (values.length) return [...new Set(values)].slice(0, 30);
    const heading = Array.from(main.querySelectorAll("h2, h3, [role='heading']"))
      .find((node) => headingPattern.test(clean(node.innerText || node.textContent)));
    const section = heading?.closest?.("[data-pagelet], [role='region'], section");
    if (!section) return [];
    const headingText = clean(heading.innerText || heading.textContent);
    return [...new Set(Array.from(section.querySelectorAll("li, [dir='auto']"))
      .filter((node) => isVisible(node, view))
      .map((node) => clean(node.innerText || node.textContent))
      .filter((text) => text && text !== headingText && !/^(?:edit|แก้ไข|see all|ดูทั้งหมด)/i.test(text)))].slice(0, 30);
  }

  function readProfile(doc, view) {
    const main = firstVisible(doc, ["[role='main']"], view) || doc;
    const timeline = Array.from(main.querySelectorAll("[aria-label]"))
      .find((node) => /^(?:timeline of|ไทม์ไลน์ของ)\s+/i.test(clean(node.getAttribute?.("aria-label"))));
    const timelineName = clean(timeline?.getAttribute?.("aria-label")).replace(/^(?:timeline of|ไทม์ไลน์ของ)\s+/i, "");
    const heading = firstVisible(main, ["h1", "[role='heading'][aria-level='1']"], view);
    const name = timelineName || clean(heading?.innerText || heading?.textContent);
    const bioNode = firstVisible(main, ["[data-testid='profile_intro_card_bio']", "[data-ad-rendering-role='profile_bio']"], view);
    return {
      name,
      bio: clean(bioNode?.innerText || bioNode?.textContent),
      work: profileValues(main, "work", /^(?:work|การทำงาน|ประสบการณ์ทำงาน)$/i, view),
      education: profileValues(main, "education", /^(?:education|การศึกษา)$/i, view)
    };
  }

  async function reactRenderedPost(doc, params, environment) {
    if (params?.confirm !== true) throw new Error("react_post requires explicit confirmation");
    const type = clean(params?.type).toLowerCase();
    const labels = {
      like: ["like", "ถูกใจ"], love: ["love", "รักเลย"],
      haha: ["haha", "ฮ่าๆ"], wow: ["wow", "ว้าว"], sad: ["sad", "เศร้า"], angry: ["angry", "โกรธ"]
    };
    if (!labels[type]) throw new Error("react_post requires a supported type");
    const root = renderedPostRoot(doc, environment);
    if (!root) throw new Error("Facebook post was not rendered");
    const controls = () => Array.from(root.querySelectorAll("button, [role='button']")).filter((node) => isVisible(node, environment));
    const labelOf = (node) => clean(node.getAttribute?.("aria-label") || node.innerText || node.textContent).toLowerCase();
    let target = controls().find((node) => labels[type].includes(labelOf(node)));
    if (!target && type !== "like") {
      const opener = controls().find((node) => labels.like.includes(labelOf(node)));
      if (!opener) throw new Error("Facebook reaction control not found");
      opener.dispatchEvent?.(new (environment.MouseEvent || MouseEvent)("mouseover", { bubbles: true }));
      await new Promise((resolve) => environment.setTimeout(resolve, 500));
      target = Array.from(doc.querySelectorAll("button, [role='button']"))
        .find((node) => isVisible(node, environment) && labels[type].includes(labelOf(node)));
    }
    if (!target) throw new Error(`Facebook ${type} reaction control not found`);
    target.click();
    await new Promise((resolve) => environment.setTimeout(resolve, 300));
    const acknowledged = target.getAttribute?.("aria-pressed") === "true" || target.isConnected === false;
    if (!acknowledged) throw new Error("Facebook did not acknowledge the reaction action");
    return { reacted: true, type };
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
      if (message?.action === "create_post") {
        createRenderedPost(doc, environment, message.params).then(
          (result) => sendResponse({ result }),
          (error) => sendResponse({ error: { code: -32024, message: error.message || String(error) } })
        );
        return true;
      }
      if (message?.action === "comment_post") {
        commentRenderedPost(doc, environment, message.params).then(
          (result) => sendResponse({ result }),
          (error) => sendResponse({ error: { code: -32025, message: error.message || String(error) } })
        );
        return true;
      }
      if (message?.action === "react_post") {
        reactRenderedPost(doc, message.params, environment).then(
          (result) => sendResponse({ result }),
          (error) => sendResponse({ error: { code: -32023, message: error.message || String(error) } })
        );
        return true;
      }
      if (message?.action === "read_notifications") {
        const limit = requestedLimit(message.params?.limit);
        const notifications = extractNotifications(doc, environment).slice(0, limit);
        sendResponse({ result: { notifications, count: notifications.length, url: doc.location.href } });
        return false;
      }
      if (message?.action === "get_unread_counts") {
        sendResponse({ result: getUnreadCounts(doc) });
        return false;
      }
      if (message?.action === "read_profile") {
        sendResponse({ result: readProfile(doc, environment) });
        return false;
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
    commentRenderedPost,
    compactCount,
    createFeedReader,
    createRenderedPost,
    extractGroups,
    extractNotifications,
    notificationType,
    expandRenderedPost,
    extractPost,
    normalizedFacebookUrl,
    readRenderedPost,
    readProfile,
    getUnreadCounts,
    requestedLimit,
    searchGroupResults,
    joinRenderedGroup,
    reactRenderedPost
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document !== "undefined" && typeof chrome !== "undefined" && typeof MutationObserver !== "undefined") {
    createFeedReader(globalThis);
  }
})();
