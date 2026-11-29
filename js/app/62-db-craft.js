// 62-db-craft.js — раздел «Крафт»: список рецептов, фильтры с счётчиками граней, карточка
// рецепта и обратный индекс «где используется»: карточка даёт кнопку «Показать N рецептов»,
// а сами предметы выбираются прямо в поисковой строке токенами (цель 2026-11-28).
// Данные: window.CRAFT_DATA (app/js/craft_data.js ← data/craft.json ← паки игры,
// генератор tools/craft_extract.js).// Решения: docs/superpowers/specs/2026-11-27-craft-section-design.md.
// Поверхность — собственный drawer-слой #craftDrawer (как #planDrawer): крафт не является
// секцией персонажа, поэтому layout_order/95-layout его не касаются (§17: кнопка вне группы).
// Тексты — только ключи craft.* из app/i18n/{ru,en}.yaml; имена предметов, категорий, станций
// и свойств — строки самой игры из среза (labels), никаких переводов от себя.
'use strict';

const CRAFT = (typeof window !== 'undefined' && window.CRAFT_DATA) ||
  { meta: {}, labels: { categories: {}, stations: {}, properties: {} }, categories: [], properties: [], items: [], recipes: [] };
const CRAFT_ITEMS = new Map(CRAFT.items.map((i) => [i.id, i]));
const CRAFT_SPRITE = CRAFT.meta.sprite || null;
const CRAFT_PROP = new Map(CRAFT.properties.map((p) => [p.id, p]));

// Обратные индексы считаются один раз при загрузке: 798 рецептов — не тот объём, где ленивая
// лень оправдана, а карточка, список и грани обращаются к ним на каждый рендер.
// itemId -> [comboId]: what is produced from an item; and the reverse indexes below
const CRAFT_PRODUCED = new Map();
const CRAFT_NEEDS = new Map();      // itemId -> [comboId]: the item is an object input
const CRAFT_CAT_NEEDS = new Map();  // category -> [comboId]: the matcher is an input
const CRAFT_PROP_NEEDS = new Map(); // property → [comboId]
for (const r of CRAFT.recipes) {
  for (const o of r.outputs) if (o.itemId) { if (!CRAFT_PRODUCED.has(o.itemId)) CRAFT_PRODUCED.set(o.itemId, []); CRAFT_PRODUCED.get(o.itemId).push(r.id); }
  for (const i of r.inputs) {
    const bag = i.match === 'object' ? CRAFT_NEEDS : i.match === 'category' ? CRAFT_CAT_NEEDS : CRAFT_PROP_NEEDS;
    if (!bag.has(i.ref)) bag.set(i.ref, []);
    bag.get(i.ref).push(r.id);
  }
}

const craftUi = {
  open: false,
  sel: null,                       // selected recipe id
  sort: { key: '', dir: 1 },
  // items — грань «предметы, выбранные из поисковой строки» (ids): пустой массив = грань не активна
  filter: { q: '', cat: '', kind: '', station: '', ing: '', chain: false, items: [] },
  sug: [], sugIdx: -1,
};
const CRAFT_SORT_KEYS = ['name', 'cat', 'station', 'lvl', 'uses'];
// 48 recipes have no RecipeCategory field at all: absence, not the literal "None"
const CRAFT_NO_CAT = '__none';
// сколько подсказок предметов показывает поисковая строка
const CRAFT_SUG_LIMIT = 12;

// --------------------------------------------------------------- имена (только из игры)
const craftItem = (id) => CRAFT_ITEMS.get(id) || null;
const craftItemName = (it) => (!it ? '' : state.lang === 'ru' ? (it.nameRu || it.name || it.id) : (it.name || it.id));
// Языковая подпись из labels: {ru,en} или null → если подписи нет, показываем машинный id как есть.
// Подпись матчера (категория/свойство) с пометкой о недостающей локали: 8 ссылок в агрегате
// не имеют русской подписи в файлах игры (6 — только EN, 2 — ни той ни другой). Печатать их
// как перевод нельзя (§30): значение игры остаётся, но оно приглушено и подписано в title.
function _craftMatcherLabel(ref, match) {
  const group = match === 'property' ? 'properties' : 'categories';
  const l = ((CRAFT.labels || {})[group] || {})[ref] || {};
  const ru = l.ru || '', en = l.en || '';
  const text = state.lang === 'ru' ? (ru || en || ref) : (en || ru || ref);
  let hint = '';
  if (!ru && !en) hint = t('craft.match_no_label');
  else if (state.lang === 'ru' ? !ru : !en) hint = t('craft.match_no_ru');
  // значение другой локали обязано быть объявлено как часть другой локали (SC 3.1.2, §30)
  const lang = (!ru && !en) ? '' : (state.lang === 'ru' ? (ru ? '' : 'en') : (en ? '' : 'ru'));
  return { name: text, hint: hint, lang: lang };
}

const craftLabel = (group, id) => {
  const l = (CRAFT.labels[group] || {})[id];
  if (!l) return id;
  return state.lang === 'ru' ? (l.ru || l.en || id) : (l.en || l.ru || id);
};
const craftRcatName = (cat) => (cat ? t('craft.rcat.' + cat) : t('craft.rcat_none'));
const craftKindName = (k) => (k ? t('craft.kind.' + k) : '—');
// В поисковый индекс грань входит ОБЕИМИ локалями: пользователь помнит название из игры, а
// интерфейс может быть на EN — как name + nameRu в базе предметов (50-db-items.js).
const craftRcatBoth = (cat) => (cat ? [t('craft.rcat.' + cat, { lng: 'ru' }), t('craft.rcat.' + cat, { lng: 'en' })] : []);
const craftLabelBoth = (group, id) => { const l = (CRAFT.labels[group] || {})[id] || {}; return [l.ru || '', l.en || '']; };
// Подсказка ячейки категории: машинное значение None в интерфейс не печатается (§30), но отличие
// «поля нет» от «в поле записано None» должно оставаться проверяемым — оно живёт в title.
const _craftCatHint = (cat) => (cat === 'None' ? t('craft.rcat_none_value') : craftRcatName(cat));
// Выход рецепта: предмет результата → preview (для 16 «меняется на месте») → null (усиление).
const craftOutItem = (r) => {
  for (const o of r.outputs) if (o.itemId && CRAFT_ITEMS.has(o.itemId)) return craftItem(o.itemId);
  return r.preview ? craftItem(r.preview) : null;
};
// Цепочка имени: localized name → имя предмета-выхода/preview → hint из статов → имя входа → id.
function craftRecipeName(r) {
  if (r.name) return state.lang === 'ru' ? (r.name.ru || r.name.en) : (r.name.en || r.name.ru);
  const out = craftOutItem(r);
  if (out) return craftItemName(out);
  if (r.hint) return r.hint;
  for (const i of r.inputs) if (i.match === 'object' && CRAFT_ITEMS.has(i.ref)) return craftItemName(craftItem(i.ref));
  return r.id;
}
const craftOutLevel = (r) => { const it = craftOutItem(r); return it && it.level != null ? it.level : null; };
const craftOutValue = (r) => { const it = craftOutItem(r); return it && it.value != null ? it.value : null; };
const craftBoost = (r) => (r.outputs.some((o) => o.boostId) ? r.outputs.find((o) => o.boostId).boostId : null);
// «Где используется»: предмет → рецепты, которым он нужен. Предмет попадает в индекс ТРЕМЯ
// путями — ровно теми же, что смотрит предикат грани `items` и строка карточки: точная ссылка
// входа, вход-матчер по ComboCategory предмета и вход-матчер по свойству (тара/жидкость).
// Иначе число на кнопке разошлось бы с кликом (§29: число обязано совпадать с результатом).
function craftUsedBy(itemId) {
  const it = craftItem(itemId);
  const ids = new Set(CRAFT_NEEDS.get(itemId) || []);
  if (it) for (const c of it.comboCategories || []) for (const id of CRAFT_CAT_NEEDS.get(c) || []) ids.add(id);
  for (const p of CRAFT.properties) {
    if (!p.entries.some((e) => e.itemId === itemId || e.leftover === itemId)) continue;
    for (const id of CRAFT_PROP_NEEDS.get(p.id) || []) ids.add(id);
  }
  return ids;
}
// 798 строк списка × 3 сета на строку без кэша — это тысячи обходов свойств на каждый рендер.
const CRAFT_USED = new Map();
const craftUsesSet = (id) => { let x = CRAFT_USED.get(id); if (!x) { x = craftUsedBy(id); CRAFT_USED.set(id, x); } return x; };
const craftUsesCount = (id) => craftUsesSet(id).size;
// Число, которое даст клик по кнопке «Показать N рецептов»: предикат считается ПОСЛЕ добавления
// токена и с учётом остальных активных граней, поэтому обещание кнопки совпадает с реальностью.
function craftAfterToken(itemId) {
  const ids = craftUi.filter.items.includes(itemId) ? craftUi.filter.items : craftUi.filter.items.concat([itemId]);
  let n = 0;
  for (const r of CRAFT.recipes) {
    if (!craftPass(r, 'items')) continue;
    if (ids.every((id) => craftUsesSet(id).has(r.id))) n += 1;
  }
  return n;
}
const craftChained = (id) => CRAFT_PRODUCED.has(id);

// --------------------------------------------------------------- поиск и фильтры
// «Сено» рецепта: название выхода EN+RU, имена всех входов EN+RU, подписи категорий/станции,
// hint и id. Каждый токен запроса обязан встретиться — как в списках предметов и навыков.
// Кэш сбрасывается по языку: в строку входят локализованные подписи категорий и станций.
function craftHay(r) {
  if (r._hay && r._hayLang === state.lang) return r._hay;
  const parts = [r.id, r.category || '', r.station || '', r.hint || '', ...craftRcatBoth(r.category)];
  if (r.name) parts.push(r.name.en || '', r.name.ru || '');
  const out = craftOutItem(r);
  if (out) parts.push(out.id, out.name || '', out.nameRu || '');
  for (const i of r.inputs) {
    parts.push(i.ref);
    if (i.match === 'category') parts.push(...craftLabelBoth('categories', i.ref));
    else if (i.match === 'property') parts.push(...craftLabelBoth('properties', i.ref));
    else { const it = craftItem(i.ref); if (it) parts.push(it.name || '', it.nameRu || ''); }
  }
  r._hayLang = state.lang;
  r._hay = parts.filter(Boolean).join(' § ').toLowerCase();
  return r._hay;
}
const CRAFT_PREDICATES = {
  cat: (r, v) => (v === CRAFT_NO_CAT ? !r.category : r.category === v),
  kind: (r, v) => { const it = craftOutItem(r); return !!it && it.kind === v; },
  station: (r, v) => r.station === v,
  ing: (r, v) => r.inputs.some((i) => i.ref === v),
  // токены предметов из поиска: EVERY выбранный предмет нужен рецепту — тем же способом,
  // что и обратный индекс (точная ссылка / категория / свойство), иначе число кнопки врёт
  items: (r, ids) => ids.every((id) => craftUsesSet(id).has(r.id)),
};
function craftPass(r, skip) {
  const f = craftUi.filter;
  for (const k of Object.keys(CRAFT_PREDICATES)) {
    if (k === skip || f[k] === '' || f[k] === false || (Array.isArray(f[k]) && !f[k].length)) continue;
    if (!CRAFT_PREDICATES[k](r, f[k])) return false;
  }
  if (f.chain) { const it = craftOutItem(r); if (!it || !craftChained(it.id)) return false; }
  const q = f.q.trim().toLowerCase();
  if (q) for (const tok of q.split(/\s+/)) if (!craftHay(r).includes(tok)) return false;
  return true;
}
const craftFiltered = () => CRAFT.recipes.filter((r) => craftPass(r));

// Счётчик грани считается по выборке БЕЗ собственного условия (graduated facets): у выбранной
// категории видно, сколько рецептов дадут другие категории, если её снять.
function craftFacet(group) {
  const out = new Map();
  for (const r of CRAFT.recipes) {
    if (!craftPass(r, group)) continue;
    const key = group === 'cat' ? (r.category || CRAFT_NO_CAT)
      : group === 'station' ? (r.station || '')
        : group === 'kind' ? ((craftOutItem(r) || {}).kind || '')
          : '';
    if (!key) continue;
    out.set(key, (out.get(key) || 0) + 1);
  }
  return out;
}
// Стартовое знание: «даётся на старте: воин, лучник…»; у undead/clawfinger-записей класса нет.
function craftLearnText(l) {
  const parts = (l.classes ? String(l.classes).split(' ') : []).map((c) => t('craft.cls.' + c));
  if (l.undead) parts.push(t('craft.cls.undead'));
  if (l.clawfinger) parts.push(t('craft.cls.clawfinger'));
  return t('craft.learn', { who: parts.join(', ') });
}

// --------------------------------------------------------------- сортировка
const CRAFT_SORT_VALUE = {
  name: (r) => craftRecipeName(r).toLowerCase(),
  cat: (r) => craftRcatName(r.category).toLowerCase(),
  station: (r) => (r.station ? craftLabel('stations', r.station).toLowerCase() : ''),
  lvl: (r) => craftOutLevel(r),
  uses: (r) => { const it = craftOutItem(r); return it ? craftUsesCount(it.id) : 0; },
};
function craftSorted(list) {
  const { key, dir } = craftUi.sort;
  if (!key) return list;
  const get = CRAFT_SORT_VALUE[key];
  return [...list].sort((a, b) => {
    const x = get(a), y = get(b);
    // null-значения («нет уровня», «нет станции») всегда тонут при любом направлении
    if (x == null || x === '') return y == null || y === '' ? 0 : 1;
    if (y == null || y === '') return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  });
}
function toggleCraftSort(key) {
  const s = craftUi.sort;
  // три состояния, как у списков предметов/навыков: asc → desc → естественный порядок
  if (s.key !== key) craftUi.sort = { key, dir: 1 };
  else if (s.dir === 1) craftUi.sort = { key, dir: -1 };
  else craftUi.sort = { key: '', dir: 1 };
  renderCraftDb();
}

// --------------------------------------------------------------- опции фильтров (пересборка по языку)
function craftIngOptions() {
  // Матчеры входов: категории (из ComboCategory) и свойства — оба со подписями игры.
  const cats = new Set(), props = new Set();
  for (const r of CRAFT.recipes) for (const i of r.inputs) {
    if (i.match === 'category') cats.add(i.ref);
    else if (i.match === 'property') props.add(i.ref);
  }
  const opts = [...cats].map((c) => [c, craftLabel('categories', c)]).sort((a, b) => a[1].localeCompare(b[1]));
  for (const p of [...props].sort()) opts.push([p, craftLabel('properties', p)]);
  return opts;
}
// Опции + счётчики граней. Число в подписи опции — это сколько рецептов останется, если
// выбрать эту грань при прочих снятых (graduated facets): §21b позволяет счётчик там, где на
// него можно действовать. При смене языка пересборка сохраняет текущий выбор.
function rebuildCraftSelects() {
  const fill = (id, all, entries, val) => {
    const sel = $(id);
    if (!sel) return;
    rebuildSelect(sel, [['', all], ...entries]);
    sel.value = val;
  };
  const f = craftUi.filter;
  const cats = craftFacet('cat');
  fill('#craftCatSel', t('craft.cat_all'),
    [...cats.keys()].sort().map((c) => [c, craftRcatName(c === CRAFT_NO_CAT ? null : c) + ' · ' + cats.get(c)]), f.cat);
  const kinds = craftFacet('kind');
  fill('#craftKindSel', t('craft.kind_all'),
    [...kinds.keys()].sort().map((k) => [k, craftKindName(k) + ' · ' + kinds.get(k)]), f.kind);
  const st = craftFacet('station');
  fill('#craftStationSel', t('craft.station_all'),
    [...st.keys()].sort().map((s) => [s, craftLabel('stations', s) + ' · ' + st.get(s)]), f.station);
  fill('#craftIngSel', t('craft.ing_all'),
    craftIngOptions().map(([ref, label]) => [ref, label + ' · ' + ((CRAFT_CAT_NEEDS.get(ref) || CRAFT_PROP_NEEDS.get(ref) || []).length)]), f.ing);
  const chk = $('#craftChain'); if (chk) chk.checked = !!f.chain;
}

// --------------------------------------------------------------- строки и шапка
function _craftIconMarkup(it) {
  // Проценты, как у иконок навыков: лист можно ужать CSS-ем без поломки позиционирования.
  if (CRAFT_SPRITE && it && it.icon) {
    const [c, r] = it.icon;
    const [cw, ch] = CRAFT_SPRITE.cell;
    const fx = CRAFT_SPRITE.w / cw, fy = CRAFT_SPRITE.h / ch;
    return `<i class="ic" role="img" aria-label="${esc(t('items.icon_alt', { name: craftItemName(it) }))}" style="background-image:url('${CRAFT_SPRITE.png}');` +
      `background-size:${(fx * 100).toFixed(1)}% ${(fy * 100).toFixed(1)}%;` +
      `background-position:${((c / (fx - 1)) * 100).toFixed(4)}% ${((r / (fy - 1)) * 100).toFixed(4)}%"></i>`;
  }
  return `<i class="ic-ph" role="img" aria-label="${esc(t('items.icon_none'))}">?</i>`;
}
function _craftHead() {
  const s = craftUi.sort;
  const head = '<span class="ih ih-icon" role="columnheader"></span>';
  return head + CRAFT_SORT_KEYS.map((k) => {
    const on = s.key === k, up = s.dir !== -1;
    return `<button class="ih${on ? ' active' : ''}" type="button" data-csort="${k}" role="columnheader" ` +
      `aria-sort="${on ? (up ? 'ascending' : 'descending') : 'none'}" title="${esc(t('db.sort_hint'))}">` +
      `${esc(t('craft.col.' + k))}<span class="ar" aria-hidden="true">${on ? (up ? '▲' : '▼') : ''}</span></button>`;
  }).join('');
}
function _craftRow(r) {
  const out = craftOutItem(r);
  const uses = out ? craftUsesCount(out.id) : 0;
  const lvl = craftOutLevel(r);
  const boost = craftBoost(r);
  return `<div class="item-row craft-row${r.id === craftUi.sel ? ' selected' : ''}" data-craft="${esc(r.id)}" role="row">
    <span class="i-icon" role="cell" title="${esc(out ? craftItemName(out) : t('craft.boost'))}">${_craftIconMarkup(out)}</span>
    <span class="i-name${_craftRecipeNameFallback(r) ? ' craft-id-fallback' : ''}" role="cell" title="${esc(craftRecipeName(r) + (_craftRecipeNameFallback(r) ? ' — ' + t('craft.name_fallback_hint') : ''))}">${esc(craftRecipeName(r))}${boost ? ` <span class="craft-pill" title="${esc(t('craft.boost'))}">${esc(t('craft.boost_short'))}</span>` : ''}${r.learn ? ` <span class="craft-pill" title="${esc(craftLearnText(r.learn))}">${esc(t('craft.learn_short'))}</span>` : ''}</span>
    <span class="craft-cat" role="cell" title="${esc(_craftCatHint(r.category))}">${esc(craftRcatName(r.category))}</span>
    <span class="craft-st" role="cell">${esc(r.station ? craftLabel('stations', r.station) : '—')}</span>
    <span class="craft-lvl" role="cell">${lvl != null ? t('items.level', { n: lvl }) : '—'}</span>
    <span class="craft-uses" role="cell" title="${esc(t('craft.uses_cell'))}">${uses || '—'}</span>
  </div>`;
}

// --------------------------------------------------------------- карточка рецепта
// Роль слота: у точного предмета и категории — значение Transform N из файла игры (Consume /
// Transform / Boost / Poison / None), у слота-СВОЙСТВА (вода, масло, яд, мёд, пиво, вино) оно
// всегда None и про расход ничего не говорит. Такую роль задаёт запись свойства: у предмета,
// подходящего под свойство, в игре стоит Result — что остаётся после крафта (ItemComboPropertyEntry
// в itemcomboproperties.txt): бутылка воды → пустая бутылка, ведро воды → пустое ведро, бочка →
// она же. То есть источник расходуется, а не «не расходуется»; бесконечны только бочки и инструменты
// (вики DOS2, правка 27.04.2026: «Barrels … can be used indefinitely», «Bucket of Water, which may be
// refilled after use», «Tools may also be re-used indefinitely»). Числа — docs/research/craft/mechanics.md §11.
// Один предмет в двух слотах рецепта (руны, зелья, клубки: 51 рецепт в ванили) — ОДНА строка
// со счётчиком ×N: две одинаковые строки с разными пилюлями читались как противоречие, хотя
// данные честные (Transform у слотов действительно разный, §3 mechanics.md). Пилюли ролей —
// все разные значения ролей слотов; расшифровка роли — в title (§18).
function _craftIoGroups(inputs) {
  const groups = [], by = new Map();
  for (const i of inputs) {
    const g = by.get(i.ref);
    if (g) { g.n += 1; if (g.tf.indexOf(i.transform) < 0) g.tf.push(i.transform); continue; }
    const one = { ref: i.ref, match: i.match, n: 1, tf: [i.transform] };
    by.set(i.ref, one); groups.push(one);
  }
  return groups;
}
// Что происходит с предметом слота-свойства: spent — расходуется (остаётся другая вещь),
// infinite — остаётся собой (бочка). Записей без остатка в ванили нет, но отсутствие Result
// трактуем как «расходуется полностью» — предмет не может и остаться, и не остаться.
function _craftPropFate(propId) {
  const p = CRAFT_PROP.get(propId) || { entries: [] };
  const spent = [], infinite = [];
  for (const e of p.entries) {
    if (!e.ref) continue;
    (e.leftover && e.leftover !== e.ref ? spent : infinite).push(e);
  }
  return { spent, infinite };
}
// Роль слота для подписи: свойство → по остатку записей, остальные матчеры → значение Transform.
function _craftSlotRoles(g) {
  if (g.match !== 'property') return g.tf;
  return [_craftPropFate(g.ref).spent.length ? 'source' : 'none'];
}
// Предмет без подписи вообще (в файлах игры нет ни RU, ни EN значения — у FUR_Bucket_A так):
// машинный id в подпись ставить нельзя (§30), поэтому остаток называется фактом об отсутствии
// подписи. craftItemName при отсутствии подписи печатает id — до подписи им пользоваться нельзя.
function _craftItemLabel(id) {
  const it = craftItem(id);
  if (!it || (!it.nameRu && !it.name)) return t('craft.leftover_unnamed');
  return craftItemName(it);
}
// Подпись предмета в разметке: craftItemName при отсутствии подписи возвращает id, и без этой
// обёртки машинный id печатался бы полным «именным» чернилом — §30 требует приглушения и
// подсказки, а значение другой локали обязано быть объявлено своей локалью (SC 3.1.2).
function _craftItemLabelBoth(it, id) {
  const ru = it && it.nameRu, en = it && it.name;
  if (!ru && !en) return { name: id, hint: t('craft.name_fallback_hint'), lang: '' };
  const text = state.lang === 'ru' ? (ru || en) : (en || ru);
  const hint = (state.lang === 'ru' ? !ru : !en) ? t('craft.match_no_ru') : '';
  return { name: text, hint, lang: state.lang === 'ru' ? (ru ? '' : 'en') : (en ? '' : 'ru') };
}
// Имя строки списка тоже строится через craftRecipeName/craftItemName и может быть id:
// подписи игры нет → строка обязана быть помечена как фолбэк (§30).
function _craftRecipeNameFallback(r) {
  if (r.name) return false;
  const out = craftOutItem(r);
  // цепочка резолвера: out проверяется РАНЬШЕ hint и печатает craftItemName, то есть id, когда у
  // предмета-выхода подписи нет (ARM_SETS_CasanovPants_PoisonGrenade) — предикат обязан смотреть
  // тот же источник, что и резолвер, иначе id выйдет полным чернилом
  if (out) return !out.nameRu && !out.name;
  if (r.hint) return false;
  for (const i of r.inputs) {
    if (i.match !== 'object' || !CRAFT_ITEMS.has(i.ref)) continue;
    const it = craftItem(i.ref);
    return !it || (!it.nameRu && !it.name);
  }
  return true;
}
// Название предмета или матчера записи свойства (машинный id нарушил бы §30 — берём подпись игры)
function _craftEntryName(e) {
  if (e.match && e.match !== 'object') return _craftMatcherLabel(e.ref, e.match).name;
  return _craftItemLabel(e.ref);
}
function _craftRoleTitle(v, g) {
  if (v !== 'source') return t('craft.tf_hint.' + v);
  const f = _craftPropFate(g.ref);
  const lines = [t('craft.tf_hint.source'),
    t('craft.source_leftovers', { list: f.spent.map((e) => _craftEntryName(e) + ' → ' +
      (e.leftover ? _craftItemLabel(e.leftover) : t('craft.leftover_undeclared'))).join(', ') })];
  if (f.infinite.length) lines.push(t('craft.source_infinite', { names: f.infinite.map(_craftEntryName).join(', ') }));
  return lines.join('\n');
}
function _craftIoLine(g) {
  const isObj = g.match === 'object';
  const ioLab = isObj ? _craftItemLabelBoth(craftItem(g.ref), g.ref) : _craftMatcherLabel(g.ref, g.match);
  const name = ioLab.name;
  const meta = g.match === 'category' ? t('craft.match.category')
    : g.match === 'property' ? t('craft.match.property') : craftKindName((craftItem(g.ref) || {}).kind);
  const roles = _craftSlotRoles(g).map((v) => `<span class="craft-pill" title="${esc(_craftRoleTitle(v, g))}">${esc(t('craft.tf.' + v))}</span>`).join('');
  const dup = g.n > 1 ? `<span class="craft-io-x" title="${esc(t('craft.io_dup', { n: g.n }))}">×${g.n}</span>` : '';
  return `<div class="craft-io">
    <span class="craft-io-name">${isObj && craftItem(g.ref) ? _craftIconMarkup(craftItem(g.ref)) : ''}<span${ioLab.lang ? ` lang="${ioLab.lang}"` : ''} class="${ioLab.hint ? 'craft-id-fallback' : ''}"${ioLab.hint ? ` title="${esc(ioLab.hint)}"` : ''}>${esc(name)}</span>${dup}</span>
    <span class="craft-io-meta muted small">${esc(meta)}</span>
    <span class="craft-io-roles">${roles}</span>
  </div>`;
}
// Счётное слово по-русски выбирается вручную: CLDR-плюралов в рантайме нет (тот же приём, plan.pts_*)
function _craftPlural(n) {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? 1 : (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 2 : 5);
}
// Кнопка «Показать N рецептов» вместо блока переходов (цель 2026-11-28): список переходов
// дублировал то, что делает грань поиска, а карточка разрасталась до прокрутки. N считается
// так же, как кликается (craftAfterToken), поэтому обещание и клик совпадают (§29); повторный
// нажатие снимает токен; при нуле под другими гранями — aria-disabled с причиной (§25),
// потому что действие, которое ничего не даёт, не должно притворяться действием (§16).
function _craftUsesButton(out) {
  if (!out) return '';
  const total = craftUsesCount(out.id);
  if (!total) return `<p class="muted small">${esc(t('craft.uses_none'))}</p>`;
  const on = craftUi.filter.items.includes(out.id);
  const n = craftAfterToken(out.id);
  if (!on && n === 0) {
    // у отказа НЕТ действия data-citem: применять нечего, а aria-disabled и title объясняют
    // причину (§25, §16: отказ не притворяется действием)
    // подпись = СОСТОЯНИЕ, а не обещание действия: «Показать 14 рецептов» в недоступной кнопке
    // обещала число, которого клик не даст (§5, §29); сколько всего вне фильтра — в причине
    return `<button class="btn ghost small-btn craft-uses-btn" type="button"` +
      ` aria-disabled="true">${esc(t('craft.uses_btn_blocked_short'))}</button>` +
      `<p class="muted small craft-uses-why">${esc(t('craft.uses_btn_blocked', { n: total }))}</p>`;
  }
  const label = on ? t('craft.uses_btn_off', { name: craftItemName(out) }) : t('craft.uses_btn_' + _craftPlural(n), { n });
  return `<button class="btn ghost small-btn craft-uses-btn" type="button" data-citem="${esc(out.id)}"` +
    ` aria-pressed="${on}">${esc(label)}</button>`;
}
function craftCardHtml(id) {
  const r = CRAFT.recipes.find((x) => x.id === id);
  if (!r) return `<p class="muted">${esc(t('craft.detail_empty'))}</p>`;
  const out = craftOutItem(r);
  const boost = craftBoost(r);
  const named = craftRecipeName(r);
  // подписи игры нет — в заголовке машинный id, он помечен фолбэком (§30)
  const fallback = named === r.id;
  const hasKind = !!(out && out.kind);
  const kindName = craftKindName((out || {}).kind);
  const catName = r.category ? craftRcatName(r.category) : t('craft.rcat_none');
  const amounts = r.outputs.filter((o) => o.amount && o.amount > 1);
  // ЗАГОЛОВОК КАРТОЧКИ — ОН ЖЕ РЕЗУЛЬТАТ (цель 2026-11-28): отдельного поля «Результат» нет,
  // оно повторяло заголовок. Второй строкой печатается только то, чего в заголовке нет: имя
  // предмета-выхода (когда рецепт подписан иначе) и подпись другой локали (§21b).
  const outName = out ? craftItemName(out) : '';
  const alt = out && out.name && out.nameRu && out.nameRu !== out.name ? (state.lang === 'ru' ? out.name : out.nameRu) : '';
  const sub = [outName && outName !== named ? outName : '', alt].filter(Boolean).join(' · ');
  return `<h3 class="craft-card-name${fallback ? ' craft-id-fallback' : ''}"${fallback ? ` title="${esc(t('craft.name_fallback_hint'))}"` : ''}>${out ? _craftIconMarkup(out) : ''}${esc(named)}</h3>
    ${sub ? `<div class="craft-card-sub muted small">${esc(sub)}</div>` : ''}
    <div class="craft-tags">
      <span class="craft-pill${r.station && craftUi.filter.station === r.station ? ' craft-pill-on' : ''}">${esc(r.station ? craftLabel('stations', r.station) : t('craft.station_none'))}</span>
      ${hasKind ? `<span class="craft-pill">${esc(kindName)}</span>` : ''}${hasKind && catName === kindName ? '' : `<span class="craft-pill" title="${esc(_craftCatHint(r.category))}">${esc(catName)}</span>`}
      ${amounts.length ? `<span class="craft-pill" title="${esc(t('craft.out_amount_hint'))}">${esc(t('craft.out_amount', { n: amounts[0].amount }))}</span>` : ''}
      ${fallback ? `<span class="craft-pill craft-pill-warn" title="${esc(t('craft.name_fallback_hint'))}">${esc(t('craft.name_fallback'))}</span>` : ''}
      ${r.autoLevel ? `<span class="craft-pill" title="${esc(t('craft.auto_hint'))}">${esc(t('craft.auto'))}</span>` : ''}
      ${r.learn ? `<span class="craft-pill" title="${esc(craftLearnText(r.learn))}">${esc(t('craft.learn_short'))}</span>` : ''}
    </div>
    ${boost ? `<div class="craft-io"><span class="craft-io-name">${esc(t('craft.boost'))}: <code>${esc(boost)}</code></span></div>` : ''}
    ${!out && !boost ? `<p class="muted small">${esc(t('craft.outputs_none'))}</p>` : ''}
    ${_craftUsesButton(out)}
    <h4 class="craft-h">${esc(t('craft.inputs'))}</h4>
    ${_craftIoGroups(r.inputs).map(_craftIoLine).join('')}
    <details class="craft-tech"><summary>${esc(t('craft.technical'))}</summary>
      <div class="muted small">${esc(t('craft.recipe_id'))}: <code>${esc(r.id)}</code>${out ? `<br>${esc(t('craft.item_id'))}: <code>${esc(out.id)}</code>` : ''}${boost ? `<br>${esc(t('craft.boost_id'))}: <code>${esc(boost)}</code>` : ''}</div>
      <div class="muted small">${esc(t('craft.tech_hint'))}</div>
    </details>`;
}
function renderCraftDetail() {
  const box = $('#craftDetail');
  if (!box) return;
  box.innerHTML = craftUi.sel ? craftCardHtml(craftUi.sel) : `<p class="muted">${esc(t('craft.detail_empty'))}</p>`;
}

// --------------------------------------------------------------- предметы в поисковой строке
// Подбор предмета — часть поиска, а не отдельный фильтр (цель 2026-11-28): ввели буквы →
// подсказки предметов, выбрали → токен-грань «Предмет: имя ✕» под полем. Строка при этом
// продолжает работать как обычный полнотекстовый поиск по рецептам, а токен уточняет её:
// рецепт обязан использовать ВСЕ выбранные предметы (AND), поэтому кнопка карточки и
// подсказки считают одно и то же число (craftAfterToken, §29).
function _craftItemHay(it) {
  if (it._sugHay && it._sugLang === state.lang) return it._sugHay;
  it._sugHay = [it.id, it.name || '', it.nameRu || ''].filter(Boolean).join(' § ').toLowerCase();
  it._sugLang = state.lang;
  return it._sugHay;
}
function craftSuggest(q) {
  const low = String(q || '').trim().toLowerCase();
  // порог — ДВЕ БУКВЫ, а не два слова: «кость» — уже осмысленный запрос, а на пустой строке
  // список из двух тысяч предметов был бы стеной (§25: поповер показывают, когда в нём есть смысл)
  if (low.length < 2) return [];
  const toks = low.split(/\s+/).filter(Boolean);
  const rank = (it) => {
    const n = craftItemName(it).toLowerCase();
    return toks.every((tk) => n.startsWith(tk)) ? 0 : 1;
  };
  const hits = [];
  for (const it of CRAFT.items) if (toks.every((tk) => _craftItemHay(it).includes(tk))) hits.push(it);
  hits.sort((a, b) => (rank(a) - rank(b)) || craftItemName(a).localeCompare(craftItemName(b), 'ru'));
  return hits.slice(0, CRAFT_SUG_LIMIT);
}
function renderCraftSuggest(list) {
  const box = $('#craftSuggest'), inp = $('#craftSearch');
  if (!box || !inp || !inp.setAttribute) return;
  craftUi.sug = list || [];
  if (craftUi.sugIdx >= craftUi.sug.length) craftUi.sugIdx = -1;
  const open = craftUi.sug.length > 0;
  box.hidden = !open;
  inp.setAttribute('aria-expanded', open ? 'true' : 'false');
  inp.setAttribute('aria-activedescendant', craftUi.sugIdx >= 0 ? 'craftSug' + craftUi.sugIdx : '');
  box.innerHTML = open ? craftUi.sug.map((it, i) => `<button type="button" class="craft-sug" role="option" id="craftSug${i}" data-csug="${esc(it.id)}" aria-selected="${i === craftUi.sugIdx}">
      <span>${_craftIconMarkup(it)}</span>
      <span class="craft-sug-name" title="${esc(craftItemName(it))}">${esc(craftItemName(it))} <span class="muted small">${esc(craftKindName(it.kind))}</span></span>
      <span class="craft-sug-n">${craftAfterToken(it.id)}</span></button>`).join('') : '';
}
// Токен предмета: добавление обратимо (тот же предмет повторным выбором снимается), тост не
// нужен — грань видна пилюлей под полем и снимается её ✕ (§22: действие не прячем там, где
// состояние видно).
function craftToggleItem(id) {
  if (craftUi.filter.items.indexOf(id) < 0) craftUi.filter.items.push(id);
  else craftUi.filter.items = craftUi.filter.items.filter((x) => x !== id);
  craftUi.sugIdx = -1;
  const inp = $('#craftSearch');
  if (inp && inp.value) { inp.value = ''; craftUi.filter.q = ''; }
  renderCraftSuggest([]);
  renderCraftDb();
}
// --------------------------------------------------------------- рендер списка
// Рендер только при открытом слое: карточки ссылаются на спрайт иконок (assets/icons/craft.png,
// 3.4 МБ), а background-image браузер скачивает лишь для отрисованного элемента. Пока «Крафт»
// не открывали — ни 798 строк в DOM, ни листа иконок: первый экран не тяжелеет (spec §8).
function renderCraftDb() {
  // Доступное имя поля поиска: placeholder подписью не является (§27, SC 3.3.2), а имя должно
  // переключаться и на EN, когда слой закрыт, поэтому задаётся кодом, а не разметкой.
  const search = $('#craftSearch');
  if (search && search.setAttribute) search.setAttribute('aria-label', t('craft.search_label'));
  if (!craftUi.open) return;
  const list = $('#craftList');
  if (!list) return;
  rebuildCraftSelects();
  const head = $('#craftHead');
  if (head) head.innerHTML = _craftHead();
  const rows = craftSorted(craftFiltered());
  // Пустой список из-за незагруженного среза — отдельная честная подпись: молча пустая
  // секция выглядела бы как «нет рецептов», хотя данные просто не пришли.
  list.innerHTML = CRAFT.recipes.length === 0
    ? `<div class="craft-empty muted" style="padding:16px">${esc(t('craft.data_missing'))}</div>`
    : rows.length
      ? rows.map(_craftRow).join('')
      : `<div class="craft-empty muted" style="padding:16px">${esc(t('craft.empty'))}</div>`;
  const cnt = $('#craftCount');
  if (cnt) cnt.textContent = `${rows.length} / ${CRAFT.recipes.length}`;
  const chips = $('#craftChips');
  if (chips) {
    const items = [];
    if (craftUi.filter.cat) items.push(['cat', t('craft.chip_cat') + ': ' + craftRcatName(craftUi.filter.cat === CRAFT_NO_CAT ? null : craftUi.filter.cat)]);
    if (craftUi.filter.kind) items.push(['kind', t('craft.chip_kind') + ': ' + craftKindName(craftUi.filter.kind)]);
    if (craftUi.filter.station) items.push(['station', t('craft.chip_station') + ': ' + craftLabel('stations', craftUi.filter.station)]);
    if (craftUi.filter.ing) items.push(['ing', t('craft.chip_ing') + ': ' + craftLabel('categories', craftUi.filter.ing)]);
    for (const id of craftUi.filter.items) items.push(['item:' + id, t('craft.chip_item') + ': ' + craftItemName(craftItem(id) || { id })]);
    if (craftUi.filter.chain) items.push(['chain', t('craft.chip_chain')]);
    if (craftUi.filter.q) items.push(['q', '"' + craftUi.filter.q + '"']);
    chips.innerHTML = items.map(([k, label]) =>
      `<button class="craft-chip is-on" type="button" data-cdrop="${k}" aria-pressed="true" title="${esc(t('craft.chip_drop'))}">${esc(label)} ✕</button>`).join('') +
      (items.length ? `<button class="btn ghost small-btn" type="button" data-cact="reset">${esc(t('craft.filter_reset'))}</button>` : '');
  }
  renderCraftDetail();
}

// --------------------------------------------------------------- состояние фильтра
function readCraftFilters() {
  const f = craftUi.filter;
  const v = (id, key) => { const el = $(id); if (el && el.value != null) f[key] = el.value; };
  v('#craftCatSel', 'cat'); v('#craftKindSel', 'kind'); v('#craftStationSel', 'station'); v('#craftIngSel', 'ing');
  const q = $('#craftSearch'); if (q && q.value != null) f.q = q.value;
  const chk = $('#craftChain'); if (chk) f.chain = !!chk.checked;
}
function craftReset() {
  craftUi.filter = { q: '', cat: '', kind: '', station: '', ing: '', chain: false };
  craftUi.filter.items = [];
  craftUi.sugIdx = -1;
  const q = $('#craftSearch'); if (q) q.value = '';
  renderCraftSuggest([]);
  // тост с «Снять» не имеет права переживать снятой грани (§22)
  if (typeof hideToast === 'function') hideToast();
  renderCraftDb();
}
// Пилюля-грань: клик ставит фильтр, повторный клик снимает (снять обратимо и видно в пилюле).
function craftPick(group, value) {
  const f = craftUi.filter;
  f[group] = f[group] === value ? '' : value;
  if (!f[group] && typeof hideToast === 'function') hideToast();
  if (group === 'cat') { const sel = $('#craftCatSel'); if (sel) sel.value = f.cat; }
  if (group === 'kind') { const sel = $('#craftKindSel'); if (sel) sel.value = f.kind; }
  renderCraftDb();
}
// На телефоне карточка лежит под списком (мобильный слой — вертикальный стек), поэтому выбор
// строки обязан показать карточку (§7). Прокрутка мгновенная: плавная по 45 000 px списка — полёт.
function craftRevealCard() {
  if (!(window.matchMedia && window.matchMedia('(max-width: 740px)').matches)) return;
  const d = document.querySelector('#craftDetail');
  if (d && d.scrollIntoView) d.scrollIntoView({ behavior: 'auto', block: 'start' });
}

// --------------------------------------------------------------- слой (по образцу #planDrawer)
function setCraftOpen(open) {
  craftUi.open = !!open;
  const b = document.body;
  if (b && b.classList) b.classList.toggle('craft-open', craftUi.open);
  const d = document.querySelector('#craftDrawer');
  if (d && d.setAttribute) d.setAttribute('aria-hidden', craftUi.open ? 'false' : 'true');
  const btn = document.querySelector('#craftBtn');
  if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', craftUi.open ? 'true' : 'false');
  // поверхности не накладываются (тот же инвариант, что у «Плана»): крафт закрывает базу
  if (craftUi.open) {
    if (b && b.classList && b.classList.contains('items-open') && typeof setDrawerPane === 'function') setDrawerPane(drawerPane, false);
    if (!craftUi.sel && CRAFT.recipes.length) craftUi.sel = craftFiltered()[0] ? craftFiltered()[0].id : CRAFT.recipes[0].id;
    renderCraftDb();
    const s = $('#craftSearch');
    if (s && s.focus) s.focus({ preventScroll: true });
  } else if (btn && btn.focus) btn.focus({ preventScroll: true });
}

// --------------------------------------------------------------- события
// Значение атрибута по клику: живой DOM даёт целью вложенный <span>, а не контрол, поэтому свой
// обход — сначала собственный атрибут цели, потом ближайший родитель с нужным атрибутом.
function _craftAttr(el, key, sel) {
  if (el.dataset && el.dataset[key]) return el.dataset[key];
  const up = el.closest ? el.closest(sel) : null;
  return (up && up.dataset && up.dataset[key]) || '';
}

function initCraftDbEvents() {
  const on = (id, ev, fn) => { const el = $(id); if (el && el.addEventListener) el.addEventListener(ev, fn); };
  const btn = document.querySelector('#craftBtn');
  if (btn && btn.addEventListener) btn.addEventListener('click', () => setCraftOpen(!craftUi.open));
  on('#craftClose', 'click', () => setCraftOpen(false));
  on('#craftGrab', 'click', () => setCraftOpen(false));
  on('#craftSearch', 'input', () => {
    readCraftFilters(); craftUi.sugIdx = -1;
    renderCraftSuggest(craftSuggest(craftUi.filter.q));
    renderCraftDb();
  });
  // навигация по подсказкам (APG Combobox): стрелки, Enter — выбор, Esc — сначала закрыть список
  on('#craftSearch', 'keydown', (e) => {
    const k = e.key;
    if (k === 'Escape' && craftUi.sug.length) { renderCraftSuggest([]); craftUi.sugIdx = -1; if (e.stopPropagation) e.stopPropagation(); return; }
    if (!craftUi.sug.length) return;
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      const n = craftUi.sug.length;
      craftUi.sugIdx = k === 'ArrowDown' ? (craftUi.sugIdx + 1) % n : (craftUi.sugIdx - 1 + n) % n;
      renderCraftSuggest(craftUi.sug);
    } else if (k === 'Enter' && craftUi.sugIdx >= 0) {
      craftToggleItem(craftUi.sug[craftUi.sugIdx].id);
    } else if (k === 'Home' || k === 'End') {
      craftUi.sugIdx = k === 'Home' ? 0 : craftUi.sug.length - 1;
      renderCraftSuggest(craftUi.sug);
    } else return;
    if (e.preventDefault) e.preventDefault();
  });
  for (const id of ['#craftCatSel', '#craftKindSel', '#craftStationSel', '#craftIngSel']) on(id, 'change', () => { readCraftFilters(); renderCraftDb(); });
  on('#craftChain', 'change', () => { readCraftFilters(); renderCraftDb(); });
  const wire = (id, ev, handler) => {
    const el = $(id);
    // preventDefault-guarded: синтетическое событие (QA, программный dispatch) может его не иметь
    if (el && el.addEventListener) el.addEventListener(ev, (e) => { const hit = handler(e); if (hit && e.preventDefault) e.preventDefault(); });
  };
  // клик по пилюле-чипу и «Сброс» (шим не умеет closest, поэтому свой обход по dataset)
  wire('#craftChips', 'click', (e) => {
    const el = e.target;
    if (el && el.dataset && el.dataset.cdrop) {
      const k = el.dataset.cdrop;
      if (k.indexOf('item:') === 0) { craftToggleItem(k.slice(5)); return true; }
      if (k === 'q') { const s = $('#craftSearch'); if (s) s.value = ''; }
      craftUi.filter[k] = k === 'chain' ? false : '';
      // грань снята пилюлей — тост с «Снять» больше не о чём (§22: действие не переживает состояние)
      if (typeof hideToast === 'function') hideToast();
      renderCraftDb(); return true;
    }
    if (el && el.dataset && el.dataset.cact === 'reset') { craftReset(); return true; }
    return false;
  });
  wire('#craftHead', 'click', (e) => { const k = e.target && e.target.dataset ? e.target.dataset.csort : ''; if (k) { toggleCraftSort(k); return true; } return false; });
  wire('#craftList', 'click', (e) => { const id = e.target && e.target.closest ? (e.target.closest('[data-craft]') || {}).dataset : null; const v = id && id.craft; if (v) { craftUi.sel = v; renderCraftDb(); craftRevealCard(); return true; } return false; });
  // карточка: переход по «где используется» (кнопки с data-craft) и раскрытие лимита переходов.
  // Целью клика может быть вложенный span — атрибут ищем по ближайшему родителю (§29).
  wire('#craftDetail', 'click', (e) => {
    const el = e.target || {};
    // у отказа (aria-disabled) атрибута действия нет — обработчик до него не доходит
    const item = _craftAttr(el, 'citem', '[data-citem]');
    if (item) { craftToggleItem(item); craftRevealCard(); return true; }
    const src = el.closest ? el.closest('[data-craft]') : null;
    if (src && src.dataset.craft) { craftUi.sel = src.dataset.craft; renderCraftDb(); craftRevealCard(); return true; }
    return false;
  });
  wire('#craftSuggest', 'click', (e) => {
    const el = e.target || {};
    const id = _craftAttr(el, 'csug', '[data-csug]');
    if (id) { craftToggleItem(id); return true; }
    return false;
  });
  // клик мимо поля закрывает подсказки (APG: список исчезает по клику вне)
  if (document.addEventListener) document.addEventListener('click', (e) => {
    const box = $('#craftSuggest');
    if (!box || box.hidden) return;
    const el = (e && e.target) || {};
    const inside = el.closest ? el.closest('.craft-search') : null;
    if (!inside) { craftUi.sugIdx = -1; renderCraftSuggest([]); }
  });
  if (document.addEventListener) document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && craftUi.open) { e.preventDefault(); setCraftOpen(false); }
  });
}
