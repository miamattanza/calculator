// onboarding.js — вводный тур: статичная рамка вокруг элемента (без пульсации)
// + пунктирная «текучая» стрелка от подсказки к элементу. Форма рамки повторяет
// форму элемента. Подсказки сгруппированы по «зонам»: пока объясняются элементы
// одной зоны, окно неподвижно и не меняет размер — двигаются только рамка и конец
// стрелки; начало стрелки привязано к активной точке шкалы (вверху окна). Между
// зонами окно и экран плавно переезжают (единый tween: скролл + позиции + стрелка).
// Полностью офлайн, тексты — из i18n (все языки).

import * as store from './store.js';
import { t } from './i18n.js';
import { el, clear } from './dom.js';

// Шаги тура. target — CSS-селектор; shape — 'rect'|'circle'; zone — область
// (в пределах зоны окно фиксировано); tight — рамка по тексту (не по всему блоку);
// pad — отступ рамки {x,y} или число.
const STEPS = [
  { key: 'menu',     target: '#menu-btn',              shape: 'rect',   zone: 'top'  },
  { key: 'balance',  target: '#head-balance',          shape: 'rect',   zone: 'top'  },
  { key: 'budget',   target: '#budget-ring',           shape: 'circle', zone: 'top'  },
  { key: 'settings', target: '#settings-btn',          shape: 'rect',   zone: 'top'  },
  { key: 'amount',   target: '.entry-amount',          shape: 'rect',   zone: 'entry' },
  // Колёсико валюты: палец ведёт вверх — барабан реально прокручивается к
  // следующей валюте (и возвращается). Шаг — только если на колёсике ≥2 валют.
  { key: 'wheel',    target: '.cur-drum-box:not(.single)', shape: 'rect', zone: 'entry', swipeDemo: true, drumSwipe: true, vertical: true, demoDirs: [-1] },
  { key: 'plus',     target: '.entry-plus',            shape: 'rect', zone: 'entry' },
  { key: 'keypad',   target: '.entry-keypad',          shape: 'rect',   zone: 'keys' },
  { key: 'dot',      target: '.key-dot',               shape: 'rect',   zone: 'keys' },
  { key: 'cancel',   target: '.key-del',               shape: 'rect',   zone: 'keys' },
  // Свайп-демо: подсвечиваем область «шапка + табло + клавиши» (кроме меню
  // категорий) и показываем анимацию свайпа влево/вправо (Расходы⇄Доходы).
  { key: 'swipe',    region: 'topSwipe',               shape: 'rect',   zone: 'swipe', pad: 0, swipeDemo: true, moveSel: '.home-pager' },
  { key: 'cats',     target: '.cat-pager',             shape: 'rect',   zone: 'cats' },
  // Пустая ячейка «+» — как добавить категорию. Берём ту, что на видимой странице
  // (по умолчанию это slot 8, правая-нижняя на 1-й странице), а не за краем экрана.
  { key: 'addcat',   onScreenOf: '.cat-add',           shape: 'rect',   zone: 'cats' },
  // Долгое нажатие на плитку: «палец» зажимает её → «0» переворачивается в
  // корзину, «⌫» — в карандаш; плитка подносится к корзине, затем к карандашу.
  // Своя зона: окно — сразу под верхним рядом плиток, чтобы клавиатура (корзина,
  // карандаш, 1/2/3) оставалась открытой во время показа.
  { key: 'reorder',  onScreenOf: '.cat-page .cat-chip[data-cat-id]', shape: 'rect', zone: 'reorder', reorderDemo: true },
  // Свайп категорий: двигаем .cat-track — реально «выезжает» вторая страница.
  { key: 'swipecats', target: '.cat-pager',            shape: 'rect',   zone: 'cats', swipeDemo: true, moveSel: '.cat-track', demoDirs: [-1] },
  { key: 'history',  target: '.mini-hist .swipe-wrap', shape: 'rect',   zone: 'hist' },
  // И для строки истории — свайп влево (Удалить) и вправо (Комментарий).
  { key: 'swipehist', target: '.mini-hist .swipe-wrap', shape: 'rect',  zone: 'hist', swipeDemo: true, rowSwipe: true },
  // Двойной тап по строке — в избранное: «палец» дважды нажимает, у иконки
  // появляется звёздочка (и исчезает). Затем — звезда и «½» над историей:
  // нажатие показывает, как кнопка включается.
  { key: 'favtap',   target: '.mini-hist .swipe-wrap', shape: 'rect',  zone: 'hist', tapDemo: 'double' },
  { key: 'favsw',    target: '.mini-hist-head .hist-fav-switch:not(.hist-split-switch)', shape: 'circle', zone: 'hist', tapDemo: 'single' },
  { key: 'split',    target: '.mini-hist-head .hist-split-switch', shape: 'circle', zone: 'hist', tapDemo: 'single' },
  // «Вся история» остаётся в зоне hist: окно объяснения не переезжает вниз —
  // просто удлиняется стрелка к кнопке «Развернуть историю».
  { key: 'expand',   target: '.mini-more',             shape: 'rect',   zone: 'hist', tight: true, pad: { x: 16, y: 9 } },
];

// Сторона подсказки для каждой зоны: 'below' — окно под элементом (стрелка вверх,
// шкала-точки вверху окна); 'above' — окно над элементом (стрелка вниз, шкала
// внизу окна). Начало стрелки всегда у активной точки на грани, обращённой к цели.
const ZONE_SIDE = { top: 'below', entry: 'below', keys: 'below', swipe: 'below', cats: 'above', reorder: 'below', hist: 'above', expand: 'above' };

const NS = 'http://www.w3.org/2000/svg';
const GAP_R = 11, MIN_LEN = 66, EDGE = 6;
const REORDER_GAP = GAP_R + EDGE + 6;   // окно шага «reorder» — сразу под рядом плиток

let active = false;
export function isOnboardingActive() { return active; }

export function startOnboarding() {
  if (active) return;
  // На время тура — демо-данные (ваши не показываются и не меняются).
  store.enterDemo();
  document.dispatchEvent(new CustomEvent('go-section', { detail: 'home' }));
  setTimeout(runTour, 220);
}

export function maybeOnboard() {
  const s = store.getState().settings;
  if (!s.onboarded && s.langChosen) setTimeout(startOnboarding, 500);
}

// Прямоугольник цели (по тексту, если tight; объединение, если unionOf).
function targetRect(step) {
  // Свайп-область сверху: по ширине клавиатуры (цифры), сверху — до кнопок
  // «гамбургер»/«настройки», снизу — низ клавиатуры. Внутренний отступ ~5–6px
  // даёт бирюзовая обводка (box-shadow), поэтому берём точные границы.
  if (step.region === 'topSwipe') {
    const kp = document.querySelector('.entry-keypad');
    if (!kp) return null;
    const k = kp.getBoundingClientRect();
    if (k.width < 2) return null;
    const tops = ['#menu-btn', '#settings-btn'].map((s) => document.querySelector(s))
      .filter(Boolean).map((e) => e.getBoundingClientRect().top).filter((y) => y > -50);
    const top = tops.length ? Math.min(...tops) : k.top;
    return { left: k.left, top, right: k.right, bottom: k.bottom, width: k.right - k.left, height: k.bottom - top };
  }
  // Первый элемент из onScreenOf, реально находящийся в пределах экрана (не за
  // краем на соседней странице карусели).
  if (step.onScreenOf) {
    const vw = window.innerWidth;
    for (const n of document.querySelectorAll(step.onScreenOf)) {
      const r = n.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      if (r.width > 2 && r.height > 2 && cx > 4 && cx < vw - 4) {
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      }
    }
    return null;
  }
  if (step.unionOf) {
    let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity, any = false;
    for (const sel of step.unionOf) {
      const n = document.querySelector(sel); if (!n) continue;
      const r = n.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
      any = true; L = Math.min(L, r.left); T = Math.min(T, r.top); R = Math.max(R, r.right); B = Math.max(B, r.bottom);
    }
    return any ? { left: L, top: T, right: R, bottom: B, width: R - L, height: B - T } : null;
  }
  const node = document.querySelector(step.target);
  if (!node) return null;
  let r;
  if (step.tight) { const rg = document.createRange(); rg.selectNodeContents(node); r = rg.getBoundingClientRect(); }
  else r = node.getBoundingClientRect();
  if (!r || r.width < 2 || r.height < 2) return null;
  return r;
}
function visible(step) { return !!targetRect(step); }

function runTour() {
  active = true;
  let idx = 0;

  const overlay = el('.tour-overlay', { role: 'dialog', 'aria-modal': 'true' });
  const ring = el('.tour-ring');

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'tour-arrow');
  svg.innerHTML =
    '<defs><marker id="tour-ah" viewBox="0 0 10 10" refX="7.5" refY="5" ' +
    'markerWidth="6.5" markerHeight="6.5" orient="auto">' +
    '<path d="M0 0 L10 5 L0 10 Z"></path></marker></defs>' +
    '<path class="tour-arrow-line" fill="none" marker-end="url(#tour-ah)"></path>';
  const arrowLine = svg.querySelector('.tour-arrow-line');

  // Индикатор жеста «свайп»: широкая стрелка направления + «палец»-точка, которая
  // едет вдоль стрелки СИНХРОННО с реальным сдвигом элемента (окно/страница/строка).
  const swipeHint = el('.tour-swipe');
  const swipeArrow = document.createElementNS(NS, 'svg');
  swipeArrow.setAttribute('class', 'tour-swipe-arrow');
  swipeArrow.innerHTML =
    '<defs><marker id="tsw-head" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto">' +
    '<path d="M0 0 L10 5 L0 10 Z"></path></marker></defs>' +
    '<path class="tsw-line" fill="none" marker-end="url(#tsw-head)"></path>';
  const swipeArrowLine = swipeArrow.querySelector('.tsw-line');
  const swipeDot = el('.tour-swipe-dot');
  swipeHint.append(swipeArrow, swipeDot);

  const pop = el('.tour-pop');
  const dots = el('.tour-dots');                 // шкала-точки вверху окна
  const title = el('.tour-title');
  const desc = el('.tour-desc');
  const skip = el('button.tour-skip', { type: 'button', text: t('ob_skip') });
  const back = el('button.tour-back', { type: 'button', text: t('ob_back') });
  const next = el('button.tour-next', { type: 'button' });
  const nav = el('.tour-nav', {}, [back, next]);
  pop.append(dots, title, desc, el('.tour-actions', {}, [skip, nav]));
  overlay.append(svg, swipeHint, ring, pop);
  document.body.appendChild(overlay);
  document.body.classList.add('modal-open');

  const content = document.getElementById('content');
  const FIXED_W = Math.min(300, window.innerWidth - 24);
  pop.style.width = FIXED_W + 'px';

  // Текущее применённое состояние (для tween) и параметры зоны.
  let curStep = null, zonePop = null, zoneH = 0, activeDot = null;
  let ringApplied = null, popApplied = null;
  let animId = 0, tweening = false, firstShow = true;
  let demoRaf = 0, demoTimer = 0;
  // Текущий «живой» сдвиг демо-свайпа (для плавного завершения при нажатии «Далее»
  // в момент анимации): какой элемент/строку двигаем и на сколько пикселей сейчас.
  let swipeMoveEl = null, swipeRow = null, swipeOff = 0;

  // Синхронный жест: «палец»-точка едет вдоль стрелки, и ОДНОВРЕМЕННО реально
  // сдвигается сам элемент (окно/страница/строка) — на ту же величину. Кадр-рамка
  // стоит на месте. Для истории двигаем плашку через её __swipeDemo (Удалить/Коммент.).
  const resetMoved = () => {
    ['.home-pager', '.cat-track'].forEach((s) => { const n = document.querySelector(s); if (n && n.style.transform) { n.style.transition = ''; n.style.transform = ''; } });
    const row = document.querySelector('.mini-hist .swipe-wrap');
    if (row && row.__swipeDemo) row.__swipeDemo.reset();
    const drum = document.querySelector('.cur-drum-box');
    if (drum && drum.__swipeDemo) drum.__swipeDemo.reset();
    const vp = document.querySelector('.cat-viewport');
    if (vp && vp.__reorderDemo) vp.__reorderDemo.reset();
    pop.classList.remove('ghost'); svg.classList.remove('ghost');
    tapEffect(null, false);
  };
  // Эффект демо-нажатия: звёздочка у иконки строки / звезда «без избранного»
  // / «½» включены, пока идёт показ; затем всё возвращается как было.
  let tapOrig = null;
  const tapTarget = (key) => {
    if (key === 'favtap') { const w = document.querySelector('.mini-hist .swipe-wrap .trx-icon-wrap'); return w && { node: w, cls: 'is-fav' }; }
    if (key === 'favsw') { const b = document.querySelector('.mini-hist-head .hist-fav-switch:not(.hist-split-switch)'); return b && b.parentElement && { node: b.parentElement, cls: 'nofav' }; }
    if (key === 'split') { const b = document.querySelector('.mini-hist-head .hist-split-switch'); return b && { node: b, cls: 'on' }; }
    return null;
  };
  function tapEffect(key, on) {
    if (!on) { if (tapOrig) { tapOrig.node.classList.toggle(tapOrig.cls, tapOrig.was); tapOrig = null; } return; }
    const tgt = tapTarget(key);
    if (!tgt) return;
    if (!tapOrig) tapOrig = { ...tgt, was: tgt.node.classList.contains(tgt.cls) };
    tgt.node.classList.toggle(tgt.cls, !tapOrig.was);
  }
  // Показ нажатия: «палец» на элементе — одно или два быстрых нажатия, эффект
  // держится ~1.5 с, затем откат и повтор.
  const playTap = () => {
    if (!active || !curStep || !curStep.tapDemo || !ringApplied) return;
    const key = curStep.key, frac = curStep.tapDemo === 'double' ? 0.62 : 0.5, sel = curStep.target;
    // Позиция — по самому элементу в момент нажатия (рамка могла ещё ехать).
    const placeDot = () => {
      const n = document.querySelector(sel);
      const r = n ? n.getBoundingClientRect() : null;
      if (!r || !r.width) return;
      // Маленькую кнопку «палец» не закрывает: касается её нижнего правого края.
      const fy = curStep.tapDemo === 'double' ? 0.5 : 0.92;
      const fx = curStep.tapDemo === 'double' ? frac : 0.9;
      swipeDot.style.left = (r.left + r.width * fx) + 'px'; swipeDot.style.top = (r.top + r.height * fy) + 'px';
    };
    const w = (ms, fn) => { demoTimer = setTimeout(() => { if (active && curStep && curStep.key === key) fn(); }, ms); };
    swipeHint.style.display = ''; swipeArrowLine.style.display = 'none';
    swipeDot.classList.remove('fade', 'press');
    swipeDot.classList.add('fade');
    // Двойной тап: в кружке «пальца» на долю секунды — «1», затем «2».
    const press = (n, cb) => {
      if (n) { swipeDot.textContent = String(n); swipeDot.classList.add('num'); }
      swipeDot.classList.remove('press'); void swipeDot.offsetWidth; swipeDot.classList.add('press');
      w(n ? 182 : 170, () => { swipeDot.classList.remove('press'); w(n ? 112 : 120, cb); });
    };
    const clearNum = () => { swipeDot.textContent = ''; swipeDot.classList.remove('num'); };
    const cycle = () => {
      placeDot();
      clearNum();
      swipeDot.classList.remove('fade');
      const dbl = curStep.tapDemo === 'double';
      const after = () => { if (dbl) w(250, clearNum); tapEffect(key, true); w(1600, () => { tapEffect(null, false); swipeDot.classList.add('fade'); w(900, cycle); }); };
      press(dbl ? 1 : 0, () => (dbl ? press(2, after) : after()));
    };
    w(450, cycle);
  };
  const stopDemo = () => {
    cancelAnimationFrame(demoRaf); clearTimeout(demoTimer); demoRaf = 0; demoTimer = 0;
    swipeHint.style.display = 'none'; swipeDot.classList.remove('fade', 'press', 'num'); swipeDot.textContent = '';
    swipeArrowLine.style.display = '';
    swipeMoveEl = null; swipeRow = null; swipeOff = 0;
    resetMoved();
  };
  // Если «Далее»/«Назад» нажали, пока свайп «в разгаре» (элемент сдвинут) — сперва
  // быстро, но плавно возвращаем его на место и только затем переключаем шаг, иначе
  // следующий шаг измерялся бы по сдвинутой позиции и «доигрывал» бы чужое движение.
  const quickSettle = (done) => {
    if (Math.abs(swipeOff) < 2) { done(); return; }
    cancelAnimationFrame(demoRaf); clearTimeout(demoTimer); demoRaf = 0; demoTimer = 0;
    const mel = swipeMoveEl, row = swipeRow;
    swipeMoveEl = null; swipeRow = null; swipeOff = 0;
    let finished = false;
    const fin = () => {
      if (finished) return; finished = true;
      if (mel) { mel.style.transition = ''; mel.style.transform = ''; }
      if (row && row.__swipeDemo) row.__swipeDemo.reset();
      swipeDot.classList.remove('fade'); swipeHint.style.display = 'none';
      done();
    };
    swipeDot.classList.add('fade');
    if (mel) {
      mel.style.transition = 'transform .16s ease'; mel.style.transform = 'translateX(0)';
      mel.addEventListener('transitionend', fin, { once: true });
      setTimeout(fin, 210);
    } else if (row && row.__swipeDemo) {
      row.__swipeDemo.reset();
      setTimeout(fin, 200);
    } else { fin(); }
  };
  const easeIO = (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);

  const playSwipe = (dir, done) => {
    if (!active || !curStep || !curStep.swipeDemo || !ringApplied) { done && done(); return; }
    const rb = ringApplied, cy = rb.t + rb.h / 2;
    if (curStep.vertical) { playVertical(dir, done); return; }
    const row = curStep.rowSwipe ? document.querySelector(curStep.target) : null;
    const moveEl = !row ? document.querySelector(curStep.moveSel) : null;
    let dist;
    if (row && row.__swipeDemo) { row.__swipeDemo.measure(); const w = row.__swipeDemo.widths(); dist = dir < 0 ? w.del : Math.min(w.comment, rb.w * 0.7); }
    else dist = Math.min(rb.w * 0.5, 160);
    const margin = 26;
    const startX = dir < 0 ? rb.l + rb.w - margin : rb.l + margin;
    const endX = startX + dir * dist;
    swipeHint.style.display = ''; swipeDot.classList.remove('fade');
    swipeArrowLine.setAttribute('d', `M ${startX} ${cy} L ${endX} ${cy}`);
    const applyMove = (off) => {
      if (row && row.__swipeDemo) row.__swipeDemo.move(off);
      else if (moveEl) { moveEl.style.transition = 'none'; moveEl.style.transform = `translateX(${off}px)`; }
    };
    const setDot = (x) => { swipeDot.style.left = x + 'px'; swipeDot.style.top = cy + 'px'; };
    setDot(startX);
    const DUR = 720, HOLD = 500, t0 = performance.now();
    const frame = (now) => {
      if (!active) return;
      const p = Math.min(1, (now - t0) / DUR), e = easeIO(p);
      const x = startX + (endX - startX) * e;
      setDot(x); applyMove(x - startX);
      swipeMoveEl = moveEl; swipeRow = row; swipeOff = x - startX;
      if (p < 1) { demoRaf = requestAnimationFrame(frame); return; }
      demoTimer = setTimeout(() => {
        if (row && row.__swipeDemo) row.__swipeDemo.reset();
        else if (moveEl) { moveEl.style.transition = 'transform .32s ease'; moveEl.style.transform = 'translateX(0)'; }
        swipeMoveEl = null; swipeRow = null; swipeOff = 0;
        swipeDot.classList.add('fade');
        demoTimer = setTimeout(() => { swipeDot.classList.remove('fade'); done && done(); }, 380);
      }, HOLD);
    };
    demoRaf = requestAnimationFrame(frame);
  };

  // Вертикальный жест (колёсико валюты): «палец» у правого края рамки едет вверх,
  // барабан синхронно прокручивается на одну валюту, затем откатывается назад.
  const playVertical = (dir, done) => {
    const rb = ringApplied;
    const drum = document.querySelector(curStep.target);
    const api = drum && drum.__swipeDemo;
    const h = api ? api.height() : rb.h * 0.6;
    const x = rb.l + rb.w - 2;
    const startY = rb.t + rb.h - 6, endY = startY + dir * Math.max(34, rb.h - 12);
    swipeHint.style.display = ''; swipeDot.classList.remove('fade');
    swipeArrowLine.setAttribute('d', `M ${x} ${startY} L ${x} ${endY}`);
    const setDot = (y) => { swipeDot.style.left = x + 'px'; swipeDot.style.top = y + 'px'; };
    setDot(startY);
    const DUR = 720, HOLD = 600, t0 = performance.now();
    const frame = (now) => {
      if (!active) return;
      const p = Math.min(1, (now - t0) / DUR), e = easeIO(p);
      setDot(startY + (endY - startY) * e);
      const off = dir * h * e;
      if (api) api.move(off);
      swipeMoveEl = null; swipeRow = drum; swipeOff = off;
      if (p < 1) { demoRaf = requestAnimationFrame(frame); return; }
      demoTimer = setTimeout(() => {
        if (api) api.reset();
        swipeRow = null; swipeOff = 0;
        swipeDot.classList.add('fade');
        demoTimer = setTimeout(() => { swipeDot.classList.remove('fade'); done && done(); }, 380);
      }, HOLD);
    };
    demoRaf = requestAnimationFrame(frame);
  };

  // Долгое нажатие: «палец» зажимает плитку (расходящийся круг), включается режим
  // перемещения — клавиши «0» и «⌫» переворачиваются в корзину и карандаш; затем
  // плитка подносится к корзине (краснеет), к карандашу (синеет, наклоняется),
  // возвращается на место, и клавиши разворачиваются обратно. По кругу.
  const playReorder = () => {
    const chipR = targetRect(curStep);
    const vp = document.querySelector('.cat-viewport');
    const api = vp && vp.__reorderDemo;
    const chip = chipR && [...document.querySelectorAll(curStep.onScreenOf)].find((n) => {
      const r = n.getBoundingClientRect(); return Math.abs(r.left - chipR.left) < 1 && Math.abs(r.top - chipR.top) < 1;
    });
    if (!active || !api || !chip) return;
    const cx = chipR.left + chipR.width / 2, cy = chipR.top + chipR.height / 2;
    // Точка «под клавишей»: плитка (увеличенная в 1.12) заходит на клавишу лишь
    // краем (~10px), сама корзина/карандаш остаются видны.
    const centerOf = (sel) => {
      const n = document.querySelector(sel); if (!n) return null;
      const r = n.getBoundingClientRect();
      return { x: r.left + r.width / 2 - cx, y: r.bottom + chipR.height * 0.56 - 10 - cy };
    };
    const trash = centerOf('.key-zero'), pen = centerOf('.key-del');
    if (!trash || !pen) return;
    // Клавиши 1/2/3 (повтор): плитка касается их снизу.
    const rec = ['day', 'week', 'month'].map((p) => {
      const c = centerOf(`.entry-keypad .key-rec[data-rec="${p}"]`);
      return c && { x: c.x, y: c.y - 24 };              // заходим на клавишу заметнее
    });
    swipeArrowLine.style.display = 'none';
    swipeHint.style.display = ''; swipeDot.classList.remove('fade', 'press');
    let pos = { x: 0, y: 0 };
    const put = (p) => { pos = p; swipeDot.style.left = (cx + p.x) + 'px'; swipeDot.style.top = (cy + p.y) + 'px'; };
    put(pos);
    const glide = (to, dur, done) => {
      const from = pos, t0 = performance.now();
      const frame = (now) => {
        if (!active) return;
        const k = Math.min(1, (now - t0) / dur), e = easeIO(k);
        const p = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
        put(p); api.move(p.x, p.y);
        if (k < 1) demoRaf = requestAnimationFrame(frame); else done();
      };
      demoRaf = requestAnimationFrame(frame);
    };
    const wait = (ms, fn) => { demoTimer = setTimeout(fn, ms); };
    // Сценарий: нажатие → режим → к корзине → к карандашу → к 1, 2, 3
    // (регулярный платёж) → обратно → выход.
    // Клавиши 1/2/3 прячутся под окном подсказки — на это время окно и стрелка
    // становятся почти прозрачными, затем возвращаются.
    // (Только если окно их действительно закрывает — на маленьких экранах.)
    const covers = () => {
      const pr = pop.getBoundingClientRect();
      return [...document.querySelectorAll('.entry-keypad .key-rec')].some((k) => {
        const r = k.getBoundingClientRect();
        return r.bottom > pr.top && r.top < pr.bottom && r.right > pr.left && r.left < pr.right;
      });
    };
    const ghost = (on) => { if (on && !covers()) return; pop.classList.toggle('ghost', on); svg.classList.toggle('ghost', on); };
    const home = () => { ghost(false); glide({ x: 0, y: 0 }, 520, () => {
      api.reset();
      swipeDot.classList.remove('press'); swipeDot.classList.add('fade');
      wait(1100, () => { if (active && curStep && curStep.reorderDemo) playReorder(); });
    }); };
    const toRec = (i) => {
      if (i >= rec.length || !rec[i]) { wait(300, home); return; }
      if (!i) ghost(true);
      glide(rec[i], i ? 420 : 700, () => wait(i === rec.length - 1 ? 900 : 650, () => toRec(i + 1)));
    };
    requestAnimationFrame(() => swipeDot.classList.add('press'));
    wait(650, () => {
      api.enter(chip);
      wait(1100, () => glide(trash, 800, () => wait(900, () => glide(pen, 650, () => wait(1000, () => toRec(0))))));
    });
  };

  const startDemo = () => {
    stopDemo();
    if (curStep && curStep.reorderDemo) { demoTimer = setTimeout(playReorder, 500); return; }
    if (curStep && curStep.tapDemo) { playTap(); return; }
    if (!curStep || !curStep.swipeDemo) return;
    const dirs = curStep.demoDirs || [-1, 1];   // влево, затем вправо
    let i = 0;
    const loop = () => { if (!active || !curStep.swipeDemo) return; playSwipe(dirs[i++ % dirs.length], () => { demoTimer = setTimeout(loop, 480); }); };
    demoTimer = setTimeout(loop, 500);
  };

  const finish = async () => {
    active = false;
    stopDemo();
    cancelAnimationFrame(animId);
    overlay.remove();
    document.body.classList.remove('modal-open');
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onScroll, true);
    store.exitDemo();   // вернуть ваши данные (и запись в базу) до сохранения флага
    if (!store.getState().settings.onboarded) await store.setSetting('onboarded', true);
  };
  skip.addEventListener('click', finish);
  next.addEventListener('click', () => quickSettle(() => step(1)));
  back.addEventListener('click', () => quickSettle(() => step(-1)));

  // ── Геометрия ──────────────────────────────────────────────────────────────
  const ringBoxFrom = (rect, shape, pad) => {
    const px = pad && pad.x != null ? pad.x : (typeof pad === 'number' ? pad : 7);
    const py = pad && pad.y != null ? pad.y : (typeof pad === 'number' ? pad : 7);
    let w = rect.width + px * 2, h = rect.height + py * 2, l = rect.left - px, t2 = rect.top - py;
    if (shape === 'circle') { const d = Math.max(w, h); l -= (d - w) / 2; t2 -= (d - h) / 2; w = h = d; }
    // Радиус скругления в px (а не 50%): интерполируется в tween, поэтому переход
    // прямоугольник↔круг идёт гармонично — оба контура (белый и бирюзовый) скругляются
    // одинаково, без «виньетки».
    const r = shape === 'circle' ? Math.min(w, h) / 2 : Math.min(13, Math.min(w, h) / 2);
    return { l, t: t2, w, h, r };
  };

  const zoneRect = (zone) => {
    let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity, any = false;
    for (const s of STEPS) {
      if (s.zone !== zone) continue;
      const r = targetRect(s);
      if (!r) continue;
      any = true;
      L = Math.min(L, r.left); T = Math.min(T, r.top); R = Math.max(R, r.right); B = Math.max(B, r.bottom);
    }
    return any ? { left: L, top: T, right: R, bottom: B } : null;
  };

  // Высота окна для зоны = максимум по её шагам (в пределах зоны не меняется).
  const measureZoneHeight = (zone) => {
    const st = title.textContent, sd = desc.textContent, sh = pop.style.height;
    pop.style.height = 'auto';
    let maxH = 0;
    for (const s of STEPS) {
      if (s.zone !== zone) continue;
      title.textContent = t('ob_' + s.key + '_t');
      desc.textContent = t('ob_' + s.key + '_d');
      maxH = Math.max(maxH, pop.offsetHeight);
    }
    title.textContent = st; desc.textContent = sd; pop.style.height = sh;
    return maxH;
  };

  // Фиксированное положение окна для зоны (delta — предсказанный сдвиг из-за скролла).
  const computeZonePop = (zone, delta) => {
    delta = delta || 0;
    let zr = zoneRect(zone);
    if (!zr) { const r = targetRect(curStep) || { left: 0, top: 0, right: 0, bottom: 0 }; zr = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; }
    zr = { left: zr.left, right: zr.right, top: zr.top - delta, bottom: zr.bottom - delta };
    const vw = window.innerWidth, vh = window.innerHeight, m = 12;
    const pw = FIXED_W, ph = zoneH || pop.offsetHeight;
    let left = Math.round((zr.left + zr.right) / 2 - pw / 2);
    left = Math.max(m, Math.min(left, vw - pw - m));
    const need = ph + GAP_R + EDGE + MIN_LEN + m;
    const roomAbove = zr.top, roomBelow = vh - zr.bottom;
    let side = ZONE_SIDE[zone] || (roomBelow >= roomAbove ? 'below' : 'above');
    if (side === 'below' && roomBelow < need && roomAbove >= need) side = 'above';
    if (side === 'above' && roomAbove < need && roomBelow >= need) side = 'below';
    let top = side === 'below' ? zr.bottom + GAP_R + EDGE + MIN_LEN : zr.top - GAP_R - EDGE - MIN_LEN - ph;
    // «reorder»: окно прижато прямо под ряд плиток (короткая стрелка).
    // Не помещается (маленький экран) — окно сверху, как у остальных плиток;
    // тогда на время показа 1/2/3 оно прячется (см. playReorder).
    if (zone === 'reorder') {
      top = zr.bottom + REORDER_GAP;
      if (top + ph > vh - m) { pop.classList.add('dots-bottom'); top = m; }
      else pop.classList.remove('dots-bottom');
    }
    top = Math.max(m, Math.min(top, vh - ph - m));
    return { left, top, width: pw, height: ph };
  };

  const applyRing = (b) => { ring.style.display = ''; ring.style.left = b.l + 'px'; ring.style.top = b.t + 'px'; ring.style.width = b.w + 'px'; ring.style.height = b.h + 'px'; if (b.r != null) ring.style.borderRadius = b.r + 'px'; };
  const applyPop = (b) => { pop.style.left = b.l + 'px'; pop.style.top = b.t + 'px'; pop.style.height = b.h + 'px'; };
  const setCircle = (on) => ring.classList.toggle('circle', on);

  // Стрелка: касательная в конце — по нормали к цели (вход под 90°); начало —
  // от активной точки шкалы (её x), с выходом из грани окна, обращённой к цели.
  const drawArrow = () => {
    if (!ringApplied || !popApplied) return;
    // На шагах-демо свайпа стрелку-указатель ТОЖЕ рисуем (короткий заход к центру
    // грани окна показа) — вместе с анимацией жеста; поэтому swipeHint не трогаем.
    if (!(curStep && (curStep.swipeDemo || curStep.reorderDemo || curStep.tapDemo))) swipeHint.style.display = 'none';
    const rr = ringApplied, pr = popApplied;
    const rcx = rr.l + rr.w / 2, rcy = rr.t + rr.h / 2;
    const pcy = pr.t + pr.h / 2;
    let sx = pr.l + pr.w / 2;
    if (activeDot) { const d = activeDot.getBoundingClientRect(); if (d.width) sx = d.left + d.width / 2; }
    const below = pcy > rcy;                        // окно ниже цели → стрелка вверх
    // Остриё заходит ВНУТРЬ элемента (~70% пути от грани к центру, но не глубже 22px).
    const depth = Math.min(0.7 * (rr.h / 2), 22);
    let start, end, sN, tN;
    if (below) { end = { x: rcx, y: rr.t + rr.h - depth }; tN = { x: 0, y: 1 }; start = { x: sx, y: pr.t - EDGE }; sN = { x: 0, y: -1 }; }
    else { end = { x: rcx, y: rr.t + depth }; tN = { x: 0, y: -1 }; start = { x: sx, y: pr.t + pr.h + EDGE }; sN = { x: 0, y: 1 }; }
    const dist = Math.hypot(end.x - start.x, end.y - start.y) || 1;
    const k = Math.max(26, Math.min(78, dist * 0.42));
    const c1 = { x: start.x + sN.x * k, y: start.y + sN.y * k };
    const c2 = { x: end.x + tN.x * k, y: end.y + tN.y * k };
    arrowLine.setAttribute('d', `M ${start.x} ${start.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end.x} ${end.y}`);
    svg.style.display = '';
  };

  // ── Скролл (плавный, предсказуемый) ─────────────────────────────────────────
  const canScroll = () => content && content.scrollHeight > content.clientHeight + 2 &&
    getComputedStyle(content).overflowY !== 'hidden';
  // Желаемый scrollTop: разместить зону так, чтобы с нужной стороны осталось место
  // под окно + зазор для стрелки (для 'above' — двигаем зону ниже, для 'below' —
  // выше). Только для целей внутри прокручиваемого #content.
  const scrollForZone = (zone, side) => {
    // «reorder»: ряд 1/2/3 целиком виден сразу под шапкой — плитка доезжает до него.
    if (zone === 'reorder') {
      if (!canScroll()) return null;
      const k = document.querySelector('.entry-keypad .key-rec');
      if (!k || !content.contains(k)) return null;
      let ts = content.scrollTop + (k.getBoundingClientRect().top - content.getBoundingClientRect().top - 8);
      ts = Math.max(0, Math.min(ts, content.scrollHeight - content.clientHeight));
      // Окно под рядом плиток не влезет (маленький экран) — листаем в самый верх:
      // плитки опускаются, и окно встаёт над ними (см. computeZonePop).
      const zr = zoneRect('reorder');
      const ph = zoneH || pop.offsetHeight;
      if (zr && zr.bottom - (ts - content.scrollTop) + REORDER_GAP + ph > window.innerHeight - 12) ts = 0;
      return ts;
    }
    if (!canScroll() || !curStep.target) return null;    // unionOf/шапка — не скроллим
    const node = document.querySelector(curStep.target);
    if (!node || !content.contains(node)) return null;   // напр., шапка — не скроллим
    const zr = zoneRect(zone); if (!zr) return null;
    const vh = window.innerHeight;
    const need = (zoneH || pop.offsetHeight) + GAP_R + EDGE + MIN_LEN + 16;
    const zh = zr.bottom - zr.top;
    const desiredTop = side === 'above' ? need + 12 : Math.max(12, vh - need - 12 - zh);
    let ts = content.scrollTop + (zr.top - desiredTop);
    return Math.max(0, Math.min(ts, content.scrollHeight - content.clientHeight));
  };

  const lerp = (a, b, e) => a + (b - a) * e;
  const lerpBox = (a, b, e) => ({ l: lerp(a.l, b.l, e), t: lerp(a.t, b.t, e), w: lerp(a.w, b.w, e), h: lerp(a.h, b.h, e), r: lerp(a.r != null ? a.r : 13, b.r != null ? b.r : 13, e) });
  const easeOut = (x) => 1 - Math.pow(1 - x, 3);

  // Единый tween: скролл + рамка + окно + стрелка синхронно.
  const tween = (o) => {
    cancelAnimationFrame(animId);
    tweening = true;
    const t0 = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / o.dur), e = easeOut(p);
      if (o.scroll) content.scrollTop = lerp(o.fromScroll, o.toScroll, e);
      ringApplied = lerpBox(o.fromRing, o.toRing, e);
      popApplied = lerpBox(o.fromPop, o.toPop, e);
      applyRing(ringApplied); applyPop(popApplied); drawArrow();
      if (p < 1) animId = requestAnimationFrame(tick);
      else { tweening = false; settleNow(); }
    };
    animId = requestAnimationFrame(tick);
  };

  // Точная посадка по живым прямоугольникам (после скролла/резайза).
  const settleNow = () => {
    const r = targetRect(curStep); if (!r) return;
    ringApplied = ringBoxFrom(r, curStep.shape, curStep.pad);
    const fp = computeZonePop(curStep.zone, 0); zonePop = fp;
    popApplied = { l: fp.left, t: fp.top, w: fp.width, h: fp.height };
    applyRing(ringApplied); applyPop(popApplied); drawArrow();
  };

  const onScroll = () => { if (tweening) return; const r = targetRect(curStep); if (!r) return; ringApplied = ringBoxFrom(r, curStep.shape, curStep.pad); applyRing(ringApplied); drawArrow(); };
  const onResize = () => { if (!curStep) return; zoneH = measureZoneHeight(curStep.zone); settleNow(); };
  window.addEventListener('resize', onResize);
  window.addEventListener('scroll', onScroll, true);

  // ── Навигация ───────────────────────────────────────────────────────────────
  const step = (dir) => {
    let i = idx + dir;
    while (i >= 0 && i < STEPS.length && !visible(STEPS[i])) i += dir;
    if (i < 0 || i >= STEPS.length) { finish(); return; }
    show(i);
  };

  const show = (i) => {
    const prev = curStep;
    idx = i; curStep = STEPS[i];
    const zoneChanged = !prev || prev.zone !== curStep.zone;
    // Гарантируем измерение цели из «покоя»: сбрасываем возможный остаточный сдвиг
    // (в т.ч. на предке цели), иначе рамка/окно встанут по сдвинутой позиции.
    resetMoved();

    title.textContent = t('ob_' + curStep.key + '_t');
    desc.textContent = t('ob_' + curStep.key + '_d');
    let hasNext = false;
    for (let k = i + 1; k < STEPS.length; k++) if (visible(STEPS[k])) { hasNext = true; break; }
    next.textContent = hasNext ? t('ob_next') : t('ob_done_btn');
    let hasPrev = false;
    for (let k = i - 1; k >= 0; k--) if (visible(STEPS[k])) { hasPrev = true; break; }
    back.style.display = hasPrev ? '' : 'none';
    clear(dots);
    const dotEls = [];
    for (let k = 0; k < STEPS.length; k++) { const d = el('.tour-dot', { class: k === i ? 'active' : '' }); dots.appendChild(d); dotEls.push(d); }
    activeDot = dotEls[i];
    // Форма рамки задаётся радиусом в px (см. ringBoxFrom) и интерполируется.

    // Сторона окна и грань со шкалой (сверху/снизу — к цели).
    const side = ZONE_SIDE[curStep.zone] || 'below';
    pop.classList.toggle('dots-bottom', side === 'above');
    if (zoneChanged) zoneH = measureZoneHeight(curStep.zone);

    const rect = targetRect(curStep);
    if (!rect) return;

    // Предсказание скролла (для синхронного tween): двигаем зону так, чтобы с нужной
    // стороны хватило места под окно и зазор для стрелки.
    let doScroll = false, fromScroll = content ? content.scrollTop : 0, toScroll = fromScroll, delta = 0;
    const ts = scrollForZone(curStep.zone, side);
    if (ts != null && Math.abs(ts - fromScroll) > 2) { toScroll = ts; delta = ts - fromScroll; doScroll = true; }

    const shift = (r) => ({ left: r.left, top: r.top - delta, right: r.right, bottom: r.bottom - delta, width: r.width, height: r.height });
    const finalRing = ringBoxFrom(shift(rect), curStep.shape, curStep.pad);
    const fp = zoneChanged ? computeZonePop(curStep.zone, delta) : zonePop;
    zonePop = fp;
    const finalPop = { l: fp.left, t: fp.top, w: fp.width, h: fp.height };

    if (firstShow) {
      firstShow = false;
      if (doScroll) content.scrollTop = toScroll;
      settleNow();
      startDemo();
      return;
    }
    tween({
      scroll: doScroll, fromScroll, toScroll,
      fromRing: ringApplied || finalRing, toRing: finalRing,
      fromPop: popApplied || finalPop, toPop: finalPop,
      dur: doScroll ? 540 : (zoneChanged ? 420 : 340),
    });
    startDemo();
  };

  const first = STEPS.findIndex((s) => visible(s));
  if (first < 0) { finish(); return; }
  show(first);
}
