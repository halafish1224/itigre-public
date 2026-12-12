// Shared final layout for Astro output and preserved hand-authored documents.
// Run after social metadata extraction so branding never changes an OG title.
export function siteLayout(html) {
  const skip = '<a class="skip-link" href="#main">跳至主內容</a>';
  html = html.replace(/(<title\b[^>]*>)([\s\S]*?)(<\/title>)/iu, (_, open, title, close) => {
    const label = title.trim().replace(/^ITIGRE\s*｜\s*/iu, '')
      .replace(/(?:\s*[·|・｜]\s*ITIGRE(?:\s*\|\s*生活隨至)?)+$/iu, '').trim();
    return open + (label && !/^ITIGRE$/iu.test(label) ? label : '首頁') + '｜ITIGRE' + close;
  });
  if (!/<main\b/iu.test(html) || html.includes(skip)) return html;
  html = html.replace(/<a\b(?=[^>]*\bclass="(?:skip|itigre-skip)")(?=[^>]*\bhref="#(?:main|itigre-main)")[^>]*>[^<]*<\/a>/iu, '');
  if (!/\sid=["']main["']/iu.test(html)) {
    html = html.replace(/<main\b[^>]*>/iu, tag => {
      // Leave existing deep links and CSS selectors on the original element.
      if (/\sid=/iu.test(tag)) return tag + '<span id="main" tabindex="-1"></span>';
      return tag.replace(/^<main/iu, '<main id="main"' + (/\stabindex=/iu.test(tag) ? '' : ' tabindex="-1"'));
    });
  }
  return html.replace(/<body\b[^>]*>/iu, tag => tag + skip)
    .replace(/<\/head>/iu, '<link rel="stylesheet" href="/styles/site-access.css"></head>');
}
