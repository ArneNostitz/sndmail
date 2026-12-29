/* The inbox tour. scrollcraft pins the stage; everything inside it is a
   function of how far that stage has been scrolled, in screen heights. */
(function () {
  'use strict';
  var root = document.documentElement;
  var act = document.getElementById('inbox');
  var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Screens of scroll each email holds, then the empty inbox.
  var HOLD = [0.7, 0.8, 1.2, 1, 1.1, 1, 1.1];
  var ZERO = 1.6;
  var SWAP = 0.18; // the end of each hold, where the email leaves

  // Too little height to pin a whole window (or huge zoom): plain page instead.
  if (innerHeight < 540) {
    root.classList.remove('js');
    act.setAttribute('data-sc-act', 'flow');
    act.removeAttribute('data-sc-span');
    window.ScrollCraft.mount(document.body);
    return;
  }

  window.ScrollCraft.mount(document.body);

  var stage = act.querySelector('[data-sc-stage]');
  var mails = [].slice.call(act.querySelectorAll('.mail'));
  var rows = [].slice.call(document.querySelectorAll('#rows li'));
  var count = document.getElementById('count');
  var query = document.getElementById('query');
  var words = query.textContent;
  var toast = document.getElementById('toast');
  var starts = [], total = 0;
  HOLD.forEach(function (h) { starts.push(total); total += h; });

  var clamp = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; };
  var ease = function (x) { x = clamp(x); return x * x * (3 - 2 * x); };

  var steps = mails.map(function (m) {
    return [].slice.call(m.querySelectorAll('[data-at]')).map(function (el) {
      return { el: el, at: parseFloat(el.dataset.at) };
    });
  });

  var top = 0, travel = 1, cur = 0, open = 0, raf = 0;

  function measure() {
    top = act.getBoundingClientRect().top + scrollY;
    travel = Math.max(act.offsetHeight - stage.offsetHeight, 1);
  }
  function target() {
    return clamp((scrollY - top) / travel) * (total + ZERO);
  }

  function paint() {
    var gone = 0, now = 0, left = 0;
    mails.forEach(function (m, i) {
      var len = HOLD[i] - SWAP;
      var t = clamp((cur - starts[i]) / len);
      var out = ease((cur - starts[i] - len) / SWAP);
      var before = i ? ease((cur - starts[i] + SWAP) / SWAP) : 1;
      var on = before > 0 && out < 1;
      m.style.visibility = on ? 'visible' : 'hidden';
      m.inert = !(before > 0.5 && out <= 0.5);
      if (on) {
        m.style.opacity = clamp(before * 2 - 1) * clamp(1 - out * 2);
        m.style.setProperty('--shift', calm ? '0px' : ((1 - before) * 40 - out * 40) + 'px');
        m.style.setProperty('--t', t);
        steps[i].forEach(function (s) { s.el.classList.toggle('on', t >= s.at); });
      }
      var li = rows[i];
      li.style.opacity = 1 - out;
      li.style.setProperty('--x', calm ? 0 : out);
      li.style.setProperty('--up', gone);
      li.firstElementChild.disabled = out > 0.5;
      gone += out;
      if (out <= 0.5) left++; else now = i + 1;
      if (i === 5) {
        var typed = Math.round(words.length * clamp((t - 0.08) / 0.46));
        if (query.dataset.n !== String(typed)) {
          query.dataset.n = typed;
          query.textContent = words.slice(0, typed);
        }
      }
    });
    rows.forEach(function (li, i) { li.classList.toggle('is-open', i === now); });
    if (now !== open) {
      if (now > open) say(now - 1);
      else toast.classList.remove('on');
      open = now;
      count.textContent = left;
    }
    var z = clamp((cur - total + SWAP) / (ZERO * 0.62));
    stage.style.setProperty('--clear', ease(cur / total));
    stage.style.setProperty('--z', ease(z));
    stage.classList.toggle('is-zero', z > 0.08);
  }

  function tick() {
    var to = target();
    cur += (to - cur) * (calm ? 1 : 0.2);
    if (Math.abs(to - cur) < 0.0008) cur = to;
    paint();
    raf = cur === to ? 0 : requestAnimationFrame(tick);
  }
  function wake() { if (!raf) raf = requestAnimationFrame(tick); }

  function go(i) {
    var at = i >= mails.length ? total + ZERO * 0.8 : starts[i] + (i ? (HOLD[i] - SWAP) * 0.86 : 0);
    scrollTo({ top: top + at / (total + ZERO) * travel, behavior: calm ? 'auto' : 'smooth' });
  }

  var hide;
  function say(i) {
    toast.firstElementChild.textContent = rows[i].querySelector('b').textContent + ' archived';
    toast.lastElementChild.onclick = function () { toast.classList.remove('on'); go(i); };
    toast.classList.add('on');
    clearTimeout(hide);
    hide = setTimeout(function () { toast.classList.remove('on'); }, 2600);
  }

  rows.forEach(function (li, i) {
    li.firstElementChild.addEventListener('click', function () { go(i); });
  });

  function press(key) {
    var cap = act.querySelector('[data-key="' + key + '"]');
    if (cap) {
      cap.classList.add('hit');
      setTimeout(function () { cap.classList.remove('hit'); }, 180);
    }
    go(key === 'k' ? Math.max(open - 1, 0) : open + 1);
  }
  act.querySelectorAll('[data-key]').forEach(function (b) {
    b.addEventListener('click', function () { press(b.dataset.key); });
  });
  addEventListener('keydown', function (e) {
    var k = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey || e.altKey || !/^[jke]$/.test(k)) return;
    if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (scrollY > top + travel + innerHeight * 0.5) return;
    press(k);
  });

  act.querySelectorAll('[data-fold]').forEach(function (b) {
    b.addEventListener('click', function () {
      b.closest('.thread').querySelectorAll('details').forEach(function (d) { d.open = !!b.dataset.fold; });
    });
  });

  addEventListener('scroll', wake, { passive: true });
  addEventListener('resize', function () { measure(); wake(); });
  addEventListener('load', function () { measure(); wake(); });
  measure();
  cur = target();
  paint();
})();

document.getElementById('compose').addEventListener('submit', function (e) {
  e.preventDefault();
  var form = this;
  form.classList.add('sent');
  setTimeout(function () {
    form.classList.remove('sent');
    location.href = 'mailto:hello@anydaysomething.com?subject=' +
      encodeURIComponent(document.getElementById('c-sub').value) +
      '&body=' + encodeURIComponent(document.getElementById('c-txt').value);
  }, 420);
});
