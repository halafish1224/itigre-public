(() => {
  const normalize = text => text.normalize('NFKC').toLocaleLowerCase().trim();
  const input = document.querySelector('#archive-search, #knowledge-tree-search');
  const order = document.querySelector('#archive-order');
  const status = input && document.getElementById(input.id + '-status');
  const groups = [...document.querySelectorAll('details > [data-listing]')].map(slot => ({
    slot, details:slot.parentElement,
    searchable:!!slot.closest('#archive-years, .generated-tree-list')
  }));
  const get = async url => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Listing HTTP ' + response.status);
    return response.json();
  };
  function load(group) {
    if (!group.request) {
      group.request = get(group.slot.dataset.listing).then(({html}) => {
        // Only build-generated, same-origin list fragments are read here.
        const template = document.createElement('template');
        template.innerHTML = html;
        return template.content;
      }).catch(error => { group.request = null; throw error; });
    }
    return group.request;
  }
  function retry(group) {
    const button = document.createElement('button');
    button.textContent = '清單載入失敗，重試';
    button.onclick = () => refresh();
    group.slot.replaceChildren(button);
  }
  // Bound the live DOM even when a single branch contains thousands of rows.
  function render(group, source, words) {
    const fragment = source.cloneNode(true);
    let found = 0;
    for (const list of fragment.querySelectorAll('ol,ul')) {
      const rows = [...list.children].filter(row => !words.length ||
        words.every(word => normalize(row.textContent).includes(word)));
      found += rows.length;
      if (order?.value === 'oldest') rows.reverse();
      list.replaceChildren();
      if (!rows.length) { list.closest('section')?.remove(); continue; }
      const more = document.createElement('button');
      more.type = 'button';
      const show = () => {
        const batch = rows.splice(0,40);
        list.append(...batch);
        if (rows.length) more.textContent = '繼續顯示（還有 ' + rows.length + ' 篇）';
        else more.remove();
        return batch[0];
      };
      list.after(more);
      show();
      more.onclick = () => show()?.querySelector('a')?.focus();
    }
    group.slot.replaceChildren(fragment);
    return found;
  }
  let revision = 0;
  let filtering = false;
  async function refresh() {
    const id = ++revision;
    const terms = normalize(input?.value || '').split(/\s+/u).filter(Boolean);
    const searching = !!terms.length;
    if (status) status.textContent = searching ? '搜尋中…' : '';
    let matches = 0, errors = 0;
    const previous = filtering;
    filtering = searching;
    await Promise.all(groups.filter(group => group.searchable).map(async group => {
      const { details, slot } = group;
      if (searching && !previous) group.wasOpen = details.open;
      if (!searching) {
        details.hidden = false;
        if (previous) details.open = group.wasOpen;
        if (!details.open) { slot.replaceChildren(); return; }
      }
      try {
        const source = await load(group);
        if (id !== revision) return;
        const count = render(group, source, terms);
        matches += count;
        if (searching) { details.hidden = !count; details.open = !!count; }
      } catch {
        if (id !== revision) return;
        errors++;
        details.hidden = false;
        details.open = true;
        retry(group);
      }
    }));
    if (status && id === revision) status.textContent = errors ? '部分清單未載入，請重試。'
      : searching ? '找到 ' + matches.toLocaleString('zh-Hant') + ' 篇文章' : '';
  }
  for (const group of groups) {
    const {details,slot} = group;
    const expand = async () => {
      if (!details.open || (filtering && group.searchable)) return;
      slot.textContent = '載入中…';
      try {
        const source = await load(group);
        if (details.open && !(filtering && group.searchable)) render(group,source,[]);
      } catch {
        retry(group);
        slot.firstChild.onclick = expand;
      }
    };
    details.addEventListener('toggle', expand);
    if (details.open) expand();
  }
  function reveal() {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.matches('details')) { target.open = true; target.scrollIntoView(); }
  }
  window.addEventListener('hashchange',reveal);
  reveal();
  let timer;
  input?.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(refresh,160); });
  if (order) {
    document.querySelector('.archive-search-tools').hidden = false;
    const sort = () => {
      const container = document.getElementById('archive-years');
      const sign = order.value === 'oldest' ? 1 : -1;
      [...container.children].sort((a,b) => sign * a.dataset.year.localeCompare(b.dataset.year))
        .forEach(el => container.append(el));
      refresh();
    };
    order.addEventListener('change',sort);
    if (order.value === 'oldest') sort();
  }
  if (input?.value) refresh();

  const shuffle = document.getElementById('shuffle-stories');
  if (!shuffle) return;
  const cards = document.getElementById('discovery-cards');
  const report = document.getElementById('discovery-status');
  let stories;
  shuffle.hidden = false;
  shuffle.addEventListener('click', async () => {
    shuffle.disabled = true;
    try {
      stories ??= await get(document.getElementById('discovery-data').dataset.src);
      const current = new Set([...cards.children].map(card => card.dataset.postId));
      const pool = stories.filter(story => !current.has(story.id));
      const next = [];
      const years = new Set();
      while (pool.length && next.length < 3) {
        const [story] = pool.splice(Math.floor(Math.random()*pool.length),1);
        const year = story.date.slice(0,4);
        if (years.has(year)) continue;
        years.add(year);
        const card = document.createElement('article');
        card.className = 'discovery-card';
        card.dataset.postId = story.id;
        const link = document.createElement('a');
        link.href = story.url;
        if (story.image) {
          const img = new Image(640,400);
          img.src = story.image; img.alt = ''; img.loading = 'lazy'; link.append(img);
        }
        const copy = document.createElement('div');
        copy.className = 'discovery-copy';
        for (const [tag,text] of [['time',story.date],['h3',story.title],['p',story.excerpt],['span','讀這篇記事 ↗']]) {
          if (!text) continue;
          const el = document.createElement(tag);
          el.textContent = text;
          if (tag === 'time') el.dateTime = text;
          copy.append(el);
        }
        link.append(copy); card.append(link); next.push(card);
      }
      if (next.length) cards.replaceChildren(...next);
      report.textContent = '已換上 ' + next.length + ' 篇舊文。';
    } catch { report.textContent = '暫時無法載入，請再試一次。'; }
    finally { shuffle.disabled = false; }
  });
})();
