// dom.js — небольшие помощники для создания DOM и UI-компонентов
// (модальные листы в стиле iOS, тосты, диалог подтверждения).

import { t } from './i18n.js';
import { isBuiltinIcon, iconByKey } from './icons.js';

// iOS/Android после касания присылают ещё и «эмулированные» события мыши
// (mousedown/mouseup). Элементы, которые слушают и касания, и мышь, иначе
// срабатывали дважды (один тап = двойной тап, «⌫» стирала два символа).
// fromTouch() — true, если мышиное событие пришло сразу после касания.
let lastTouchAt = 0;
if (typeof document !== 'undefined') {
  ['touchstart', 'touchend'].forEach((ev) =>
    document.addEventListener(ev, () => { lastTouchAt = Date.now(); }, { capture: true, passive: true }));
}
export function fromTouch() { return Date.now() - lastTouchAt < 900; }

// Фоновая перерисовка (курсы, общая цель, проверка раз в минуту) ждёт, пока на
// экране палец: иначе кнопка под ним заменяется новой, и удержание, перетаскивание
// или свайп обрываются. afterTouch(fn) → true: отложено, fn вызовется потом;
// dropAfterTouch(fn) — уже не нужно; holdScreen(ms) — подождать и конец анимации.
let pressed = false, pressTimer = null;
const waiting = new Set();
const release = () => {
  pressed = false;
  clearTimeout(pressTimer);
  // Небольшая пауза: на iPhone «клик» приходит уже после касания. Новое касание
  // её продлит.
  if (waiting.size) pressTimer = setTimeout(() => { const list = [...waiting]; waiting.clear(); list.forEach((fn) => fn()); }, 320);
};
export function holdScreen(ms) {
  pressed = true;
  clearTimeout(pressTimer);
  pressTimer = setTimeout(release, ms);
}
export function afterTouch(fn) {
  if (pressed) waiting.add(fn); else waiting.delete(fn);
  return pressed;
}
export function dropAfterTouch(fn) { waiting.delete(fn); }
const press = () => holdScreen(10000);   // 10 с — если конец касания потерялся
if (typeof document !== 'undefined') {
  // Конец касания слушаем на самом элементе под пальцем: если его уберут с экрана,
  // до document событие уже не дойдёт.
  document.addEventListener('touchstart', (e) => {
    press();
    const node = e.target;
    const up = (ev) => {
      if (ev.touches && ev.touches.length) return;   // на экране ещё один палец
      node.removeEventListener('touchend', up); node.removeEventListener('touchcancel', up);
      release();
    };
    node.addEventListener('touchend', up, { passive: true }); node.addEventListener('touchcancel', up, { passive: true });
  }, { capture: true, passive: true });
  document.addEventListener('mousedown', (e) => { if (e.button === 0 && !fromTouch()) press(); }, true);
  window.addEventListener('mouseup', () => { if (pressed && !fromTouch()) release(); }, true);
}

// el('div.class#id', {attrs}, [children | 'text'])
export function el(tag, attrs = {}, children = []) {
  let tagName = 'div', id = null;
  const classes = [];
  tag.replace(/([.#]?[\w-]+)/g, (m) => {
    if (m[0] === '.') classes.push(m.slice(1));
    else if (m[0] === '#') id = m.slice(1);
    else tagName = m;
    return m;
  });
  const node = document.createElement(tagName);
  if (id) node.id = id;
  if (classes.length) node.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className += ' ' + v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style' && typeof v === 'object') {
      // CSS-переменные (--chip и т.п.) задаются только через setProperty:
      // Object.assign их молча игнорировал (цвета категорий не применялись).
      for (const [sk, sv] of Object.entries(v)) {
        if (sv == null) continue;
        if (sk.startsWith('--')) node.style.setProperty(sk, String(sv)); else node.style[sk] = sv;
      }
    }
    else node.setAttribute(k, v === true ? '' : v);
  }
  const kids = Array.isArray(children) ? children : [children];
  for (const c of kids) {
    if (c == null || c === false) continue;
    node.appendChild(typeof c === 'string' || typeof c === 'number'
      ? document.createTextNode(String(c)) : c);
  }
  return node;
}

export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

// Иконка категории: загруженное изображение (если есть) либо эмодзи.
export function catIcon(cat, cls) {
  const box = el('.' + (cls || 'cat-emoji'), { style: { '--chip': cat ? cat.color : '#818995' } });
  const tile = cat && cat.iconKey ? iconByKey(cat.iconKey) : null;
  if (tile) {
    // Плитка: цветной квадрат + иконка (с запечённой тенью) из спрайта.
    // Настройки категории: цвет кнопки (--tile-color), цвет иконки (--ti),
    // «без фона» (noBg) — прозрачная плитка без тени, видна только иконка.
    box.classList.add('cat-tile');
    // Цвет категории — для режима «значки без фона» (рисунок этим цветом).
    box.style.setProperty('--cat-c', cat.color || tile.color);
    const noBg = !!cat.noBg;
    box.style.setProperty('--tile-color', noBg ? 'transparent' : (cat.color || tile.color));
    if (noBg) { box.style.setProperty('--shadow-long', '0'); box.classList.add('cat-tile-nobg'); }
    // Цвет иконки: явный iconColor, иначе для «без фона» — цвет категории (чтобы
    // была видна на фоне приложения), иначе белый (по умолчанию из спрайта).
    if (cat.iconColor) box.style.setProperty('--ti', cat.iconColor);
    else if (noBg) box.style.setProperty('--ti', cat.color || tile.color);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'cat-tile-art');
    const use = document.createElementNS(NS, 'use');
    use.setAttribute('href', '#' + tile.symbol);
    svg.appendChild(use);
    box.appendChild(svg);
  } else if (cat && cat.image) {
    if (isBuiltinIcon(cat.image)) box.classList.add('builtin-icon');
    box.appendChild(el('img.cat-img', { src: cat.image, alt: '' }));
  } else {
    box.classList.add('cat-emoji-ico');
    box.textContent = cat ? cat.icon : '🔖';
  }
  return box;
}

// Нижний модальный лист (iOS sheet). content — DOM-узел.
export function sheet(title, content, { onClose, full } = {}) {
  const backdrop = el('.sheet-backdrop', { role: 'dialog', 'aria-modal': 'true' });
  const panel = el('.sheet' + (full ? '.sheet-full' : ''), {}, [
    el('.sheet-grabber'),
    el('.sheet-header', {}, [
      el('button.sheet-cancel', { type: 'button', text: t('cancel'), onClick: close }),
      el('.sheet-title', { text: title }),
      el('.sheet-spacer'),
    ]),
    el('.sheet-body', {}, [content]),
  ]);
  backdrop.appendChild(panel);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.body.appendChild(backdrop);
  document.body.classList.add('modal-open');
  // Сначала браузер должен «увидеть» лист за нижним краем, и только потом —
  // команду выехать; иначе при тяжёлом содержимом анимация пропадает и лист
  // появляется рывком. Принудительный расчёт + два кадра.
  void panel.offsetHeight;
  requestAnimationFrame(() => requestAnimationFrame(() => backdrop.classList.add('open')));

  function close() {
    // Лист уезжает вниз из того места, где его отпустили (после свайпа), — фон
    // светлеет. Сам лист не прозрачнеет, поэтому его нужно довести до низа.
    panel.style.transition = ''; panel.style.transform = '';
    backdrop.classList.remove('open');
    document.body.classList.remove('modal-open');
    setTimeout(() => { backdrop.remove(); if (onClose) onClose(); }, 300);
  }

  // Свайп вниз за «грабер»/шапку — закрыть лист (как в нативных iOS-листах).
  let sy = 0, dragging = false;
  const onStart = (y) => { sy = y; dragging = true; panel.style.transition = 'none'; };
  const onMove = (y) => { if (!dragging) return; const dy = Math.max(0, y - sy); panel.style.transform = `translateY(${dy}px)`; };
  const onEnd = (y) => {
    if (!dragging) return; dragging = false; panel.style.transition = '';
    if (Math.max(0, y - sy) > 110) close(); else panel.style.transform = '';
  };
  for (const z of [panel.querySelector('.sheet-grabber'), panel.querySelector('.sheet-header')]) {
    if (!z) continue;
    z.addEventListener('touchstart', (e) => onStart(e.changedTouches[0].clientY), { passive: true });
    z.addEventListener('touchmove', (e) => onMove(e.changedTouches[0].clientY), { passive: true });
    z.addEventListener('touchend', (e) => onEnd(e.changedTouches[0].clientY), { passive: true });
    z.addEventListener('mousedown', (e) => {
      if (fromTouch()) return;
      onStart(e.clientY);
      const mm = (ev) => onMove(ev.clientY);
      const mu = (ev) => { onEnd(ev.clientY); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
      window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
    });
  }
  return { close, panel };
}

export function toast(message) {
  const node = el('.toast', { text: message });
  document.body.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 300);
  }, 2200);
}

// Тост с кнопкой действия (например, «Отменить» после удаления). Возвращает
// функцию, закрывающую тост досрочно.
export function actionToast(message, actionLabel, onAction, ms = 5000) {
  const btn = el('button.toast-action', { type: 'button', text: actionLabel });
  const node = el('.toast.toast-act', {}, [el('span.toast-msg', { text: message }), btn]);
  let closed = false;
  const close = () => {
    if (closed) return; closed = true; clearTimeout(timer);
    node.classList.remove('show');
    setTimeout(() => node.remove(), 300);
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); close(); onAction(); });
  document.querySelectorAll('.toast-act').forEach((n) => n.__close && n.__close());
  node.__close = close;
  document.body.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  const timer = setTimeout(close, ms);
  return close;
}

export function confirmDialog(message) {
  return new Promise((resolve) => {
    const backdrop = el('.alert-backdrop');
    const box = el('.alert', {}, [
      el('.alert-msg', { text: message }),
      el('.alert-actions', {}, [
        el('button.alert-btn', { type: 'button', text: t('cancel'), onClick: () => done(false) }),
        el('button.alert-btn.danger', { type: 'button', text: t('delete'), onClick: () => done(true) }),
      ]),
    ]);
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
    requestAnimationFrame(() => backdrop.classList.add('open'));
    function done(v) {
      backdrop.classList.remove('open');
      setTimeout(() => backdrop.remove(), 200);
      resolve(v);
    }
  });
}

// Диалог с несколькими вариантами (кнопки в столбик). options: [{label, value,
// danger?}]. Возвращает value выбранного варианта (или null, если закрыли фоном).
export function choiceDialog(message, options) {
  return new Promise((resolve) => {
    const backdrop = el('.alert-backdrop');
    const actions = el('.alert-actions.alert-actions-col', {}, options.map((o) =>
      el('button.alert-btn' + (o.danger ? '.danger' : '') + (o.primary ? '.primary' : ''), { type: 'button', text: o.label, onClick: () => done(o.value) })));
    const box = el('.alert', {}, [el('.alert-msg', { text: message }), actions]);
    backdrop.appendChild(box);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) done(null); });
    document.body.appendChild(backdrop);
    requestAnimationFrame(() => backdrop.classList.add('open'));
    function done(v) {
      backdrop.classList.remove('open');
      setTimeout(() => backdrop.remove(), 200);
      resolve(v);
    }
  });
}

// Обёртка «свайп влево → Удалить» (как в истории операций): магнитная
// доводка + резинка по краям. onDelete вызывается после подтверждения.
export function swipeDeleteRow(content, onDelete) {
  content.classList.add('swipe-content');
  const del = el('button.swipe-del', { type: 'button', text: t('delete') });
  const wrap = el('.swipe-wrap', {}, [del, content]);
  const SPRING = 'transform .32s cubic-bezier(.34,1.36,.5,1)';
  const EASE = 'transform .22s ease';
  let DEL_W = 0, open = false;
  const measure = () => { DEL_W = del.offsetWidth || 96; };
  const place = (x) => { content.style.transform = `translateX(${x}px)`; del.style.transform = `translateX(${DEL_W + Math.min(0, x)}px)`; };
  const anim = (on) => { content.style.transition = del.style.transition = on || 'none'; };
  const close = () => { open = false; anim(EASE); place(0); };
  const openD = () => { open = true; anim(SPRING); place(-DEL_W); };
  del.addEventListener('click', async (e) => { e.stopPropagation(); if (await confirmDialog(t('confirm_delete'))) onDelete(); });
  const clamp = (nx) => (nx < -DEL_W ? -DEL_W + (nx + DEL_W) * 0.25 : (nx > 0 ? nx * 0.25 : nx));
  let sx = 0, sy = 0, dir = null, dragging = false, startX = 0;
  const begin = (x, y) => { measure(); sx = x; sy = y; dir = null; dragging = true; startX = open ? -DEL_W : 0; anim(false); };
  const move = (x, y, e) => {
    if (!dragging) return;
    const dx = x - sx, dy = y - sy;
    if (dir === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    if (dir === 'h') { if (e && e.cancelable) e.preventDefault(); place(clamp(startX + dx)); }
  };
  const end = (x) => {
    if (!dragging) return; dragging = false;
    if (dir !== 'h') return;
    const moved = x - sx;
    if (!open) { if (moved < -DEL_W * 0.5) openD(); else close(); }
    else { if (moved > DEL_W * 0.35) close(); else openD(); }
  };
  content.addEventListener('touchstart', (e) => { const p = e.changedTouches[0]; begin(p.clientX, p.clientY); }, { passive: true });
  content.addEventListener('touchmove', (e) => { const p = e.changedTouches[0]; move(p.clientX, p.clientY, e); }, { passive: false });
  content.addEventListener('touchend', (e) => { const p = e.changedTouches[0]; end(p.clientX); }, { passive: true });
  content.addEventListener('mousedown', (e) => {
    if (fromTouch()) return;
    begin(e.clientX, e.clientY);
    const mm = (ev) => move(ev.clientX, ev.clientY, ev);
    const mu = (ev) => { end(ev.clientX); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
  return wrap;
}

// Поле формы: label + input/select. Возвращает {row, input}.
export function field(labelText, inputNode) {
  const row = el('.field', {}, [
    el('label.field-label', { text: labelText }),
    inputNode,
  ]);
  return { row, input: inputNode };
}

// iOS-переключатель (switch). Возвращает готовый элемент.
export function toggle(checked, onChange) {
  const input = el('input.switch-input', { type: 'checkbox' });
  input.checked = !!checked;
  input.addEventListener('change', () => onChange(input.checked));
  return el('label.switch', {}, [input, el('span.switch-track', {}, [el('span.switch-thumb')])]);
}

// Строка из двух полей в ряд.
export function rowCols(a, b) {
  return el('.row-2', {}, [a, b]);
}

export function segmented(options, value, onChange) {
  const wrap = el('.segmented');
  options.forEach((opt) => {
    const btn = el('button.seg', {
      type: 'button',
      class: opt.value === value ? 'active' : '',
      text: opt.label,
      onClick: () => {
        wrap.querySelectorAll('.seg').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        onChange(opt.value);
      },
    });
    wrap.appendChild(btn);
  });
  return wrap;
}


// Долгое касание (как на iPhone): через delay мс без сдвига пальца срабатывает
// onFire(x), дальше палец ведёт onMove(x) (прокрутка и свайпы страниц в это
// время блокируются), отпускание — onEnd(). Короткое касание без сдвига —
// onTap(). blockNative — отменить системное поведение касания (для поля
// ввода: своя установка курсора вместо системной лупы и выделения).
export function attachLongPress(node, { delay = 350, onFire, onMove, onEnd, onTap, blockNative = false, filter } = {}) {
  let timer = null, fired = false, moved = false, sx = 0, sy = 0, active = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const begin = (x, y) => {
    active = true; fired = false; moved = false; sx = x; sy = y; cancel();
    timer = setTimeout(() => {
      timer = null; fired = true;
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (e) {} }
      onFire && onFire(sx, sy);
    }, delay);
  };
  const track = (x, y, e) => {
    if (!active) return;
    if (fired) {
      if (e) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); }
      onMove && onMove(x, y);
    } else if (Math.hypot(x - sx, y - sy) > 8) { moved = true; cancel(); }
  };
  const finish = (e) => {
    if (!active) return;
    active = false; cancel();
    if (fired) { if (e && e.cancelable) e.preventDefault(); onEnd && onEnd(); }
    else if (!moved) onTap && onTap(e);
  };
  // Слушатели движения вешаем на сам элемент под пальцем: если его заменит
  // перерисовка (курсор между цифрами), события касания всё равно приходят
  // к исходному узлу — иначе после первой перерисовки палец «терялся».
  node.addEventListener('touchstart', (e) => {
    if (filter && !filter(e.target)) return;
    if (blockNative && e.cancelable) e.preventDefault();
    const tg = e.target;
    const tm = (ev) => { const p = ev.changedTouches[0]; track(p.clientX, p.clientY, ev); };
    const done = () => { tg.removeEventListener('touchmove', tm); tg.removeEventListener('touchend', te); tg.removeEventListener('touchcancel', tc); };
    const te = (ev) => { done(); finish(ev); };
    const tc = () => { done(); const f = fired; active = false; cancel(); if (f && onEnd) onEnd(); };
    tg.addEventListener('touchmove', tm, { passive: false });
    tg.addEventListener('touchend', te, { passive: false });
    tg.addEventListener('touchcancel', tc, { passive: true });
    const p = e.changedTouches[0]; begin(p.clientX, p.clientY);
  }, { passive: !blockNative });
  if (!blockNative) {
    node.addEventListener('mousedown', (e) => {
      if (fromTouch() || (filter && !filter(e.target))) return;
      begin(e.clientX, e.clientY);
      const mm = (ev) => track(ev.clientX, ev.clientY, ev);
      const mu = (ev) => { finish(ev); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); };
      window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
    });
  }
}

// Позиция курсора в поле ввода по координате X пальца: ширины символов
// меряем тем же шрифтом (canvas), учитываем выравнивание и прокрутку поля.
let measureCtx = null;
export function inputCaretFromX(input, x) {
  const v = input.value || '';
  if (!v) return 0;
  const cs = getComputedStyle(input);
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const ls = parseFloat(cs.letterSpacing) || 0;
  const w = (str) => measureCtx.measureText(str).width + ls * str.length;
  const r = input.getBoundingClientRect();
  const left = r.left + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
  const right = r.right - (parseFloat(cs.borderRightWidth) || 0) - (parseFloat(cs.paddingRight) || 0);
  const total = w(v);
  const rtl = cs.direction === 'rtl';
  const al = cs.textAlign;
  const alignRight = al === 'right' || (al === 'end' && !rtl) || (al === 'start' && rtl);
  let start = alignRight ? right - total : al === 'center' ? (left + right - total) / 2 : left;
  if (total > right - left) start = alignRight ? right - total + (input.scrollWidth - input.clientWidth - input.scrollLeft) : left - input.scrollLeft;
  let best = 0, bestD = Infinity;
  for (let i = 0; i <= v.length; i++) {
    const d = Math.abs(start + w(v.slice(0, i)) - x);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
