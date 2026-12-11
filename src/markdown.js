// A small Markdown renderer for the pages Hale serves about itself: the privacy statement,
// the terms and the security page. It knows headings, paragraphs, lists, tables, links, code,
// bold and emphasis. Anything else comes out as text.
//
// The rule that keeps it safe: every character of the Markdown passes through escape() before
// it reaches the output, and the only tags in the output are the ones written out in this
// file. A tag in the Markdown is shown as text, never as a tag. A link gets an address only
// when it starts with http:// or https://, or when linkFor() names a page of this server.

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const WEB_ADDRESS = /^https?:\/\/[^\s<>"'`\\]+$/i;

// The address a link may point to, or null when it gets none.
function addressOf(href, linkFor) {
  const own = linkFor ? linkFor(href) : null;
  if (typeof own === 'string' && /^\/[a-z0-9/_-]*$/.test(own)) return own;
  return WEB_ADDRESS.test(href) ? href : null;
}

// One line of text: code, links, bold and emphasis. Works from left to right and escapes
// everything it does not recognise.
function inline(text, linkFor) {
  let out = '';
  let rest = text;
  const patterns = [
    // `code`
    [/^`([^`]+)`/, (m) => `<code>${escape(m[1])}</code>`],
    // [text](address)
    [/^\[([^\]]*)\]\(([^)\s]*)\)/, (m) => {
      const to = addressOf(m[2], linkFor);
      const label = inline(m[1], null);
      return to ? `<a href="${escape(to)}" rel="noopener noreferrer">${label}</a>` : label;
    }],
    // <https://example.com>
    [/^<(https?:\/\/[^\s<>"'`\\]+)>/i, (m) => `<a href="${escape(m[1])}" rel="noopener noreferrer">${escape(m[1])}</a>`],
    // **bold**
    [/^\*\*([^*]+(?:\*[^*]+)*?)\*\*/, (m) => `<strong>${inline(m[1], linkFor)}</strong>`],
    // *emphasis*
    [/^\*([^*\s][^*]*?)\*/, (m) => `<em>${inline(m[1], linkFor)}</em>`],
  ];
  while (rest) {
    const next = rest.search(/[`[<*]/);
    if (next < 0) {
      out += escape(rest);
      break;
    }
    out += escape(rest.slice(0, next));
    rest = rest.slice(next);
    let matched = false;
    for (const [pattern, build] of patterns) {
      const m = pattern.exec(rest);
      if (!m) continue;
      out += build(m);
      rest = rest.slice(m[0].length);
      matched = true;
      break;
    }
    if (!matched) {
      out += escape(rest[0]);
      rest = rest.slice(1);
    }
  }
  return out;
}

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
const isTableRule = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line) && line.includes('|');

// Markdown in, HTML out.
//   linkFor(address)  optional: answers a path on this server ("/privacy") for an address the
//                     pages use among themselves, or null
export function renderMarkdown(markdown, { linkFor = null } = {}) {
  // Comments are notes for whoever edits the file. They are left out, not shown.
  const lines = String(markdown).replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const out = [];
  let paragraph = [];
  let list = null; // { tag, items }
  const text = (s) => inline(s, linkFor);
  const endParagraph = () => {
    if (paragraph.length) out.push(`<p>${text(paragraph.join(' '))}</p>`);
    paragraph = [];
  };
  const endList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((item) => `<li>${text(item.join(' '))}</li>`).join('')}</${list.tag}>`);
    list = null;
  };
  const end = () => {
    endParagraph();
    endList();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = /^\s*```/.test(line);
    if (fence) {
      end();
      const body = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      out.push(`<pre><code>${escape(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (line.trim() === '') {
      end();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      end();
      out.push(`<h${heading[1].length}>${text(heading[2])}</h${heading[1].length}>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      end();
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim() !== ''; i++) rows.push(cells(lines[i]));
      i--;
      const row = (tag, row) => `<tr>${head.map((_, n) => `<${tag}>${text(row[n] ?? '')}</${tag}>`).join('')}</tr>`;
      out.push(`<div class="table-wrap"><table><thead>${row('th', head)}</thead><tbody>${rows.map((r) => row('td', r)).join('')}</tbody></table></div>`);
      continue;
    }
    const item = /^\s*(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/.exec(line);
    if (item) {
      endParagraph();
      const tag = item[1] ? 'ul' : 'ol';
      if (list && list.tag !== tag) endList();
      if (!list) list = { tag, items: [] };
      list.items.push([item[3]]);
      continue;
    }
    // A line that goes on from the one before it.
    if (list && /^\s+\S/.test(line)) list.items[list.items.length - 1].push(line.trim());
    else {
      endList();
      paragraph.push(line.trim());
    }
  }
  end();
  return out.join('\n');
}
