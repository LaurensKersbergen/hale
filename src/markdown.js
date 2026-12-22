// A small Markdown renderer for the pages Hale serves about itself: the privacy statement,
// the terms and the security page. It knows headings, paragraphs, lists, tables, links, code,
// bold and emphasis. Anything else comes out as text.
//
// The rule that keeps it safe: every character of the Markdown passes through escape() before
// it reaches the output, and the only tags in the output are the ones written out in this
// file. A tag in the Markdown is shown as text, never as a tag. A link gets an address only
// when it starts with http:// or https://, or when linkFor() names a page of this server.

export const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const WEB_ADDRESS = /^https?:\/\/[^\s<>"'`\\]+$/i;

// The address a link may point to, or null when it gets none.
function addressOf(href, linkFor) {
  const own = linkFor ? linkFor(href) : null;
  if (typeof own === 'string' && /^\/[a-z0-9/_-]*$/.test(own)) return own;
  return WEB_ADDRESS.test(href) ? href : null;
}

// One line of text: code, links, bold and emphasis. Works from left to right and escapes
// everything it does not recognise. It never looks at the same stretch of text twice for the
// same thing, so a line of a hundred thousand brackets costs no more than its length.
//   links  false inside the text of a link: a link in a link is shown as its text
const CODE = /`([^`]+)`/y;
const AUTOLINK = /<(https?:\/\/[^\s<>"'`\\]+)>/iy;
const BOLD = /\*\*([^*]+(?:\*[^*]+)*?)\*\*/y;
const EMPHASIS = /\*([^*\s][^*]*?)\*/y;
const SPECIAL = /[`[<*]/g;
const ADDRESS_END = /[)\s]/g;

function inline(text, linkFor, links = true) {
  let out = '';
  let at = 0;
  // Where the next "]" is, and where an address that starts at a given place would end.
  // Remembered, so a long run of "[" or "](" is searched once and not once per character.
  let close = -2;
  let stopFrom = 0;
  let stop = -2;
  const sticky = (pattern) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };
  // The first ")" or white space at or after this place, or -1.
  const addressEnd = (from) => {
    const known = stop !== -2 && from >= stopFrom && (stop === -1 || stop >= from);
    if (!known) {
      ADDRESS_END.lastIndex = from;
      const m = ADDRESS_END.exec(text);
      stopFrom = from;
      stop = m ? m.index : -1;
    }
    return stop;
  };
  // [text](address) at this place: { label, address, end }, or null.
  const linkAt = () => {
    if (close !== -1 && close < at) close = text.indexOf(']', at);
    if (close === -1 || text[close + 1] !== '(') return null;
    const end = addressEnd(close + 2);
    if (end === -1 || text[end] !== ')') return null;
    return { label: text.slice(at + 1, close), address: text.slice(close + 2, end), end: end + 1 };
  };
  while (at < text.length) {
    SPECIAL.lastIndex = at;
    const next = SPECIAL.exec(text);
    if (!next) {
      out += escape(text.slice(at));
      break;
    }
    out += escape(text.slice(at, next.index));
    at = next.index;
    const char = text[at];
    let m = null;
    if (char === '`' && (m = sticky(CODE))) {
      out += `<code>${escape(m[1])}</code>`;
    } else if (char === '[') {
      const link = linkAt();
      if (link) {
        const to = links ? addressOf(link.address, linkFor) : null;
        const label = inline(link.label, null, false);
        out += to ? `<a href="${escape(to)}" rel="noopener noreferrer">${label}</a>` : label;
        at = link.end;
        continue;
      }
    } else if (char === '<' && (m = sticky(AUTOLINK))) {
      out += links ? `<a href="${escape(m[1])}" rel="noopener noreferrer">${escape(m[1])}</a>` : escape(m[1]);
    } else if (char === '*' && (m = sticky(BOLD))) {
      out += `<strong>${inline(m[1], linkFor, links)}</strong>`;
    } else if (char === '*' && (m = sticky(EMPHASIS))) {
      out += `<em>${inline(m[1], linkFor, links)}</em>`;
    }
    if (m) at += m[0].length;
    else {
      out += escape(char);
      at += 1;
    }
  }
  return out;
}

const isFence = (line) => /^\s*```/.test(line);

// The Markdown without its comments. A comment is a note for whoever edits the file: it is
// left out, not shown, and nothing in it counts. Inside a code block "<!--" is text like any
// other and stays. A comment that is never closed is no comment: it is shown as text, so it
// cannot hide the rest of the page. One pass over the text.
export function stripComments(markdown) {
  const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n');
  let lastCloser = -1;
  for (let i = lines.length - 1; i >= 0 && lastCloser < 0; i--) if (lines[i].includes('-->')) lastCloser = i;
  if (lastCloser < 0) return lines.join('\n');
  const out = [];
  let inFence = false;
  let inComment = false;
  let current = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let at = 0;
    if (inComment) {
      const end = line.indexOf('-->');
      if (end < 0) continue;
      inComment = false;
      at = end + 3;
    } else if (isFence(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    } else if (inFence) {
      out.push(line);
      continue;
    }
    while (at <= line.length) {
      const start = line.indexOf('<!--', at);
      if (start < 0) {
        current += line.slice(at);
        break;
      }
      const end = line.indexOf('-->', start + 4);
      if (end >= 0) {
        current += line.slice(at, start);
        at = end + 3;
      } else if (i < lastCloser) {
        current += line.slice(at, start);
        inComment = true;
        break;
      } else {
        current += line.slice(at);
        break;
      }
    }
    if (!inComment) {
      out.push(current);
      current = '';
    }
  }
  if (current) out.push(current);
  return out.join('\n');
}

// The same text without its code blocks: what is left is what the page says in its own words.
export function withoutCode(markdown) {
  const out = [];
  let inFence = false;
  for (const line of String(markdown).split('\n')) {
    if (isFence(line)) inFence = !inFence;
    else if (!inFence) out.push(line);
  }
  return out.join('\n');
}

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
const isTableRule = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line) && line.includes('|');

// Markdown in, HTML out.
//   linkFor(address)  optional: answers a path on this server ("/privacy") for an address the
//                     pages use among themselves, or null
export function renderMarkdown(markdown, { linkFor = null } = {}) {
  // Comments are notes for whoever edits the file. They are left out, not shown.
  const lines = stripComments(markdown).split('\n');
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
