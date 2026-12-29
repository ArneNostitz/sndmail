/* The inbox tour. scrollcraft pins the stage; everything inside it is a
   function of how far that stage has been scrolled, in screen heights. */
(function () {
  'use strict';
  var root = document.documentElement;
  var act = document.getElementById('inbox');
  var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Screens of scroll each email holds, then the empty inbox.
  var HOLD = [0.6, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8];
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
  var toast = document.getElementById('toast');
  var starts = [], total = 0;
  HOLD.forEach(function (h) { starts.push(total); total += h; });

  var clamp = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; };
  var ease = function (x) { x = clamp(x); return x * x * (3 - 2 * x); };

  /* A film plays one feature: a pointer moves to the real button and clicks it.
     data-play lists the steps; x and y are places in the picture. A step brings
     its own caption, and all but "point" and "pop" bring the next picture. */
  function Film(box) {
    var fig = box.parentNode;
    var pics = [].slice.call(box.querySelectorAll('img'));
    var caps = [].slice.call(fig.querySelectorAll('figcaption span'));
    var pops = [].slice.call(fig.querySelectorAll('[data-pop]'));
    var steps = fig.dataset.play.split(';').map(function (s) { return s.trim().split(' '); });
    var mouse = document.createElement('span');
    mouse.className = 'mouse';
    mouse.setAttribute('aria-hidden', 'true');
    mouse.innerHTML = '<svg viewBox="0 0 24 30"><path d="M2 2v21.5l5.2-4.9 3.6 8.4 4-1.7-3.6-8.2h7.3z"/></svg>';
    var cap = document.createElement('kbd');
    cap.className = 'tap';
    cap.setAttribute('aria-hidden', 'true');
    var again = document.createElement('button');
    again.type = 'button';
    again.className = 'again';
    box.appendChild(mouse);
    box.appendChild(cap);
    fig.querySelector('figcaption').appendChild(again);
    var timer, spot = null, pic = 0, pop = 0, self = { playing: false };

    function place() {
      var W = box.clientWidth, H = box.clientHeight, x = W * 0.72, y = H * 0.8;
      if (spot) {
        var im = pics[spot[2]], w = im.getAttribute('width') / 2, h = im.getAttribute('height') / 2;
        var s = Math.max(W / w, H / h);
        var pos = getComputedStyle(im).objectPosition.split(' ').map(parseFloat);
        x = Math.min((W - w * s) * pos[0] / 100 + spot[0] * s, W - 8);
        y = Math.min(Math.max((H - h * s) * pos[1] / 100 + spot[1] * s, 0), H - 12);
      }
      mouse.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    }
    function show(list, n, only) {
      list.forEach(function (el, i) { el.classList.toggle('on', only ? i === n : i <= n); });
    }
    function flash(el) { el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit'); }
    function label(on) {
      self.playing = on;
      again.textContent = on ? 'Stop' : calm && !pic && !pop ? 'Play' : 'Play again';
    }
    function run(i) {
      if (i === steps.length) { label(false); rest(); return; }
      var s = steps[i], verb = s[0], wait = 250;
      show(caps, i + 1, true);
      if (s.length > 2) {
        spot = [+s[s.length - 2], +s[s.length - 1], pic];
        place();
        wait = calm ? 500 : 900;
      }
      if (verb === 'key') {
        cap.textContent = s[1];
        flash(cap);
        wait = 550;
      }
      timer = setTimeout(function () {
        if (verb === 'click') flash(mouse);
        timer = setTimeout(function () {
          if (verb === 'pop') show(pops, pop++);
          else if (verb !== 'point') show(pics, ++pic);
          timer = setTimeout(function () { run(i + 1); }, 1350);
        }, verb === 'click' ? 170 : 0);
      }, wait);
    }
    self.reset = function () {
      clearTimeout(timer);
      spot = null; pic = pop = 0;
      show(pics, 0); show(pops, -1); show(caps, 0, true);
      cap.classList.remove('hit'); mouse.classList.remove('hit');
      place();
      label(false);
    };
    self.play = function () {
      self.reset();
      label(true);
      timer = setTimeout(function () { run(0); }, 1100);
    };
    again.onclick = function () {
      if (self.playing) { clearTimeout(timer); label(false); rest(); } else self.play();
    };
    self.place = place;
    self.reset();
    return self;
  }
  var films = mails.map(function (m) {
    var box = m.querySelector('.film__box');
    return box && Film(box);
  });

  // Nothing happening for a while: say that the page scrolls.
  var nudge = document.getElementById('nudge'), idle;
  function rest() {
    clearTimeout(idle);
    nudge.classList.remove('on');
    idle = setTimeout(function () {
      if (films[open] && films[open].playing || cur > total + ZERO * 0.95) return;
      nudge.classList.add('on');
    }, 2600);
  }
  nudge.addEventListener('click', function () {
    if (open < mails.length) go(open + 1);
    else document.getElementById('features').scrollIntoView({ behavior: calm ? 'auto' : 'smooth' });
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
      var out = ease((cur - starts[i] - len) / SWAP);
      var before = i ? ease((cur - starts[i] + SWAP) / SWAP) : 1;
      var on = before > 0 && out < 1;
      m.style.visibility = on ? 'visible' : 'hidden';
      m.inert = !(before > 0.5 && out <= 0.5);
      if (on) {
        m.style.opacity = clamp(before * 2 - 1) * clamp(1 - out * 2);
        m.style.setProperty('--shift', calm ? '0px' : ((1 - before) * 40 - out * 40) + 'px');
      }
      var li = rows[i];
      li.style.opacity = 1 - out;
      li.style.setProperty('--x', calm ? 0 : out);
      li.style.setProperty('--up', gone);
      li.firstElementChild.disabled = out > 0.5;
      gone += out;
      if (out <= 0.5) left++; else now = i + 1;
    });
    rows.forEach(function (li, i) { li.classList.toggle('is-open', i === now); });
    if (now !== open) {
      if (now > open) say(now - 1);
      else toast.classList.remove('on');
      if (films[open]) films[open].reset();
      if (films[now] && !calm) films[now].play();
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
    var at = i >= mails.length ? total + ZERO * 0.8 : starts[i] + (i ? (HOLD[i] - SWAP) * 0.5 : 0);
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
    go(key === 'arrowup' || key === 'k' ? Math.max(open - 1, 0) : open + 1);
  }
  act.querySelectorAll('[data-key]').forEach(function (b) {
    b.addEventListener('click', function () { press(b.dataset.key); });
  });
  addEventListener('keydown', function (e) {
    var k = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !/^(arrowdown|arrowup|[jke])$/.test(k)) return;
    if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (scrollY > top + travel + innerHeight * 0.5) return;
    // Past the last email, and before the first, the arrows scroll as usual.
    if (k === 'arrowdown' && open >= mails.length || k === 'arrowup' && open === 0) return;
    e.preventDefault();
    press(k);
  });

  addEventListener('scroll', function () { wake(); rest(); }, { passive: true });
  addEventListener('resize', function () {
    measure();
    films.forEach(function (f) { if (f) f.place(); });
    wake();
  });
  addEventListener('load', function () { measure(); wake(); });
  measure();
  cur = target();
  paint();
  rest();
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
