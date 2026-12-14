// The sheet contains angles, not frames of a pre-eased animation. Its centre is the poster.
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const hover = matchMedia('(hover: hover) and (pointer: fine)');
  for (const button of document.querySelectorAll('.basie-glass[data-frames]')) {
    const canvas = button.querySelector('canvas');
    const poster = button.querySelector('img');
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    const cols = Number(button.dataset.columns);
    const rows = Number(button.dataset.rows);
    const middle = (cols * rows - 1) / 2;
    const duration = Number(button.dataset.duration);
    const size = canvas.width;
    const travel = size * Number(button.dataset.travel || 0);
    const atlas = new Image();
    let loading, ready = false, frame = 0, action = 0;
    let drag = null, dragged = false, angle = 0, lift = 0;
    let lastCell = -1, lastX, lastY;

    function draw() {
      const pose = Math.max(-1, Math.min(1, angle));
      const cell = Math.round(middle * (1 + pose));
      // A small amount of travel follows the hand. Even the outermost
      // views have more than this much clear space on all four sides.
      const x = Math.round(travel * pose);
      const y = Math.round(travel * lift);
      if (cell === lastCell && x === lastX && y === lastY) return;
      if (!ready && !poster.naturalWidth) return;
      ctx.clearRect(0, 0, size, size);
      if (ready) {
        ctx.drawImage(atlas, cell % cols * size, Math.floor(cell / cols) * size, size, size, x, y, size, size);
        lastCell = cell;
        lastX = x;
        lastY = y;
      } else {
        // The first touch can arrive before the sheet decodes.
        ctx.drawImage(poster, x, y, size, size);
      }
      if (canvas.hidden) {
        canvas.hidden = false;
        poster.hidden = true;
      }
    }

    function interrupt() {
      cancelAnimationFrame(frame);
      frame = 0;
      return ++action;
    }

    function rest() {
      angle = lift = 0;
      lastCell = -1;
      poster.hidden = false;
      canvas.hidden = true;
    }

    function reset() {
      interrupt();
      if (drag) {
        dragged = true;
        if (button.hasPointerCapture(drag.id)) button.releasePointerCapture(drag.id);
        drag = null;
      }
      rest();
    }

    function load() {
      if (loading) return loading;
      button.setAttribute('aria-busy', 'true');
      atlas.src = button.dataset.frames;
      loading = atlas.decode().then(() => {
        if (atlas.naturalWidth !== size * cols || atlas.naturalHeight !== size * rows) throw Error('Unexpected frame sheet');
        ready = true;
        if (angle || lift) draw();
      }).catch(() => {
        reset();
        button.disabled = true;
        button.setAttribute('aria-label', 'Dayglass, still image');
      }).finally(() => button.removeAttribute('aria-busy'));
      return loading;
    }

    function animate(sample) {
      const start = performance.now();
      function tick(now) {
        frame = 0;
        if (!sample(Math.max(0, now - start))) return rest();
        draw();
        frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    }

    // Critically damped return, starting at the actual release angle and
    // velocity. Grabbing it again interrupts this curve wherever it is.
    function settle(velocity = 0) {
      interrupt();
      const from = angle, height = lift, rate = 15;
      animate(ms => {
        const t = ms / 1000, decay = Math.exp(-rate * t);
        angle = (from + (velocity + rate * from) * t) * decay;
        lift = height * (1 + rate * t) * decay;
        return decay > 0.2 || Math.abs(angle) > 0.006 || Math.abs(lift) > 0.015;
      });
    }

    function configure() {
      reset();
      if (button.disabled) return;
      button.setAttribute('aria-label', reduce.matches
        ? 'Switch still view of the glass flower'
        : 'Drag to turn the glass flower or tap to play. Arrow keys show still views. Escape resets.');
    }
    button.disabled = false;
    configure();
    reduce.addEventListener('change', configure);
    window.addEventListener('blur', reset);
    button.addEventListener('pointerenter', event => {
      if (hover.matches && event.pointerType === 'mouse' && !reduce.matches) load();
    });
    button.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0 || drag || button.disabled) return;
      interrupt();
      dragged = false;
      // Invert the resistance curve so a re-grab begins at the visible pose.
      const start = value => Math.atanh(Math.max(-0.999, Math.min(0.999, value)));
      drag = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        turn: start(angle), lift: start(lift), unit: 2.25 / canvas.parentElement.offsetWidth,
        time: event.timeStamp, velocity: 0,
      };
      button.setPointerCapture(event.pointerId);
    });
    function move(event) {
      if (event.pointerId !== drag?.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!dragged) {
        if (Math.hypot(dx, dy) < 4) return;
        // The browser sends a few moves before it recognises a page scroll.
        if (event.pointerType === 'touch' && Math.abs(dy) > Math.abs(dx)) return;
        dragged = true;
        if (!reduce.matches) load();
      }
      if (reduce.matches) return;
      const next = Math.tanh(drag.turn + dx * drag.unit);
      const dyTilt = Math.tanh(drag.lift + dy * drag.unit);
      if (next === angle && dyTilt === lift) return;
      const dt = Math.max(1, event.timeStamp - drag.time);
      const speed = (next - angle) * 1000 / dt;
      drag.velocity = Math.max(-5, Math.min(5, speed));
      drag.time = event.timeStamp;
      angle = next;
      lift = dyTilt;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); });
    }
    button.addEventListener('pointermove', move);
    function release(event) {
      if (event.pointerId !== drag?.id) return;
      const cancelled = event.type !== 'pointerup';
      if (!cancelled) move(event);
      const velocity = !cancelled && event.timeStamp - drag.time < 70 ? drag.velocity : 0;
      drag = null;
      if (cancelled) dragged = true;
      if (!dragged || reduce.matches) return;
      if (angle || lift || velocity) settle(velocity);
      else reset();
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(name, release);

    button.addEventListener('click', async (event) => {
      if (drag || (event.detail && dragged)) return;
      const id = interrupt();
      await load();
      if (id !== action || !ready) return;
      if (reduce.matches || !event.detail) {
        if (!canvas.hidden) return rest();
        angle = 0.6;
        return draw();
      }
      if (!canvas.hidden) return settle();
      animate(ms => {
        const p = Math.PI * ms / duration;
        angle = Math.sin(2 * p) * Math.sin(p);
        return ms < duration;
      });
    });
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') return reset();
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || drag) return;
      event.preventDefault();
      interrupt();
      load();
      lift = 0;
      angle = Math.min(1, Math.max(-1, angle + (event.key === 'ArrowLeft' ? -0.25 : 0.25)));
      if (angle) draw();
      else rest();
    });
  }
})();
