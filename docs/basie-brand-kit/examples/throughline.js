// One optional, user-initiated film. The poster, description and a link to
// the local MP4 remain usable without JavaScript or an inline H.264 decoder.
(() => {
  const film = document.querySelector('.basie-film');
  if (!film) return;
  const link = film.querySelector('.film-link');
  const video = film.querySelector('video');
  const button = film.querySelector('.play');
  const label = button.querySelector('span');
  const time = button.querySelector('.remaining');
  const duration = time.textContent;
  const options = [...film.querySelectorAll('[data-scene]')];
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  function update() {
    const playing = !video.paused && !video.ended;
    button.toggleAttribute('data-playing', playing);
    label.textContent = playing ? 'Pause' : video.ended ? 'Replay' : video.currentTime ? 'Resume' : 'Play film';
    time.textContent = Number.isFinite(video.duration) && !video.ended
      ? `0:${String(Math.ceil(video.duration - video.currentTime)).padStart(2, '0')}` : duration;
  }
  function reset() {
    video.hidden = true;
    if (video.hasAttribute('src')) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    update();
  }
  function fallback() {
    if (!video.hasAttribute('src')) return;
    reset();
    link.hidden = false;
    if (button.matches(':focus')) link.focus({ preventScroll: true });
    button.hidden = true;
  }

  // Never replace a paused frame with a different theme's video. Selecting
  // another theme returns to the matching poster without preloading a film.
  function theme(mode) {
    const root = document.documentElement;
    if (mode === root.dataset.theme) return;
    reset();
    root.dataset.theme = mode;
    const key = mode === 'dark' ? 'night' : 'dawn';
    for (const el of document.querySelectorAll('[data-dawn][data-night]')) {
      el.setAttribute(el.tagName === 'IMG' ? 'src' : 'href', el.dataset[key]);
    }
    for (const option of options) option.setAttribute('aria-pressed', String(option.dataset.scene === mode));
    button.hidden = !video.canPlayType('video/mp4');
    link.hidden = !button.hidden;
  }
  const sync = () => theme(dark.matches ? 'dark' : 'light');
  sync();
  dark.addEventListener('change', sync);
  reduce.addEventListener('change', () => { if (reduce.matches) reset(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) video.pause(); });
  for (const option of options) {
    option.addEventListener('click', () => theme(option.dataset.scene));
    option.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const next = options.find(el => el !== option);
      theme(next.dataset.scene);
      next.focus();
    });
  }
  film.querySelector('.switch').hidden = false;
  film.addEventListener('keydown', event => { if (event.key === 'Escape') reset(); });
  for (const event of ['play', 'pause', 'ended', 'timeupdate']) video.addEventListener(event, update);
  video.addEventListener('playing', () => { if (!video.paused) video.hidden = false; });
  video.addEventListener('ended', () => { video.hidden = true; });
  video.addEventListener('error', fallback);
  button.addEventListener('click', async () => {
    if (!video.paused) return video.pause();
    if (!video.hasAttribute('src')) video.src = link.href;
    try {
      await video.play();
    } catch (error) {
      // A quick pause, theme change or Escape can supersede the play request.
      if (error.name !== 'AbortError') fallback();
    }
  });
})();
