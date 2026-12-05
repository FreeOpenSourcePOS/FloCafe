// The customer ordering page. It talks only to /api/v1 on its own domain and holds no secrets.
// Prices and totals shown come from the store's menu and from /api/v1/quote, never from this script.
(() => {
  'use strict';

  const LANGUAGES = [
    'ar',
    'bn',
    'de',
    'en',
    'es',
    'fa',
    'fil',
    'fr',
    'ha',
    'hi',
    'id',
    'it',
    'ja',
    'jv',
    'ko',
    'mr',
    'ne',
    'nl',
    'pa',
    'pt',
    'ru',
    'sq',
    'sw',
    'ta',
    'te',
    'th',
    'tr',
    'uk',
    'ur',
    'vi',
    'zh',
    'zh-tw',
  ];
  const RTL = ['ar', 'fa', 'ur'];
  const STEPS = ['received', 'accepted', 'preparing', 'ready', 'completed'];
  const ENDED = ['completed', 'rejected', 'expired', 'cancelled'];
  const app = document.getElementById('app');

  /** @type {Record<string,string>} */
  let strings = {};
  let english = {};
  let language = 'en';
  let menu = null;
  let table = null;
  let token = '';
  let cart = {
    ref: '',
    uncertain: false,
    lines: [],
    note: '',
    name: '',
    phone: '',
    payment: 'pay_later',
  };
  let quote = null;
  let quoteTimer = 0;
  let quoteSeq = 0;
  let routeSeq = 0;
  let query = '';
  let category = '';
  let timer = 0;

  const t = (key, vars) => {
    let text = strings[key] ?? english[key] ?? key;
    for (const name in vars || {}) text = text.replace(`{${name}}`, String(vars[name]));
    return text;
  };

  const h = (tag, props, ...kids) => {
    const node = document.createElement(tag);
    for (const name in props || {}) {
      const value = props[name];
      if (value === undefined || value === null || value === false) continue;
      if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
      else if (name === 'class') node.className = value;
      else if (name === 'value') node.value = value;
      else node.setAttribute(name, value === true ? '' : String(value));
    }
    for (const kid of kids.flat()) {
      if (kid === undefined || kid === null || kid === false) continue;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return node;
  };

  /** Replaces a node's children, leaving out the false and empty values a condition leaves behind. */
  const put = (parent, ...kids) =>
    parent.replaceChildren(
      ...kids
        .flat()
        .filter((kid) => kid !== false && kid !== null && kid !== undefined && kid !== ''),
    );

  const setDisabled = (node, disabled) => {
    node.disabled = Boolean(disabled);
    if (disabled) node.setAttribute('disabled', '');
    else node.removeAttribute('disabled');
  };
  const setHidden = (node, hidden) => {
    node.hidden = Boolean(hidden);
    if (hidden) node.setAttribute('hidden', '');
    else node.removeAttribute('hidden');
  };

  const getLocal = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const setLocal = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private mode: storage unavailable */
    }
  };
  const getSession = (key) => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const setSession = (key, value) => {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      /* private mode: storage unavailable */
    }
  };
  const read = (key, fallback) => {
    try {
      return JSON.parse(getLocal(key) || '') ?? fallback;
    } catch {
      return fallback;
    }
  };
  const write = (key, value) => setLocal(key, JSON.stringify(value));

  async function call(method, path, body) {
    try {
      const response = await fetch(path, {
        method,
        credentials: 'omit',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json().catch(() => ({}));
      return { ok: response.ok, status: response.status, data };
    } catch {
      return { ok: false, status: 0, data: {} };
    }
  }

  const ERRORS = {
    ordering_paused: 'paused',
    ordering_unavailable: 'paused',
    paused: 'paused',
    closed: 'paused',
    pos_offline: 'offline',
    pos_timeout: 'offline',
    offline: 'offline',
    menu_unavailable: 'offline',
    menu_only: 'menu_only',
    table_busy: 'busy',
    inbox_full: 'busy',
    slow_down: 'busy',
    rate_limited: 'busy',
    product_unavailable: 'item',
    addon_unavailable: 'item',
    invalid_items: 'item',
    contact_required: 'contact',
    unknown_code: 'code',
    table_unavailable: 'code',
    unknown_order: 'order',
    invalid_reference: 'reference',
    reference_in_use: 'reference_used',
    reference_already_sent: 'payment_closed',
    payment_not_open: 'payment_closed',
    pay_now_unavailable: 'payment_closed',
    invalid_payment_method: 'payment_closed',
    assist_unavailable: 'assist',
  };
  const errorKey = (code) => `err.${ERRORS[code] || 'generic'}`;
  const errorText = (result) => {
    if (result.status === 0) return t('err.network');
    return t(errorKey(result.data && result.data.error && result.data.error.code));
  };

  // ── Language ───────────────────────────────────────────────────────────────

  function match(tag) {
    const lower = String(tag || '').toLowerCase();
    if (/^zh-(tw|hk|mo|hant)/.test(lower)) return 'zh-tw';
    if (lower === 'tl' || lower.startsWith('tl-')) return 'fil';
    if (LANGUAGES.includes(lower)) return lower;
    const base = lower.split('-')[0];
    return LANGUAGES.includes(base) ? base : null;
  }

  async function loadStrings(code) {
    const get = async (name) => {
      const response = await fetch(`/assets/i18n/${name}.json`, { credentials: 'omit' });
      return response.ok ? response.json() : {};
    };
    english = await get('en').catch(() => ({}));
    strings = code === 'en' ? english : await get(code).catch(() => ({}));
    language = code;
    document.documentElement.lang = code;
    document.documentElement.dir = RTL.includes(code) ? 'rtl' : 'ltr';
  }

  function chooseLanguage(storeLanguage) {
    const saved = match(getLocal('flo:lang'));
    if (saved) return saved;
    for (const tag of navigator.languages || [navigator.language]) {
      const found = match(tag);
      if (found) return found;
    }
    return match(storeLanguage) || 'en';
  }

  // ── Money ──────────────────────────────────────────────────────────────────

  function money(amount) {
    const { currency, fraction_digits: digits } = menu.store;
    try {
      return new Intl.NumberFormat(language, {
        style: 'currency',
        currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(amount);
    } catch {
      return `${Number(amount).toFixed(digits)} ${currency}`;
    }
  }

  // ── Cart ───────────────────────────────────────────────────────────────────

  const cartKey = () => `flo:cart:${token || 'browse'}`;
  const newRef = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  };
  const saveCart = () => write(cartKey(), cart);
  const count = () => cart.lines.reduce((sum, line) => sum + line.quantity, 0);
  const orderable = () => Boolean(table && !table.closed);
  const locked = () => Boolean(cart.uncertain);

  const products = () => new Map(menu.products.map((p) => [p.id, p]));
  const groups = () => new Map(menu.addon_groups.map((g) => [g.id, g]));

  function lineTitle(line) {
    const product = products().get(line.product_id);
    if (!product) return t('itemGone');
    const variant = product.variants.find((v) => v.id === line.variant_id);
    return variant ? `${product.name} (${variant.name})` : product.name;
  }

  function lineAddons(line) {
    const known = new Map();
    for (const group of menu.addon_groups)
      for (const addon of group.addons) known.set(addon.id, addon);
    return line.addons
      .map((a) => `${a.quantity > 1 ? `${a.quantity}× ` : ''}${known.get(a.id)?.name ?? ''}`)
      .filter(Boolean)
      .join(', ');
  }

  function cancelQuote() {
    clearTimeout(quoteTimer);
    quoteSeq += 1;
    quote = null;
  }

  function scheduleQuote() {
    cancelQuote();
    if (!cart.lines.length || !orderable()) return refreshCart();
    const seq = quoteSeq;
    quoteTimer = setTimeout(async () => {
      const result = await call('POST', '/api/v1/quote', { token, items: itemsPayload() });
      if (seq !== quoteSeq) return;
      quote = result.ok ? result.data : { error: errorText(result) };
      refreshCart();
    }, 350);
    refreshCart();
  }

  const itemsPayload = () =>
    cart.lines.map((line) => ({
      product_id: line.product_id,
      variant_id: line.variant_id || null,
      quantity: line.quantity,
      special_instructions: line.note || null,
      addons: line.addons.map((a) => ({ id: a.id, quantity: a.quantity })),
    }));

  // ── Views ──────────────────────────────────────────────────────────────────

  function languagePicker() {
    const names = new Intl.DisplayNames([language], { type: 'language' });
    const select = h(
      'select',
      {
        'aria-label': t('language'),
        onchange: async (event) => {
          setLocal('flo:lang', event.target.value);
          await loadStrings(event.target.value);
          route();
        },
      },
      LANGUAGES.map((code) => {
        let label = code;
        try {
          label = names.of(code) || code;
        } catch {
          /* unsupported tag */
        }
        return h('option', { value: code, selected: code === language }, label);
      }),
    );
    return select;
  }

  function closedNotice() {
    if (!table) return null;
    if (table.closed)
      return h('p', { class: 'notice warn', role: 'status' }, t(errorKey(table.closed)));
    return null;
  }

  function header() {
    const where =
      table && table.kind === 'table'
        ? t('table', { name: table.label })
        : table && table.kind === 'counter'
          ? t('counter')
          : null;
    return h(
      'header',
      { class: 'head' },
      h('h1', {}, menu.store.name || t('menu')),
      where && h('span', { class: 'badge' }, where),
      h('div', {}, languagePicker()),
    );
  }

  function menuView() {
    document.title = menu.store.name || t('menu');
    const root = h('div', { class: 'wrap' }, header(), closedNotice());
    if (table && (table.call_waiter || table.request_bill)) {
      const assistMsg = h('p', {
        class: 'notice',
        id: 'menuassistmsg',
        hidden: true,
        role: 'status',
      });
      const say = (message) => {
        assistMsg.textContent = message;
        setHidden(assistMsg, false);
      };
      root.append(
        h(
          'div',
          { class: 'actions' },
          table.call_waiter &&
            h(
              'button',
              { type: 'button', class: 'btn', onclick: () => tableAssist('call_waiter', say) },
              t('callWaiter'),
            ),
          table.request_bill &&
            h(
              'button',
              { type: 'button', class: 'btn', onclick: () => tableAssist('request_bill', say) },
              t('requestBill'),
            ),
        ),
        assistMsg,
      );
    }
    if (!table && token === '' && menu.store.ordering.mode !== 'menu_only') {
      root.append(h('p', { class: 'notice' }, t('scanToOrder')));
    }
    const search = h('input', {
      type: 'search',
      value: query,
      placeholder: t('search'),
      'aria-label': t('search'),
      oninput: (event) => {
        query = event.target.value;
        renderList();
      },
    });
    const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': t('categories') });
    const list = h('div', {});
    root.append(h('div', { class: 'tools' }, search, tabs), list);

    const names = new Map(menu.categories.map((c) => [c.id, c]));
    const label = (c) =>
      c.parent_id && names.get(c.parent_id) ? `${names.get(c.parent_id).name} · ${c.name}` : c.name;

    function renderList() {
      tabs.replaceChildren(
        ...[{ id: '', name: t('all') }, ...menu.categories].map((c) =>
          h(
            'button',
            {
              type: 'button',
              'aria-pressed': String(category === c.id),
              onclick: () => {
                category = c.id;
                renderList();
              },
            },
            c.id ? label(c) : c.name,
          ),
        ),
      );
      const needle = query.trim().toLowerCase();
      const shown = menu.products.filter(
        (p) =>
          (!category || p.category_id === category) &&
          (!needle || `${p.name} ${p.description || ''}`.toLowerCase().includes(needle)),
      );
      const out = [];
      const order = [...menu.categories.map((c) => c.id), null];
      for (const id of order) {
        const items = shown.filter(
          (p) => (p.category_id && names.has(p.category_id) ? p.category_id : null) === id,
        );
        if (!items.length) continue;
        out.push(h('h2', { class: 'cat' }, id ? label(names.get(id)) : t('other')));
        for (const product of items) out.push(productCard(product));
      }
      list.replaceChildren(...(out.length ? out : [h('p', { class: 'notice' }, t('noResults'))]));
    }
    renderList();
    app.replaceChildren(root);
    root.append(cartBar());
  }

  function priceOf(product) {
    const live = product.variants.filter((v) => v.available);
    if (!live.length) return money(product.price);
    const lowest = Math.min(...live.map((v) => v.price));
    return live.length > 1 ? t('from', { price: money(lowest) }) : money(lowest);
  }

  function productCard(product) {
    const usable =
      product.available && (!product.variants.length || product.variants.some((v) => v.available));
    const open = () => {
      if (locked()) return;
      productDialog(product);
    };
    return h(
      'button',
      {
        type: 'button',
        class: 'item',
        'data-usable': usable ? '1' : '0',
        disabled: !usable || !orderable() || locked() ? true : null,
        onclick: open,
      },
      product.has_image &&
        h('img', {
          src: `/api/v1/images/${encodeURIComponent(product.id)}?v=${product.image_version}`,
          alt: '',
          loading: 'lazy',
          width: 84,
          height: 84,
        }),
      h(
        'span',
        { class: 'body' },
        h('div', { class: 'name' }, product.name),
        product.description && h('div', { class: 'desc' }, product.description),
        h(
          'div',
          {},
          [...product.dietary_tags, ...product.tags]
            .slice(0, 4)
            .map((x) => h('span', { class: 'tag' }, x)),
        ),
        h('div', { class: 'price' }, usable ? priceOf(product) : t('soldOut')),
      ),
    );
  }

  function cartBar() {
    if (!table || (!orderable() && !locked())) return h('span', { id: 'cartbar' });
    const bar = h(
      'div',
      { class: 'bar', id: 'cartbar' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn primary',
          disabled: count() ? null : true,
          onclick: cartDialog,
        },
        count() ? t('viewOrder', { count: count() }) : t('emptyCart'),
      ),
    );
    return bar;
  }

  function refreshMenuLocks() {
    if (!app.querySelectorAll) return;
    for (const button of app.querySelectorAll('.item')) {
      const usable = button.getAttribute('data-usable') === '1';
      setDisabled(button, !usable || !orderable() || locked());
    }
  }

  function unlockCart(body) {
    cart.uncertain = false;
    cart.ref = '';
    saveCart();
    refreshMenuLocks();
    if (!quote || quote.error) scheduleQuote();
    else fillCart(body);
  }

  function refreshCart() {
    const bar = document.getElementById('cartbar');
    if (bar) bar.replaceWith(cartBar());
    const open = document.getElementById('cartdlg');
    if (open) fillCart(open.querySelector('.dlg'));
  }

  function dialog(id, build) {
    document.getElementById(id)?.remove();
    const body = h('div', { class: 'dlg' });
    const node = h('dialog', { id, 'aria-labelledby': `${id}-title` }, body);
    node.addEventListener('close', () => node.remove());
    document.body.append(node);
    build(body, node);
    node.showModal();
    return node;
  }

  function productDialog(product) {
    const allGroups = groups();
    const available = product.variants.filter((v) => v.available);
    let variantId = available.length === 1 ? available[0].id : product.variants.length ? '' : null;
    let quantity = 1;
    const picked = new Map();
    let note = '';
    dialog('productdlg', (body, node) => {
      const activeGroups = [];
      const addonSteppers = [];
      const sections = [];
      if (product.variants.length) {
        sections.push(
          h(
            'fieldset',
            {},
            h('legend', {}, t('size'), ' ', h('small', {}, t('required'))),
            product.variants.map((v) =>
              h(
                'label',
                { class: 'opt' },
                h('input', {
                  type: 'radio',
                  name: 'variant',
                  checked: variantId === v.id ? true : null,
                  disabled: v.available ? null : true,
                  onchange: () => {
                    variantId = v.id;
                    sync();
                  },
                }),
                h('span', { class: 'grow' }, v.name, v.available ? '' : ` — ${t('soldOut')}`),
                h('span', {}, money(v.price)),
              ),
            ),
          ),
        );
      }
      for (const id of product.addon_group_ids) {
        const group = allGroups.get(id);
        if (!group || !group.addons.length) continue;
        const min = group.required ? Math.max(1, group.min_selection) : group.min_selection;
        const max = group.max_selection;
        activeGroups.push({ group, min, max });
        const single = max === 1 && !group.allow_multiple_quantities;
        sections.push(
          h(
            'fieldset',
            {},
            h(
              'legend',
              {},
              group.name,
              ' ',
              h(
                'small',
                {},
                min > 0 ? t('required') : t('optional'),
                max ? ` · ${t('upTo', { count: max })}` : '',
              ),
            ),
            group.addons.map((addon) => {
              if (group.allow_multiple_quantities) {
                const qtyOut = h('output', { 'aria-live': 'polite' }, '0');
                const lessBtn = h(
                  'button',
                  {
                    type: 'button',
                    'aria-label': `${t('less')} ${addon.name}`,
                    onclick: () => {
                      const current = picked.get(addon.id) || 0;
                      if (current <= 1) picked.delete(addon.id);
                      else picked.set(addon.id, current - 1);
                      sync();
                    },
                  },
                  '−',
                );
                const moreBtn = h(
                  'button',
                  {
                    type: 'button',
                    'aria-label': `${t('more')} ${addon.name}`,
                    onclick: () => {
                      const current = picked.get(addon.id) || 0;
                      const chosen = group.addons.reduce(
                        (sum, a) => sum + (picked.get(a.id) || 0),
                        0,
                      );
                      if (current >= 99 || (max !== null && chosen >= max)) return;
                      if (addon.max_quantity != null && current >= addon.max_quantity) return;
                      picked.set(addon.id, current + 1);
                      sync();
                    },
                  },
                  '+',
                );
                addonSteppers.push({ group, addon, max, qtyOut, lessBtn, moreBtn });
                return h(
                  'div',
                  { class: 'opt' },
                  h(
                    'span',
                    { class: 'grow' },
                    addon.name,
                    addon.available ? '' : ` — ${t('soldOut')}`,
                  ),
                  addon.price ? h('span', {}, `+${money(addon.price)}`) : null,
                  h('span', { class: 'stepper' }, lessBtn, qtyOut, moreBtn),
                );
              }
              return h(
                'label',
                { class: 'opt' },
                h('input', {
                  type: single ? 'radio' : 'checkbox',
                  name: single ? `g-${group.id}` : null,
                  checked: picked.get(addon.id) ? true : null,
                  disabled: addon.available ? null : true,
                  onchange: (event) => {
                    if (single) for (const other of group.addons) picked.delete(other.id);
                    if (event.target.checked) picked.set(addon.id, 1);
                    else picked.delete(addon.id);
                    sync();
                  },
                }),
                h(
                  'span',
                  { class: 'grow' },
                  addon.name,
                  addon.available ? '' : ` — ${t('soldOut')}`,
                ),
                addon.price ? h('span', {}, `+${money(addon.price)}`) : null,
              );
            }),
          ),
        );
      }
      const qtyOut = h('output', { 'aria-live': 'polite' }, quantity);
      const qtyLess = h(
        'button',
        {
          type: 'button',
          'aria-label': t('less'),
          onclick: () => {
            quantity = Math.max(1, quantity - 1);
            sync();
          },
        },
        '−',
      );
      const qtyMore = h(
        'button',
        {
          type: 'button',
          'aria-label': t('more'),
          onclick: () => {
            quantity = Math.min(99, quantity + 1);
            sync();
          },
        },
        '+',
      );
      const problemNotice = h('p', { class: 'notice warn', hidden: true, role: 'status' });
      const addBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn primary',
          onclick: () => {
            if (locked()) return;
            cart.lines.push({
              product_id: product.id,
              variant_id: variantId || null,
              quantity,
              note: note.trim(),
              addons: [...picked]
                .filter(([, amount]) => amount > 0)
                .map(([id, amount]) => ({ id, quantity: amount })),
            });
            cart.ref = '';
            saveCart();
            node.close();
            scheduleQuote();
          },
        },
        t('addToOrder'),
      );

      put(
        body,
        h('h2', { id: 'productdlg-title' }, product.name),
        product.description && h('p', { class: 'sub' }, product.description),
        ...sections,
        h(
          'label',
          { class: 'field' },
          h('span', {}, t('instructions')),
          h('textarea', {
            rows: 2,
            maxlength: 500,
            placeholder: t('instructionsHint'),
            value: note,
            oninput: (event) => {
              note = event.target.value;
            },
          }),
        ),
        h(
          'div',
          { class: 'row' },
          h('span', {}, t('quantity')),
          h('span', { class: 'stepper' }, qtyLess, qtyOut, qtyMore),
        ),
        problemNotice,
        h(
          'div',
          { class: 'actions' },
          addBtn,
          h('button', { type: 'button', class: 'btn', onclick: () => node.close() }, t('close')),
        ),
      );

      const sync = () => {
        const problems = [];
        if (variantId === '') problems.push(t('chooseSize'));
        const groupCounts = new Map();
        for (const { group, min, max } of activeGroups) {
          const chosen = group.addons.reduce((sum, a) => sum + (picked.get(a.id) || 0), 0);
          groupCounts.set(group.id, chosen);
          if (chosen < min) problems.push(t('chooseAtLeast', { count: min, name: group.name }));
          if (max !== null && chosen > max)
            problems.push(t('chooseAtMost', { count: max, name: group.name }));
        }
        for (const item of addonSteppers) {
          const qty = picked.get(item.addon.id) || 0;
          const chosen = groupCounts.get(item.group.id) || 0;
          item.qtyOut.textContent = String(qty);
          setDisabled(item.lessBtn, !item.addon.available || qty <= 0);
          const atAddonCap = item.addon.max_quantity != null && qty >= item.addon.max_quantity;
          const atGroupCap = item.max !== null && chosen >= item.max;
          setDisabled(item.moreBtn, !item.addon.available || qty >= 99 || atGroupCap || atAddonCap);
          if (atAddonCap)
            item.moreBtn.setAttribute(
              'title',
              t('addonMaximum', { count: item.addon.max_quantity }),
            );
          else if (atGroupCap) item.moreBtn.setAttribute('title', t('groupMaximum'));
          else item.moreBtn.removeAttribute('title');
        }
        qtyOut.textContent = String(quantity);
        setDisabled(qtyLess, quantity <= 1);
        setDisabled(qtyMore, quantity >= 99);
        problemNotice.textContent = problems[0] || '';
        setHidden(problemNotice, problems.length === 0);
        setDisabled(addBtn, problems.length > 0 || locked());
      };
      sync();
    });
  }

  function cartDialog() {
    dialog('cartdlg', (body) => {
      const asks = table || {};
      const linesBox = h('div', { id: 'cartlines' });
      const totalsBox = h('div', { id: 'carttotals' });
      const submitBtn = h(
        'button',
        {
          type: 'button',
          id: 'cartsubmit',
          class: 'btn primary',
          onclick: () => submit(body),
        },
        t('placeOrder'),
      );
      const onField = (key) => (event) => {
        if (locked()) {
          event.target.value = cart[key];
          return;
        }
        cart[key] = event.target.value;
        cart.ref = '';
        saveCart();
        clearError();
      };
      put(
        body,
        h('h2', { id: 'cartdlg-title' }, t('yourOrder')),
        linesBox,
        totalsBox,
        (asks.ask_name || asks.name_required) &&
          h(
            'label',
            { class: 'field' },
            h('span', {}, t('name'), asks.name_required ? '' : ` (${t('optional')})`),
            h('input', {
              name: 'name',
              maxlength: 80,
              autocomplete: 'name',
              value: cart.name,
              required: asks.name_required ? true : null,
              oninput: onField('name'),
            }),
          ),
        (asks.ask_phone || asks.phone_required) &&
          h(
            'label',
            { class: 'field' },
            h('span', {}, t('phone'), asks.phone_required ? '' : ` (${t('optional')})`),
            h('input', {
              name: 'phone',
              type: 'tel',
              maxlength: 30,
              autocomplete: 'tel',
              value: cart.phone,
              required: asks.phone_required ? true : null,
              oninput: onField('phone'),
            }),
          ),
        h(
          'label',
          { class: 'field' },
          h('span', {}, t('orderNote')),
          h('textarea', {
            name: 'note',
            rows: 2,
            maxlength: 500,
            value: cart.note,
            oninput: onField('note'),
          }),
        ),
        paymentChoice(onField),
        h('p', { class: 'sub' }, asks.pay_note || t('payLater')),
        h('p', { class: 'notice error', id: 'carterr', hidden: true, role: 'alert' }),
        h(
          'div',
          { class: 'actions' },
          submitBtn,
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onclick: () => document.getElementById('cartdlg')?.close(),
            },
            t('keepBrowsing'),
          ),
        ),
      );
      fillCart(body);
    });
  }

  function fillCart(body) {
    const linesBox = body.querySelector('#cartlines');
    const totalsBox = body.querySelector('#carttotals');
    const submitBtn = body.querySelector('#cartsubmit');
    if (!linesBox || !totalsBox || !submitBtn) return;
    const sending = body.dataset.sending === '1';
    const editsLocked = sending || locked();
    const lines = cart.lines.map((line, index) => {
      const priced = quote && quote.lines ? quote.lines[index] : null;
      return h(
        'div',
        { class: 'row' },
        h(
          'div',
          {},
          h('div', {}, `${line.quantity} × ${lineTitle(line)}`),
          h('div', { class: 'sub' }, [lineAddons(line), line.note].filter(Boolean).join(' · ')),
        ),
        h(
          'div',
          {},
          priced ? money(priced.line_total) : '…',
          ' ',
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              'aria-label': t('remove'),
              disabled: editsLocked ? true : null,
              onclick: () => {
                if (locked()) return;
                cart.lines.splice(index, 1);
                cart.ref = '';
                saveCart();
                clearError();
                if (!cart.lines.length) document.getElementById('cartdlg')?.close();
                scheduleQuote();
              },
            },
            '✕',
          ),
        ),
      );
    });
    const totals =
      quote && quote.total !== undefined
        ? h(
            'div',
            { class: 'totals' },
            h('div', {}, h('span', {}, t('subtotal')), h('span', {}, money(quote.subtotal))),
            quote.tax
              ? h('div', {}, h('span', {}, t('tax')), h('span', {}, money(quote.tax)))
              : null,
            h(
              'div',
              { class: 'grand' },
              h('span', {}, t('total')),
              h('span', {}, money(quote.total)),
            ),
          )
        : h('p', { class: 'sub' }, quote && quote.error ? quote.error : t('pricing'));
    put(linesBox, ...lines);
    put(totalsBox, totals);
    for (const fieldName of ['name', 'phone', 'note']) {
      const input = body.querySelector(`[name=${fieldName}]`);
      if (input) setDisabled(input, editsLocked);
    }
    setDisabled(
      submitBtn,
      sending || !cart.lines.length || (!locked() && (!orderable() || !quote || quote.error)),
    );
    submitBtn.textContent = sending ? t('sending') : t('placeOrder');
  }

  async function submit(body) {
    clearError();
    if (!locked()) {
      const field = (name) => body.querySelector(`[name=${name}]`)?.value.trim() ?? '';
      const nextName = field('name');
      const nextPhone = field('phone');
      const nextNote = field('note');
      if (nextName !== cart.name || nextPhone !== cart.phone || nextNote !== cart.note) {
        cart.ref = '';
      }
      cart.name = nextName;
      cart.phone = nextPhone;
      cart.note = nextNote;
    }
    if (
      !locked() &&
      ((table.name_required && !cart.name) || (table.phone_required && !cart.phone))
    ) {
      return showError(t('err.contact'));
    }
    if (!cart.ref) cart.ref = newRef();
    saveCart();
    body.dataset.sending = '1';
    fillCart(body);
    const chosen = offeredPayment(cart.payment);
    const manualId = chosen.startsWith('manual:') ? chosen.slice('manual:'.length) : null;
    const result = await call('POST', '/api/v1/orders', {
      token,
      client_ref: cart.ref,
      items: itemsPayload(),
      customer: { name: cart.name || null, phone: cart.phone || null },
      note: cart.note || null,
      payment_intent: manualId ? 'pay_now' : chosen,
      ...(manualId ? { manual_method_id: manualId } : {}),
    });
    body.dataset.sending = '0';
    if (!result.ok) {
      const code = result.data && result.data.error && result.data.error.code;
      const definitive =
        (result.status >= 400 && result.status < 500) ||
        (result.status === 503 && code === 'pos_offline');
      const unrecoverable =
        result.status === 400 ||
        (result.status === 409 &&
          [
            'client_ref_conflict',
            'product_unavailable',
            'addon_unavailable',
            'table_unavailable',
          ].includes(code));
      if (cart.uncertain && unrecoverable) {
        unlockCart(body);
      } else {
        if (definitive && !cart.uncertain) {
          cart.ref = '';
          saveCart();
        } else if (!definitive) {
          cart.uncertain = true;
          saveCart();
          refreshMenuLocks();
        }
        fillCart(body);
      }
      return showError(errorText(result));
    }
    const placed = result.data.order_token;
    setSession('flo:table', token);
    cancelQuote();
    cart = {
      ref: '',
      uncertain: false,
      lines: [],
      note: '',
      name: cart.name,
      phone: cart.phone,
      payment: 'pay_later',
    };
    saveCart();
    document.getElementById('cartdlg')?.close();
    if (
      typeof result.data.checkout_url === 'string' &&
      /^https:\/\//.test(result.data.checkout_url)
    ) {
      location.assign(result.data.checkout_url);
      return;
    }
    history.pushState({}, '', `/o/${placed}`);
    route();
  }

  /** The payment choice the store still offers; a stale choice falls back to paying later. */
  function offeredPayment(value) {
    const payments = (menu && menu.store.payments) || {};
    if (value === 'pay_now' && payments.pay_now) return value;
    if (typeof value === 'string' && value.startsWith('manual:')) {
      const id = value.slice('manual:'.length);
      if ((payments.manual_methods || []).some((method) => method.id === id)) return value;
    }
    return 'pay_later';
  }

  function paymentChoice(onField) {
    const payments = (menu && menu.store.payments) || {};
    const methods = payments.manual_methods || [];
    if (!payments.pay_now && methods.length === 0) return null;
    const current = offeredPayment(cart.payment);
    const option = (value, label) =>
      h(
        'label',
        { class: 'opt' },
        h('input', {
          type: 'radio',
          name: 'payment_intent',
          value,
          checked: current === value ? true : null,
          disabled: locked() ? true : null,
          onchange: onField('payment'),
        }),
        h('span', {}, label),
      );
    return h(
      'fieldset',
      {},
      h('legend', {}, t('paymentChoice')),
      option('pay_later', t('payLaterChoice')),
      payments.pay_now && option('pay_now', t('payNow')),
      methods.map((method) =>
        option(`manual:${method.id}`, t('manualChoice', { name: method.name })),
      ),
    );
  }

  function showError(message) {
    const node = document.getElementById('carterr');
    if (!node) return;
    node.textContent = message;
    setHidden(node, false);
  }

  function clearError() {
    const node = document.getElementById('carterr');
    if (!node) return;
    node.textContent = '';
    setHidden(node, true);
  }

  // ── Tracking ───────────────────────────────────────────────────────────────

  async function trackView(orderToken, seq) {
    clearTimeout(timer);
    const back = getSession('flo:table');
    const view = h('div', { class: 'wrap' });
    app.replaceChildren(view);
    const started = Date.now();
    let notice = '';
    let drawn = false;

    const say = (message) => {
      notice = message;
      const node = view.querySelector('#assistmsg');
      if (node) {
        node.textContent = message;
        setHidden(node, false);
      }
    };

    const trackHeader = () =>
      h(
        'header',
        { class: 'head' },
        h('h1', {}, menu ? menu.store.name : t('menu')),
        h('div', {}, languagePicker()),
      );

    const backLink = () =>
      back &&
      h(
        'div',
        { class: 'actions' },
        h(
          'a',
          {
            class: 'btn',
            href: `/t/${back}`,
            onclick: (event) => {
              event.preventDefault();
              history.pushState({}, '', `/t/${back}`);
              route();
            },
          },
          t('orderMore'),
        ),
      );

    const draw = (state) => {
      document.title = menu ? menu.store.name : t('menu');
      const reached = Math.max(0, STEPS.indexOf(state.status));
      const failed = ['rejected', 'expired', 'cancelled'].includes(state.status);
      const ordering = menu ? menu.store.ordering : {};
      put(
        view,
        trackHeader(),
        state.display_number &&
          h(
            'p',
            {},
            t('orderNumber'),
            ' ',
            h('span', { class: 'number' }, state.order_number || state.display_number),
          ),
        failed
          ? h(
              'p',
              { class: 'notice error', role: 'status' },
              t(`status.${state.status}`),
              state.reason ? ` — ${t(`reason.${state.reason}`)}` : '',
            )
          : h(
              'ol',
              { class: 'steps', 'aria-label': t('progress') },
              STEPS.map((step, index) =>
                h(
                  'li',
                  {
                    class: index < reached ? 'done' : index === reached ? 'now' : '',
                    'aria-current': index === reached ? 'step' : null,
                  },
                  t(`status.${step}`),
                ),
              ),
            ),
        !state.connected &&
          !ENDED.includes(state.status) &&
          h('p', { class: 'notice' }, t('trackingOffline')),
        state.can_assist &&
          (ordering.call_waiter || ordering.request_bill) &&
          h(
            'div',
            { class: 'actions' },
            ordering.call_waiter &&
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn',
                  onclick: () => assist(orderToken, 'call_waiter', say),
                },
                t('callWaiter'),
              ),
            ordering.request_bill &&
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn',
                  onclick: () => assist(orderToken, 'request_bill', say),
                },
                t('requestBill'),
              ),
          ),
        h('p', { class: 'notice', id: 'assistmsg', hidden: !notice, role: 'status' }, notice),
        state.manual_payment &&
          ['received', 'accepted'].includes(state.status) &&
          manualPanel(orderToken, state.manual_payment, draw, state),
        backLink(),
      );
    };

    const poll = async () => {
      if (seq !== routeSeq) return;
      const result = await call('GET', `/api/v1/orders/${orderToken}`);
      if (seq !== routeSeq) return;
      if (!result.ok && result.status === 404) {
        put(view, trackHeader(), h('p', { class: 'notice error' }, t('err.order')), backLink());
        return;
      }
      if (result.ok) {
        drawn = true;
        draw(result.data);
      } else if (!drawn) {
        put(
          view,
          trackHeader(),
          h('p', { class: 'notice error', role: 'alert' }, errorText(result)),
          backLink(),
        );
      }
      if (result.ok && ENDED.includes(result.data.status)) return;
      if (seq !== routeSeq) return;
      const age = Date.now() - started;
      timer = setTimeout(poll, age < 120_000 ? 4000 : 15_000);
    };
    await poll();
  }

  function manualPanel(orderToken, payment, redraw, state) {
    const reference = h('input', {
      name: 'reference',
      maxlength: 64,
      autocomplete: 'off',
      required: true,
      'aria-label': t('manualReference'),
    });
    const message = h(
      'p',
      { class: 'notice', role: 'status', hidden: !payment.claimed_reference },
      payment.claimed_reference ? t('manualSent', { reference: payment.claimed_reference }) : '',
    );
    const send = async () => {
      const result = await call('POST', `/api/v1/orders/${orderToken}/payment`, {
        reference: reference.value.trim(),
      });
      message.hidden = false;
      message.className = result.ok ? 'notice' : 'notice error';
      message.textContent = result.ok
        ? t('manualSent', { reference: result.data.reference })
        : errorText(result);
      if (result.ok)
        redraw({
          ...state,
          manual_payment: { ...payment, claimed_reference: result.data.reference },
        });
    };
    const qr =
      payment.qr_svg_base64 && /^[A-Za-z0-9+/=]+$/.test(payment.qr_svg_base64)
        ? h('img', {
            class: 'qr',
            alt: t('manualQrAlt'),
            width: 220,
            height: 220,
            src: `data:image/svg+xml;base64,${payment.qr_svg_base64}`,
          })
        : null;
    const link =
      typeof payment.payment_url === 'string' && payment.payment_url.startsWith('https://')
        ? h(
            'a',
            {
              class: 'btn',
              href: payment.payment_url,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            t('manualOpenLink'),
          )
        : null;
    return h(
      'section',
      { class: 'notice' },
      h('h2', {}, t('manualTitle', { amount: money(Number(payment.amount)) })),
      h('p', {}, h('strong', {}, payment.name)),
      payment.instructions && h('p', { class: 'pre' }, payment.instructions),
      qr,
      link,
      h('p', { class: 'sub' }, t('manualHint')),
      !payment.claimed_reference &&
        h('label', { class: 'field' }, h('span', {}, t('manualReference')), reference),
      !payment.claimed_reference &&
        h(
          'div',
          { class: 'actions' },
          h('button', { type: 'button', class: 'btn primary', onclick: send }, t('manualSend')),
        ),
      message,
    );
  }

  async function assist(orderToken, kind, say) {
    const result = await call('POST', `/api/v1/orders/${orderToken}/assist`, { kind });
    say(result.ok ? t('assistSent') : errorText(result));
  }

  async function tableAssist(kind, say) {
    const result = await call('POST', '/api/v1/assist', { token, kind });
    say(result.ok ? t('assistSent') : errorText(result));
  }

  // ── Start ──────────────────────────────────────────────────────────────────

  async function route() {
    const seq = ++routeSeq;
    clearTimeout(timer);
    cancelQuote();
    const path = location.pathname;
    const tracking = /^\/o\/([A-Za-z0-9_-]{22})$/.exec(path);
    const code = /^\/t\/([A-Za-z0-9_-]{22})$/.exec(path);
    token = code ? code[1] : '';
    if (!menu) {
      const result = await call('GET', '/api/v1/menu');
      if (seq !== routeSeq) return;
      if (!result.ok) {
        await loadStrings(chooseLanguage('en'));
        if (seq !== routeSeq) return;
        app.replaceChildren(
          h('div', { class: 'wrap' }, h('p', { class: 'notice' }, t('unavailable'))),
        );
        return;
      }
      menu = result.data.menu;
      await loadStrings(chooseLanguage(menu.store.language));
      if (seq !== routeSeq) return;
    }
    if (tracking) return trackView(tracking[1], seq);
    table = null;
    if (token) {
      const result = await call('GET', `/api/v1/table/${token}`);
      if (seq !== routeSeq) return;
      if (!result.ok) {
        app.replaceChildren(
          h(
            'div',
            { class: 'wrap' },
            header(),
            h('p', { class: 'notice error' }, errorText(result)),
          ),
        );
        return;
      }
      table = result.data;
    }
    cart = read(cartKey(), {
      ref: '',
      uncertain: false,
      lines: [],
      note: '',
      name: '',
      phone: '',
      payment: 'pay_later',
    });
    const rawLines = Array.isArray(cart.lines) ? cart.lines : [];
    cart.uncertain = Boolean(cart.uncertain && cart.ref && rawLines.length);
    const known = products();
    cart.lines = cart.uncertain ? rawLines : rawLines.filter((line) => known.has(line.product_id));
    menuView();
    if (cart.lines.length) scheduleQuote();
  }

  window.addEventListener('popstate', route);
  void route();
})();
