(() => {
  const catalog = document.createElement('a');
  catalog.href = '/admin/archive.html';
  catalog.textContent = '全站舊文搜尋';
  catalog.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:1000;padding:10px 14px;background:#fff9f1;color:#803712;border:1px solid #c7b6a5;border-radius:6px;font:16px system-ui';
  document.body.append(catalog);

  // This notice reports CMS events, not the asynchronous GitHub Pages result.
  // Keep native save, publish, validation and errors untouched.
  const postEditor = /^#\/collections\/(posts_html|posts)\/(?:entries\/|new(?:[?#]|$))/u;
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function addPublicationGuide(fields) {
    const publication = fields.querySelector(':scope > section[data-key-path="publication_mode"]');
    if (!publication || fields.querySelector(':scope > .itigre-publish-guide')) return;
    const guide = make('details', '', 'itigre-publish-guide');
    guide.append(
      make('summary', '發布按一次就好｜前台約等 3–5 分鐘'),
      make('p', 'CMS 顯示儲存或發布完成，代表 GitHub 已接收，不代表前台已更新。'),
      make('p', '立即發布：稍後開正式文章網址。新文若還打不開，先等；舊文能打開，也要確認是這次新版。'),
      make('p', '草稿與排程不會立即公開。如 CMS 顯示紅色錯誤，保留原訊息，不要為了等前台而重按。'),
    );
    fields.insertBefore(guide, publication);
  }

  let notice;
  let announced;
  let noticeLink;
  let noticeTimer;
  let noticeEditorHash;
  function publicArticleUrl(path) {
    // The site routes by actual filename (not by editable frontmatter slug).
    const name = typeof path === 'string' && path.match(/^\/?src\/content\/posts\/([^/\\]+)\.md$/u)?.[1];
    if (!name || name === '.' || name === '..') return null;
    return '/post/new/' + encodeURIComponent(name) + '/';
  }
  function showPublicationNotice(phase, entry) {
    if (!postEditor.test(location.hash)) return;
    const value = entry?.toJS?.() ?? entry;
    const currentCollection = location.hash.match(postEditor)?.[1];
    if (!value || value.collection !== currentCollection) return;
    const url = publicArticleUrl(value.path);
    if (!url) return;
    // Ignore event hooks from associated entries, not the open entry. New
    // entries have no URL filename yet and are matched by collection.
    const editing = location.hash.match(/\/entries\/([^/?#]+)/u)?.[1];
    if (editing) {
      let current;
      try { current = decodeURIComponent(editing); } catch { return; }
      if (current !== value.slug && publicArticleUrl('src/content/posts/' + current + '.md') !== url) return;
    }
    const mode = value.data?.publication_mode;
    let text;
    if (mode === 'draft') text = '草稿已存入 GitHub，目前不會公開。';
    else if (mode === 'scheduled') text = '排程已存入 GitHub。到設定時間後，仍需等前台部署。';
    else if (mode === 'now') text = phase === 'publish'
      ? '已送出發布。前台需要部署，先等 3–5 分鐘，不用再按。更新舊文時，請確認新版內容。'
      : '已儲存至 GitHub。若已按發布，先等前台部署，不用再按。';
    else text = '已儲存至 GitHub。是否公開請看文章的發布方式。';

    if (!notice) {
      notice = make('aside', '', 'itigre-publish-notice');
      announced = make('p');
      announced.setAttribute('role', 'status');
      announced.setAttribute('aria-atomic', 'true');
      noticeLink = make('a', '開啟前台文章');
      noticeLink.target = '_blank';
      noticeLink.rel = 'noopener noreferrer';
      const close = make('button', '關閉');
      close.type = 'button';
      close.setAttribute('aria-label', '關閉發布提醒');
      close.addEventListener('click', () => { notice.hidden = true; });
      notice.append(announced, noticeLink, close);
      document.body.append(notice);
    }
    noticeEditorHash = location.hash;
    notice.hidden = false;
    announced.textContent = text;
    noticeLink.hidden = mode !== 'now';
    if (mode === 'now') noticeLink.href = url;
    else noticeLink.removeAttribute('href');
    // Do not leave a previous article’s message on screen indefinitely.
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (!notice.contains(document.activeElement)) notice.hidden = true;
    }, 30000);
  }

  for (const [name, phase] of [['postSave', 'save'], ['postPublish', 'publish']]) {
    window.CMS?.registerEventListener?.({
      name,
      handler: ({ entry }) => { showPublicationNotice(phase, entry); },
    });
  }

  let scheduled = false;

  function addAdvancedOptions() {
    scheduled = false;

    // Match only the main edit pane of the two post collections. Keep Sveltia's
    // fields in their original DOM and data model so opening this control cannot
    // change a field value or interfere with the preview.
    if (!postEditor.test(location.hash)) return;

    const title = document.querySelector('section[data-key-path="title"]');
    const fields = title?.parentElement;
    if (!fields?.querySelector(':scope > section[data-key-path="publication_mode"]')) return;
    addPublicationGuide(fields);
    const date = fields.querySelector(':scope > section[data-key-path="date"]');
    if (!date || fields.querySelector(':scope > .itigre-editor-options')) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'itigre-editor-options';
    button.textContent = '進階設定';
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => {
      const expanded = button.getAttribute('aria-expanded') === 'true';
      button.setAttribute('aria-expanded', String(!expanded));
    });
    fields.insertBefore(button, date);
  }

  function scheduleUpdate() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(addAdvancedOptions);
  }

  new MutationObserver(scheduleUpdate).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', () => {
    if (notice && (!postEditor.test(location.hash) ||
      (!noticeEditorHash.includes('/new') && noticeEditorHash !== location.hash))) notice.hidden = true;
    scheduleUpdate();
  });
  scheduleUpdate();
})();
