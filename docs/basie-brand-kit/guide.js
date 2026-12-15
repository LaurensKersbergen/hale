// Guide-only controls. The standalone examples never depend on this file.
(() => {
  const one = (selector) => document.querySelector(selector);
  const root = document.documentElement;
  document.addEventListener('pointerdown', () => { root.dataset.pointer = ''; }, true);
  document.addEventListener('keydown', () => { delete root.dataset.pointer; }, true);

  // The same set of links becomes a disclosure when it won't fit on the bar.
  const masthead = one('.masthead');
  const toggle = one('.index-toggle');
  const nav = one('#chapters');
  const compact = matchMedia('(max-width: 58rem)');
  const links = Array.from(nav.querySelectorAll('a'));
  const chapters = links.map(link => one(link.hash));
  function setMenu(open) {
    toggle.setAttribute('aria-expanded', String(open));
    nav.inert = compact.matches && !open;
  }
  function closeOutside(event) {
    if (toggle.getAttribute('aria-expanded') === 'true' &&
        !nav.contains(event.target) && !toggle.contains(event.target)) setMenu(false);
  }
  toggle.hidden = false;
  setMenu(false);
  compact.addEventListener('change', () => setMenu(false));
  toggle.addEventListener('click', () => setMenu(nav.inert));
  nav.addEventListener('click', event => { if (event.target.closest('a')) setMenu(false); });
  document.addEventListener('pointerdown', closeOutside);
  document.addEventListener('focusin', closeOutside);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      setMenu(false);
      toggle.focus();
    }
  });

  let current;
  function markChapter() {
    const top = masthead.offsetHeight + 1;
    const last = scrollY + innerHeight >= root.scrollHeight - 1;
    const active = last ? links.at(-1) : links[chapters.findLastIndex(s => s.getBoundingClientRect().top <= top)];
    masthead.classList.toggle('pinned', scrollY > 0);
    if (active === current) return;
    current?.removeAttribute('aria-current');
    active?.setAttribute('aria-current', 'location');
    current = active;
  }
  addEventListener('scroll', markChapter, { passive: true });
  new ResizeObserver(markChapter).observe(one('main'));

  // One initial hover delay for the whole palette. Moving between colours is immediate.
  const hover = matchMedia('(hover: hover) and (pointer: fine)');
  let hintTimer, hinted, warmUntil = 0;
  function clearHint() {
    clearTimeout(hintTimer);
    if (!hinted) return;
    delete hinted.dataset.hint;
    hinted = null;
    warmUntil = performance.now() + 350;
  }
  for (const swatch of document.querySelectorAll('.swatch')) {
    swatch.addEventListener('pointerenter', event => {
      if (!hover.matches || event.pointerType === 'touch') return;
      clearHint();
      const show = mode => {
        swatch.dataset.hint = mode;
        hinted = swatch;
      };
      if (performance.now() < warmUntil) show('instant');
      else hintTimer = setTimeout(() => show('first'), 400);
    });
    swatch.addEventListener('pointerleave', clearHint);
  }
  document.addEventListener('keydown', clearHint);

  const notice = one('#notice');
  let timeout;
  function announce(text) {
    clearTimeout(timeout);
    notice.textContent = text;
    timeout = setTimeout(() => { notice.textContent = ''; }, 2200);
  }

  async function copy(text, source) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Local files, non-secure contexts and embedded previews may not expose Clipboard.
      const active = document.activeElement;
      const field = document.createElement('textarea');
      field.className = 'copy-field';
      field.readOnly = true;
      field.value = text;
      document.body.append(field);
      field.select();
      let done = false;
      try { done = document.execCommand('copy'); } catch { /* offer native selection below */ }
      field.remove();
      active?.focus({ preventScroll: true });
      if (!done) {
        const range = document.createRange();
        range.selectNodeContents(source);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return false;
      }
    }
    return true;
  }

  // Only the last press should confirm, even if a clipboard prompt resolves late.
  let copyId = 0, resetCopy, feedbackTimer;
  one('#copy-brief').hidden = false;
  for (const button of document.querySelectorAll('[data-copy-from]')) {
    button.addEventListener('click', async () => {
      const id = ++copyId;
      clearHint();
      const source = document.getElementById(button.dataset.copyFrom);
      const text = source.textContent.trim();
      const done = await copy(text, source);
      if (id !== copyId) return;
      clearTimeout(feedbackTimer);
      resetCopy?.();
      const label = button.querySelector('.tip, .copy-label');
      const original = label.textContent;
      const state = done ? 'data-copied' : 'data-selected';
      button.setAttribute(state, '');
      label.textContent = done ? 'Copied' : 'Use Copy';
      announce(done ? (button.dataset.colour ? `Copied ${text}` : 'Brief copied') : 'Selected. Use your device’s Copy command.');
      resetCopy = () => {
        button.removeAttribute(state);
        label.textContent = original;
      };
      feedbackTimer = setTimeout(resetCopy, 1600);
    });
  }

  const invert = one('#invert');
  const signatureLink = one('#signature-link');
  const milkLink = signatureLink.getAttribute('href');
  invert.hidden = false;
  invert.addEventListener('click', () => {
    const light = invert.getAttribute('aria-pressed') === 'false';
    invert.setAttribute('aria-pressed', String(light));
    one('.signature').dataset.theme = light ? 'light' : 'dark';
    signatureLink.href = light ? milkLink.replace('lockup-milk.svg', 'lockup-ink.svg') : milkLink;
  });

  const trace = one('#trace');
  const drawing = one('.drafting');
  trace.hidden = false;
  trace.addEventListener('click', () => {
    trace.setAttribute('aria-pressed', String(drawing.classList.toggle('tracing')));
  });

  const sample = one('#specimen');
  const family = one('#family');
  const italic = one('#italic');
  function setFace() {
    sample.dataset.headline = family.value;
    one('#weight').textContent = family.selectedOptions[0].dataset.weight;
  }
  family.addEventListener('change', setFace);
  italic.addEventListener('click', () => {
    italic.setAttribute('aria-pressed', String(sample.classList.toggle('slanted')));
  });
  one('#restore').addEventListener('click', () => {
    family.selectedIndex = 0;
    sample.value = sample.defaultValue;
    sample.classList.remove('slanted');
    italic.setAttribute('aria-pressed', 'false');
    setFace();
    announce('Specimen reset');
  });
  setFace();
  one('.type-tools').hidden = false;
})();
