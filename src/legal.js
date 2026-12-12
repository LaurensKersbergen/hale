// The pages Hale serves about itself: the privacy statement, the terms and the security page.
// They are the Markdown files in docs/, shown as simple HTML at /privacy, /terms and /security.
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, stripComments, withoutCode } from './markdown.js';

const DOCS_DIR = fileURLToPath(new URL('../docs/', import.meta.url));

export const LEGAL_PAGES = {
  '/privacy': { file: 'privacy.md', name: 'Privacy statement' },
  '/terms': { file: 'terms.md', name: 'Terms of use' },
  '/security': { file: 'security.md', name: 'Security' },
};

// The pages point at each other by file name. Other files of the repository are not served.
const OWN_LINKS = { 'privacy.md': '/privacy', 'terms.md': '/terms', 'security.md': '/security' };
const linkFor = (href) => OWN_LINKS[href.replace(/^(?:\.\/|docs\/)/, '')] || null;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A sentence the owner of the service still has to write is marked like this in the files.
// A marker inside a comment is a note for the editor and does not count: the page does not
// show it either.
const OPEN_DECISION = /\[DECISION\b/g;
export const openDecisions = (markdown) => (stripComments(markdown).match(OPEN_DECISION) || []).length;

// A page is a few thousand words. A file far larger than that is not one of these pages, and
// it is not read, rendered or served.
export const MAX_PAGE_BYTES = 512 * 1024;

// The version of the privacy statement a person agrees to. It is the line "Version: ..." in
// docs/privacy.md and nowhere else: whoever changes the statement changes that line.
// A line like it inside a comment or a code block is not the version: neither is something
// the page says in its own words.
export function privacyVersionOf(markdown) {
  return /^Version:[ \t]*(\S[^\n]{0,39}?)[ \t]*$/m.exec(withoutCode(stripComments(markdown)))?.[1] || 'unversioned';
}

// One page as HTML. No script and no inline style: the content security policy allows neither.
export function legalHtml(markdown, name) {
  const title = /^#\s+(.+?)\s*$/m.exec(markdown)?.[1] || name;
  const draft = openDecisions(markdown) > 0;
  const nav = Object.entries(LEGAL_PAGES).map(([path, page]) => `<a href="${path}">${escape(page.name)}</a>`).join(' · ');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${escape(title)} · Hale</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/brand.css">
<link rel="stylesheet" href="/tokens.css">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main class="doc">
<p class="doc-nav"><a href="/">Hale</a> · ${nav}</p>
${draft ? '<p class="notice is-warn doc-draft" role="note"><strong>Draft: not final.</strong> Parts of this page are still open. They are marked [DECISION].</p>' : ''}
${renderMarkdown(markdown, { linkFor })}
</main>
</body>
</html>
`;
}

// Reads the files as they are on disk, and again when one changes. A page is rendered once
// per change of its file (its time of change and size), not once per request; so are the
// version and the count of open decisions.
//   dir       where the Markdown files are (docs/ of this repository)
//   maxBytes  a larger file is not read: it counts as a page that is not there
export function createLegal({ dir = DOCS_DIR, maxBytes = MAX_PAGE_BYTES } = {}) {
  const cache = new Map();
  function read(file) {
    const path = dir.endsWith('/') ? dir + file : `${dir}/${file}`;
    let stamp;
    let size;
    try {
      const s = statSync(path);
      stamp = `${s.mtimeMs}:${s.size}`;
      size = s.size;
    } catch {
      cache.delete(file);
      return null;
    }
    const known = cache.get(file);
    if (known?.stamp === stamp) return known;
    const markdown = size > maxBytes ? null : readFileSync(path, 'utf8');
    const entry = { stamp, markdown, html: null, facts: null, tooLarge: markdown == null };
    cache.set(file, entry);
    return entry;
  }
  return {
    // The page at this path as HTML, or null when there is no such page or its file is missing.
    page(path) {
      const page = LEGAL_PAGES[path];
      const entry = page ? read(page.file) : null;
      if (!entry || entry.tooLarge) return null;
      entry.html ??= legalHtml(entry.markdown, page.name);
      return entry.html;
    },
    // What consent is recorded against, and whether the statement is finished. open_decisions
    // is null when there is no statement to serve: the file is missing, or too large
    // (too_large: true).
    privacy() {
      const entry = read(LEGAL_PAGES['/privacy'].file);
      if (!entry) return { version: 'unversioned', open_decisions: null };
      if (entry.tooLarge) return { version: 'unversioned', open_decisions: null, too_large: true };
      entry.facts ??= { version: privacyVersionOf(entry.markdown), open_decisions: openDecisions(entry.markdown) };
      return { ...entry.facts };
    },
  };
}
