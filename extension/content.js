/* Injected into the page on demand (never runs by itself).
   - Works out what kind of site this is (Shopify / WooCommerce / Magento / Amazon, or any other website).
   - Lets you click product cards to select them.
   - On any other website, reads products straight from the pages (structured data, Open Graph, page markup). */
(() => {
  'use strict';
  if (window.__ssScraper) return;

  const ASIN = /\/(?:dp|product|aw\/d)\/([A-Z0-9]{10})(?:[/?#]|$)/i;
  const HOST_ID = '__ss-host';
  const MAX_TARGETS = 500;
  const FETCH_LANES = 3;
  const FETCH_GAP_MS = 150;

  const PRICE_RE = /(?:₹|Rs\.?|INR|\$|USD|€|EUR|£|GBP|¥|AED|CAD|AUD)\s?\d[\d.,]*|\d[\d.,]*\s?(?:₹|Rs\.?|INR|USD|EUR|€|\$|£)/i;
  const CHROME_AREA = 'header, nav, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [class*="pagina"], [class*="pager"], [aria-label*="pagination" i]';
  const PAGER_TEXT = /^(next( page)?|prev(ious)?( page)?|first|last|[‹›«»<>←→]|\d{1,3})$/i;
  const JUNK_PATH = /\/(cart|checkout|login|signin|sign-in|account|my-account|wishlist|contact|about|blog|policies|privacy|terms)\b/i;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // ------------------------------------------------------------------ how each store type links to products
  // `key` turns a link into one canonical product URL (or null when it isn't a product link), so the same
  // product linked from its image and from its title counts once.
  function nearbyPriceText(a) {
    let el = a;
    const body = a.ownerDocument.body;
    for (let i = 0; i < 5 && el && el !== body; i += 1, el = el.parentElement) {
      if (el.querySelectorAll('a[href]').length > 6) return false; // too big to be a single product card
      if (PRICE_RE.test(el.textContent)) return true;
    }
    return false;
  }

  const PLATFORMS = {
    shopify: {
      selector: 'a[href*="/products/"]',
      key(a) {
        const m = a.pathname.match(/\/products\/([^/?#]+)/);
        return m ? `${a.origin}/products/${m[1]}` : null;
      },
    },
    wordpress: {
      selector: 'a[href*="/product/"], li.product a.woocommerce-LoopProduct-link, ul.products li.product > a[href]',
      cardSelector: 'li.product, .products .product',
      key(a) {
        if (a.search.includes('add-to-cart') || a.classList.contains('add_to_cart_button')) return null;
        if (/\/(product-category|product-tag|cart|checkout|my-account)\b/.test(a.pathname)) return null;
        if (!a.pathname || a.pathname === '/') return null;
        return a.origin + a.pathname;
      },
    },
    magento: {
      selector: 'a.product-item-link, .product-item a[href], .product-item-info a[href]',
      cardSelector: '.product-item',
      key(a) {
        return /\.html?$/i.test(a.pathname) ? a.origin + a.pathname : null;
      },
    },
    amazon: {
      selector: 'a[href*="/dp/"], a[href*="/gp/product/"]',
      cardSelector: '[data-component-type="s-search-result"][data-asin]',
      cardKey: (card) => {
        const asin = card.getAttribute('data-asin');
        return asin ? `${location.origin}/dp/${asin.toUpperCase()}` : null;
      },
      key(a) {
        const m = a.pathname.match(ASIN);
        return m ? `${a.origin}/dp/${m[1].toUpperCase()}` : null;
      },
    },
    // Any other website: a link counts as a product link when it sits in a card-sized block that shows a price.
    generic: {
      selector: 'a[href]',
      key(a) {
        const href = a.getAttribute('href');
        if (!href || href.startsWith('#') || /^(javascript|mailto|tel):/i.test(href)) return null;
        let url;
        try { url = new URL(href, a.baseURI); } catch { return null; }
        if (!/^https?:$/.test(url.protocol) || url.origin !== location.origin) return null;
        if (url.pathname === '/' || JUNK_PATH.test(url.pathname)) return null;
        if (a.closest(CHROME_AREA) || PAGER_TEXT.test((a.textContent || '').trim()) || a.getAttribute('rel') === 'next' || a.getAttribute('rel') === 'prev') return null;
        if (!nearbyPriceText(a)) return null;
        url.hash = '';
        return url.href;
      },
    },
  };

  // ------------------------------------------------------------------ detecting the site
  const has = (selector) => Boolean(document.querySelector(selector));

  function detectKnownPlatform() {
    if (/(^|\.)amazon\.[a-z.]+$/i.test(location.hostname)) return 'amazon';
    if (has('meta[name="shopify-checkout-api-token"], meta[name="shopify-digital-wallet"], link[href*="cdn.shopify.com"], script[src*="cdn.shopify.com"], script[src*="/cdn/shop/"]')) return 'shopify';
    if (has('script[type="text/x-magento-init"], [data-mage-init], body[class*="catalog-product-view"], body[class*="catalog-category-view"]')) return 'magento';
    const body = document.body;
    if ((body && (body.classList.contains('woocommerce') || body.classList.contains('woocommerce-page')))
      || has('meta[name="generator"][content*="WooCommerce"], link[href*="/plugins/woocommerce/"], script[src*="/plugins/woocommerce/"]')) return 'wordpress';
    return null;
  }

  function detectPageType(platform) {
    const path = location.pathname;
    const cls = document.body ? document.body.classList : { contains: () => false };

    if (platform === 'shopify') {
      if (/\/products\/[^/]+/.test(path)) return 'product';
      if (/\/collections\/[^/]+/.test(path)) return 'collection';
      if (path === '/' || path === '') return 'home';
      if (/\/search/.test(path)) return 'search';
    }
    if (platform === 'wordpress') {
      if (cls.contains('single-product')) return 'product';
      if (cls.contains('tax-product_cat') || cls.contains('post-type-archive-product') || /\/(product-category|shop)\b/.test(path)) return 'collection';
      if (path === '/' || path === '') return 'home';
      if (new URLSearchParams(location.search).has('s')) return 'search';
    }
    if (platform === 'magento') {
      if (cls.contains('catalog-product-view')) return 'product';
      if (cls.contains('catalog-category-view')) return 'collection';
      if (cls.contains('catalogsearch-result-index')) return 'search';
      if (cls.contains('cms-index-index') || path === '/') return 'home';
    }
    if (platform === 'amazon') {
      if (ASIN.test(path)) return 'product';
      if (/^\/s(\/|$)/.test(path) && new URLSearchParams(location.search).has('k')) return 'search';
    }
    return 'other';
  }

  // ------------------------------------------------------------------ finding product cards on the live page
  let platform = 'generic';
  let keyCache = new WeakMap();
  const config = () => PLATFORMS[platform];
  const inOurUi = (node) => Boolean(node.closest && node.closest(`#${HOST_ID}, #__ss-overlay`));

  function keyOf(a) {
    if (keyCache.has(a)) return keyCache.get(a);
    const key = config().key(a);
    keyCache.set(a, key);
    return key;
  }

  function keysWithin(node) {
    const cfg = config();
    const keys = new Set();
    const consider = (a) => {
      if (!(a instanceof HTMLAnchorElement) || inOurUi(a)) return;
      const key = keyOf(a);
      if (key) keys.add(key);
    };
    if (node.matches && node.matches(cfg.selector)) consider(node);
    node.querySelectorAll(cfg.selector).forEach(consider);
    return keys;
  }

  /** The product card under `target`: { el, key } or null. */
  function cardFor(target) {
    const cfg = config();
    let node = target instanceof Element ? target : target && target.parentElement;
    if (!node || inOurUi(node)) return null;

    if (cfg.cardSelector) {
      const card = node.closest(cfg.cardSelector);
      if (card) {
        const key = cfg.cardKey ? cfg.cardKey(card) : [...keysWithin(card)][0];
        if (key) return { el: card, key };
      }
    }

    // The largest element around the click that still holds exactly one product.
    while (node && node !== document.body && node !== document.documentElement && keysWithin(node).size === 0) node = node.parentElement;
    if (!node || node === document.body || node === document.documentElement) return null;
    const keys = keysWithin(node);
    if (keys.size !== 1) return null;
    let card = node;
    while (card.parentElement && card.parentElement !== document.body && keysWithin(card.parentElement).size === 1) card = card.parentElement;
    return { el: card, key: [...keys][0] };
  }

  function allCards() {
    keyCache = new WeakMap();
    const cards = new Map();
    document.querySelectorAll(config().selector).forEach((a) => {
      if (inOurUi(a) || !keyOf(a)) return; // only real product links go on to the (slower) card search
      const card = cardFor(a);
      if (card && !cards.has(card.key)) cards.set(card.key, card);
    });
    return cards;
  }

  // ------------------------------------------------------------------ reading a product straight from a page
  const textOf = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const absUrl = (ref, base) => {
    try { return new URL(ref, base).href; } catch { return null; }
  };

  function numberFrom(value) {
    if (value == null) return null;
    let text = String(value).replace(/[^\d.,]/g, '');
    if (!text) return null;
    const lastDot = text.lastIndexOf('.');
    const lastComma = text.lastIndexOf(',');
    if (lastDot >= 0 && lastComma >= 0) {
      text = lastComma > lastDot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
    } else if (lastComma >= 0) {
      text = /,\d{1,2}$/.test(text) ? text.replace(',', '.') : text.replace(/,/g, '');
    }
    const n = Number.parseFloat(text);
    return Number.isFinite(n) ? n : null;
  }

  const currencyFrom = (text) => {
    const t = String(text ?? '');
    if (/₹|Rs\.?|INR/i.test(t)) return 'INR';
    if (/€|EUR/i.test(t)) return 'EUR';
    if (/£|GBP/i.test(t)) return 'GBP';
    if (/USD|\$/.test(t)) return 'USD';
    return null;
  };

  function readJsonLd(doc) {
    const out = [];
    const walk = (node) => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== 'object') return;
      out.push(node);
      if (node['@graph']) walk(node['@graph']);
    };
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
      try { walk(JSON.parse(script.textContent)); } catch { /* ignore broken blocks */ }
    });
    return out;
  }

  const isType = (node, name) => [].concat(node['@type'] ?? []).some((t) => new RegExp(`(^|/)${name}$`, 'i').test(String(t)));
  const imageUrls = (value, base) => [].concat(value ?? [])
    .map((img) => (typeof img === 'string' ? img : img && (img.url || img.contentUrl)))
    .map((ref) => (ref ? absUrl(ref, base) : null))
    .filter(Boolean);

  function offerOf(ld) {
    let offers = ld.offers;
    if (!offers && ld.hasVariant) offers = [].concat(ld.hasVariant).map((v) => v && v.offers).find(Boolean);
    const list = [].concat(offers ?? []);
    const first = list.find((o) => o && (o.price != null || o.lowPrice != null)) ?? list[0] ?? {};
    const spec = [].concat(first.priceSpecification ?? [])[0] ?? {};
    return {
      price: numberFrom(first.price ?? first.lowPrice ?? spec.price),
      currency: first.priceCurrency ?? spec.priceCurrency ?? null,
      availability: first.availability ? String(first.availability).replace(/^.*\//, '') : null,
    };
  }

  const meta = (doc, name) => {
    const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"], meta[itemprop="${name}"]`);
    return el ? el.getAttribute('content') : null;
  };

  function scanSpecs(doc) {
    const root = doc.querySelector('main, [role="main"]') || doc.body;
    const fields = [];
    const seen = new Set();
    const add = (label, value) => {
      const l = (label || '').replace(/\s+/g, ' ').replace(/:$/, '').trim();
      const v = (value || '').replace(/\s+/g, ' ').trim();
      if (!l || !v || l.length > 40 || v.length > 300) return;
      const key = `${l.toLowerCase()}\u0000${v}`;
      if (seen.has(key)) return;
      seen.add(key);
      fields.push({ label: l, value: v });
    };
    root.querySelectorAll('table tr').forEach((row) => {
      const cells = row.querySelectorAll('th, td');
      if (cells.length === 2) add(textOf(cells[0]), textOf(cells[1]));
    });
    root.querySelectorAll('dl').forEach((dl) => {
      const terms = dl.querySelectorAll('dt');
      const defs = dl.querySelectorAll('dd');
      terms.forEach((dt, i) => { if (defs[i]) add(textOf(dt), textOf(defs[i])); });
    });
    root.querySelectorAll('li').forEach((li) => {
      const m = textOf(li).match(/^([A-Za-z][A-Za-z0-9 /&()+.'-]{1,38}?)\s*:\s*(.{1,300})$/);
      if (m) add(m[1], m[2]);
    });
    return fields.slice(0, 30);
  }


  // ---- Block reader: reads rows made of any tags (<div>/<span> cells, table rows, <dl>, list items, plain lines) ----
  // Rows made of <div>/<span> cells, table rows, definition lists, list items and plain "Label: value" lines all work.
  const READ_SKIP = new Set(['script', 'style', 'noscript', 'svg', 'img', 'picture', 'button', 'select', 'option', 'input', 'textarea', 'nav', 'iframe', 'video', 'audio', 'canvas', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'thead']);
  const READ_INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'br', 'cite', 'code', 'em', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u', 'time']);
  const READ_COLLECTION = new Set(['table', 'tbody', 'tfoot', 'ul', 'ol', 'dl']);
  const LABEL_LINE = /^([A-Za-z][A-Za-z0-9 /&()+.'-]{1,40}?)\s*:\s*(.+)$/;
  const tagOf = (el) => el.tagName.toLowerCase();
  const readKids = (el) => [...el.children].filter((c) => !READ_SKIP.has(tagOf(c)));
  const kidsWithText = (el) => readKids(el).filter((c) => textOf(c));
  const looseText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ').replace(/\s+/g, ' ').replace(/^[:\-\u2013\s]+|[:\-\u2013\s]+$/g, '');

  function addField(fields, label, value) {
    const l = String(label || '').replace(/\s+/g, ' ').trim();
    const v = String(value || '').replace(/\s+/g, ' ').trim();
    if (!l || !v || fields.some((f) => f.base === l && f.value === v)) return;
    const prior = fields.filter((f) => f.base === l).length;
    fields.push({ base: l, label: prior ? `${l} (${prior + 1})` : l, value: v });
  }

  function addLine(fields, text) {
    if (!text) return;
    const m = text.match(LABEL_LINE);
    if (m) { addField(fields, m[1], m[2]); return; }
    addField(fields, `Feature ${fields.filter((f) => f.base.startsWith('Feature')).length + 1}`, text);
  }

  function isRow(el) {
    if (READ_COLLECTION.has(tagOf(el))) return false;
    const cells = kidsWithText(el);
    return cells.length >= 2 && cells.length <= 4 && !looseText(el) && !/:\s*\S/.test(textOf(cells[0])) && textOf(cells[0]).length <= 60;
  }

  function visit(el, fields) {
    const tag = tagOf(el);
    if (READ_SKIP.has(tag)) return;
    if (tag === 'tr') {
      const cells = [...el.children].filter((c) => /^(th|td)$/.test(tagOf(c)) && textOf(c));
      if (cells.length >= 2) addField(fields, textOf(cells[0]), cells.slice(1).map(textOf).join(' '));
      else if (cells.length === 1) addLine(fields, textOf(cells[0]));
      return;
    }
    if (tag === 'dl') {
      const terms = [...el.children].filter((c) => tagOf(c) === 'dt');
      const defs = [...el.children].filter((c) => tagOf(c) === 'dd');
      terms.forEach((dt, i) => { if (defs[i]) addField(fields, textOf(dt), textOf(defs[i])); });
      return;
    }
    if (isRow(el) && ![...el.querySelectorAll('*')].some((n) => !READ_SKIP.has(tagOf(n)) && isRow(n))) {
      const cells = kidsWithText(el);
      addField(fields, textOf(cells[0]), cells.slice(1).map(textOf).join(' '));
      return;
    }
    const withText = kidsWithText(el);
    if (withText.length === 0 || (looseText(el) && withText.every((c) => READ_INLINE.has(tagOf(c))))) {
      addLine(fields, textOf(el));
      return;
    }
    const loose = looseText(el);
    if (loose) addLine(fields, loose);
    readKids(el).forEach((child) => visit(child, fields));
  }

  // ---- Measurement block (Height / Length / Width / Depth / Weight ...): found by PATTERN, no class name needed ----
  // A "measurement row" = a label that is a measurement word + a short value containing a number, in any markup:
  // table rows, <div>/<span> cells, <dt>/<dd>, "<b>Height:</b> 2 inches", or one-line "Height: 2 inches".
  // The rows' shared parent is read in full, so neighbouring rows (Material, Package Contents...) come along.
  const MEASURE = '(?:height|length|width|depth|breadth|thickness|diameter|weight|dimensions?|size|capacity|volume|girth|circumference)';
  const MEASURE_LABEL = `(?:[a-z.]+\\s+){0,2}${MEASURE}(?:\\s*\\([^)]*\\))?`;
  const LABEL_ONLY = new RegExp(`^${MEASURE_LABEL}\\s*:?$`, 'i');
  const LABEL_VALUE_PAIR = new RegExp(`^(${MEASURE_LABEL})\\s*[:=\\-\\u2013]\\s*(.{1,60})$`, 'i');
  const NOT_PRODUCT_CONTENT = 'script, style, noscript, svg, nav, footer, dialog, [data-popup], .modal, .drawer';
  const CONTROLS = 'input, select, button, textarea';
  const stripSeparators = (text) => text.replace(/^[\s:=\-\u2013]+|[\s:=\-\u2013]+$/g, '');

  function isLabelLeaf(el) {
    if (el.children.length > 0) return false;
    const text = textOf(el);
    return text.length > 0 && text.length <= 40 && LABEL_ONLY.test(text);
  }

  function detectMeasurementFields(doc) {
    const body = doc.body;
    if (!body) return [];
    const rows = [];

    body.querySelectorAll('*').forEach((el) => {
      if (el.children.length > 0 || el.closest(NOT_PRODUCT_CONTENT)) return; // only leaf elements can be labels
      const text = textOf(el);
      if (!text || text.length > 80) return;

      const pair = text.match(LABEL_VALUE_PAIR); // one element holding "Height: 2 Inches"
      if (pair && /\d/.test(pair[2])) {
        rows.push({ block: el.parentElement, label: pair[1].trim(), value: pair[2].trim() });
        return;
      }

      if (text.length > 40 || !LABEL_ONLY.test(text)) return;
      const label = stripSeparators(text);

      // Label + value in a wrapper of their own: climb until the wrapper is just "label + short value".
      let node = el;
      for (let depth = 0; depth < 4 && node.parentElement && node.parentElement !== body; depth += 1) {
        const wrapper = node.parentElement;
        const wrapperText = textOf(wrapper);
        if (wrapperText.length > 140 || wrapper.querySelector(CONTROLS)) break;
        const remainder = stripSeparators(wrapperText.replace(text, '').replace(/\s+/g, ' ').trim());
        if (remainder && remainder.length <= 60 && /\d/.test(remainder) && [...wrapper.querySelectorAll('*')].filter(isLabelLeaf).length === 1) {
          rows.push({ block: wrapper.parentElement || wrapper, label, value: remainder });
          return;
        }
        node = wrapper;
      }

      // Label and value as neighbouring cells inside a bigger list (dt/dd, or a flat run of spans/divs).
      const next = el.nextElementSibling;
      if (next && !next.querySelector(CONTROLS)) {
        const value = textOf(next);
        if (value && value.length <= 60 && /\d/.test(value) && !LABEL_ONLY.test(value)) rows.push({ block: el.parentElement, label, value });
      }
    });

    const blocks = new Map();
    rows.forEach((row) => {
      if (!row.block) return;
      if (!blocks.has(row.block)) blocks.set(row.block, []);
      blocks.get(row.block).push(row);
    });

    const same = (a, b) => a.label.toLowerCase() === b.label.toLowerCase() && a.value === b.value;
    const fields = [];
    blocks.forEach((blockRows, block) => {
      const compact = textOf(block).length <= 1500 && block.querySelectorAll('a').length <= 10;
      let read = [];
      if (compact) {
        const clone = block.cloneNode(true);
        clone.querySelectorAll('script, style, noscript, svg, dialog').forEach((n) => n.remove());
        const list = [];
        visit(clone, list);
        read = list.map(({ label, value }) => ({ label, value })).filter((f) => !/^Feature \d+$/.test(f.label) && f.label.length <= 40 && !f.label.includes(':') && f.value.length <= 120);
      }
      if (blockRows.every((row) => read.some((f) => same(f, row)))) { fields.push(...read); return; } // block read back intact: keep the page's order
      fields.push(...blockRows.map(({ label, value }) => ({ label, value })));
      fields.push(...read.filter((f) => !blockRows.some((row) => row.label.toLowerCase() === f.label.toLowerCase() || f.value.toLowerCase().includes(row.label.toLowerCase()))));
    });
    return fields;
  }

  /** The generic scan first, then the measurement block; a label that is already there is not listed again. */
  function collectFields(doc) {
    const fields = scanSpecs(doc);
    detectMeasurementFields(doc).forEach((f) => {
      if (!fields.some((x) => x.label.toLowerCase() === f.label.toLowerCase())) fields.push(f);
    });
    return fields.slice(0, 40);
  }

  function breadcrumbs(doc, lds, productName) {
    const list = lds.find((n) => isType(n, 'BreadcrumbList'));
    let names = list ? [].concat(list.itemListElement ?? []).map((i) => i && (i.name || (i.item && i.item.name))).filter(Boolean) : [];
    if (names.length === 0) {
      names = [...doc.querySelectorAll('nav[aria-label*="readcrumb" i] a, .breadcrumb a, .breadcrumbs a, [class*="breadcrumb"] a')].map(textOf).filter(Boolean);
    }
    names = names.filter((n) => !/^home$/i.test(n));
    if (productName && names.length && names[names.length - 1].trim().toLowerCase() === productName.trim().toLowerCase()) names.pop();
    return names.slice(0, 6);
  }

  function galleryImages(doc, base) {
    const urls = [];
    const take = (img) => {
      const srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset');
      const best = srcset ? srcset.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean).pop() : null;
      const ref = img.getAttribute('data-zoom-image') || img.getAttribute('data-large_image') || img.getAttribute('data-src') || best || img.getAttribute('src');
      const url = ref && !ref.startsWith('data:') ? absUrl(ref, base) : null;
      if (url && !/\.svg(\?|$)|sprite|logo|icon|placeholder|blank|pixel/i.test(url)) urls.push(url);
    };
    doc.querySelectorAll('[itemprop="image"]').forEach((el) => {
      const ref = el.getAttribute('content') || el.getAttribute('src') || el.getAttribute('href');
      const url = ref ? absUrl(ref, base) : null;
      if (url) urls.push(url);
    });
    doc.querySelectorAll('[class*="gallery"] img, [class*="product-image"] img, [class*="product__media"] img, [class*="slider"] img, [class*="carousel"] img, [class*="thumb"] img').forEach(take);
    return urls;
  }

  const cleanHtml = (el) => {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('script, style, iframe, noscript, form, button, svg').forEach((n) => n.remove());
    return clone.innerHTML.replace(/\s+/g, ' ').trim();
  };

  /** Reads one product from a page document. Returns null when the page doesn't look like a product page. */
  function extractProduct(doc, pageUrl) {
    const lds = readJsonLd(doc);
    const ld = lds.find((n) => isType(n, 'Product') || isType(n, 'ProductGroup'));
    const offer = ld ? offerOf(ld) : { price: null, currency: null, availability: null };

    const name = (ld && ld.name) || meta(doc, 'og:title') || textOf(doc.querySelector('h1'));
    if (!name) return null;

    const ogPrice = numberFrom(meta(doc, 'product:price:amount') || meta(doc, 'og:price:amount'));
    let price = offer.price ?? ogPrice;
    let currency = offer.currency || meta(doc, 'product:price:currency') || meta(doc, 'og:price:currency');
    let compareAtPrice = null;

    const priceEls = [...doc.querySelectorAll('[itemprop="price"], [class*="price"]')];
    if (price == null) {
      const current = (e) => {
        const clone = e.cloneNode(true);
        clone.querySelectorAll('del, s, strike, [class*="old"], [class*="compare"], [class*="was"], [class*="regular"]').forEach((n) => n.remove());
        return textOf(clone);
      };
      const el = priceEls.find((e) => e.getAttribute('content') || PRICE_RE.test(current(e)));
      if (el) {
        price = numberFrom(el.getAttribute('content') || current(el).match(PRICE_RE)[0]);
        currency = currency || currencyFrom(current(el));
      }
    }
    const old = doc.querySelector('del, s, [class*="old-price"], [class*="compare"], [class*="was-price"], [class*="regular-price"]');
    const oldPrice = old ? numberFrom((textOf(old).match(PRICE_RE) || [])[0]) : null;
    if (oldPrice != null && price != null && oldPrice > price) compareAtPrice = oldPrice;

    const description = ld && ld.description ? String(ld.description) : (meta(doc, 'og:description') || '');
    const descEl = doc.querySelector('[itemprop="description"], #description, .product-description, [class*="product-description"], [class*="description"]');
    const descriptionHtml = cleanHtml(descEl) || (description ? `<p>${description.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</p>` : '');

    const images = [...new Set([
      ...imageUrls(ld && ld.image, pageUrl),
      ...[...doc.querySelectorAll('meta[property="og:image"]')].map((m) => absUrl(m.getAttribute('content') || '', pageUrl)).filter(Boolean),
      ...galleryImages(doc, pageUrl),
    ])].slice(0, 40);

    if (price == null && images.length === 0) return null;

    const brand = ld && ld.brand ? (typeof ld.brand === 'string' ? ld.brand : ld.brand.name) : meta(doc, 'product:brand');
    const crumbs = breadcrumbs(doc, lds, name);
    const category = ld && ld.category ? String(ld.category) : null;
    const availability = offer.availability;

    return {
      platform: 'generic',
      productId: String((ld && (ld.productID || ld.sku)) || pageUrl),
      name: String(name).replace(/\s+/g, ' ').trim(),
      url: (ld && ld.url && absUrl(ld.url, pageUrl)) || meta(doc, 'og:url') || pageUrl,
      slug: pageUrl.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() || '',
      sku: (ld && (ld.sku || ld.mpn)) ? String(ld.sku || ld.mpn) : null,
      vendor: brand ? String(brand) : null,
      descriptionHtml,
      shortDescription: description.slice(0, 300),
      currency: currency || currencyFrom(textOf(priceEls[0])),
      price,
      compareAtPrice,
      availability: availability ? (/OutOfStock|SoldOut|Discontinued/i.test(availability) ? 'Out of Stock' : 'In Stock') : null,
      isOutOfStock: availability ? /OutOfStock|SoldOut|Discontinued/i.test(availability) : null,
      stockQuantity: null,
      categories: category ? [category] : crumbs,
      tags: [],
      images,
      videos: [],
      customFields: collectFields(doc),
      scrapedAt: new Date().toISOString(),
    };
  }

  const looksLikeProductPage = () => {
    if (readJsonLd(document).some((n) => isType(n, 'Product') || isType(n, 'ProductGroup'))) return true;
    const ogType = meta(document, 'og:type');
    return Boolean(ogType && /product/i.test(ogType)) || has('[itemtype*="schema.org/Product"]');
  };

  // ------------------------------------------------------------------ browser-side scraping for any website
  async function fetchDoc(url) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(url, { credentials: 'same-origin' });
      if (response.status === 429 && attempt < 2) { await sleep(3000 * (attempt + 1)); continue; }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      const base = doc.createElement('base');
      base.href = url;
      doc.head.prepend(base);
      return doc;
    }
    throw new Error('Too many requests');
  }

  function findNextUrl(doc, pageUrl) {
    const rel = doc.querySelector('link[rel="next"], a[rel="next"]');
    if (rel && rel.getAttribute('href')) return absUrl(rel.getAttribute('href'), pageUrl);
    const link = [...doc.querySelectorAll('a[href]')].find((a) => {
      const label = (a.getAttribute('aria-label') || textOf(a)).trim();
      return /^(next( page)?|›|»|→|>)$/i.test(label) && !a.closest('[class*="disabled"]') && a.getAttribute('aria-disabled') !== 'true';
    });
    return link ? absUrl(link.getAttribute('href'), pageUrl) : null;
  }

  async function collectListingLinks(pages) {
    const found = new Map();
    let doc = document;
    let pageUrl = location.href;
    const visited = new Set([pageUrl]);
    keyCache = new WeakMap();
    for (let page = 1; page <= pages && found.size < MAX_TARGETS; page += 1) {
      setBusy(`Scanning page ${page}… (${found.size} products so far)`);
      doc.querySelectorAll('a[href]').forEach((a) => {
        if (inOurUi(a)) return;
        const key = PLATFORMS.generic.key(a);
        if (key && !found.has(key)) found.set(key, true);
      });
      if (page === pages) break;
      const next = findNextUrl(doc, pageUrl);
      if (!next || visited.has(next) || new URL(next).origin !== location.origin) break;
      visited.add(next);
      try { doc = await fetchDoc(next); } catch { break; }
      pageUrl = next;
    }
    visited.forEach((pageAddress) => found.delete(pageAddress.replace(/#.*$/, '')));
    return [...found.keys()].slice(0, MAX_TARGETS);
  }

  let running = null;

  async function runGeneric({ urls = null, pages = 1 }) {
    if (running) return;
    running = { cancelled: false };
    ensureBar();
    setBusy('Starting…', true);

    try {
      const products = [];
      let failed = 0;
      let targets = urls;

      if (!targets) {
        platform = 'generic';
        const cards = allCards();
        const here = looksLikeProductPage() ? extractProduct(document, location.href) : null;
        if (here && cards.size < 2) {
          products.push(here);
          targets = [];
        } else {
          targets = await collectListingLinks(pages);
        }
      }
      if (running.cancelled) return;

      if (targets.length > 0) {
        let cursor = 0;
        let done = 0;
        const lane = async () => {
          while (cursor < targets.length && !running.cancelled) {
            const url = targets[cursor];
            cursor += 1;
            try {
              const product = extractProduct(await fetchDoc(url), url);
              if (product) products.push(product); else failed += 1;
            } catch {
              failed += 1;
            }
            done += 1;
            setBusy(`Read ${done} of ${targets.length} products${failed ? ` (${failed} unreadable)` : ''}`, true);
            await sleep(FETCH_GAP_MS);
          }
        };
        await Promise.all(Array.from({ length: Math.min(FETCH_LANES, targets.length) }, lane));
      }
      if (running.cancelled) { setBusy('Cancelled.', false, true); return; }

      if (products.length === 0) {
        setBusy('No products could be read here. Try opening a product page or a product list.', false, true);
        return;
      }

      setBusy(`Sending ${products.length} products to the dashboard…`);
      const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'import-products', url: location.href, products, unreadable: failed }, (r) => resolve(r || { ok: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'No answer from the extension.' }));
      });
      if (response.ok) {
        setBusy(`Done: ${products.length} products${failed ? `, ${failed} unreadable` : ''}. Opening the dashboard…`);
        setTimeout(closeBar, 1800);
      } else {
        setBusy(response.error, false, true);
      }
    } catch (error) {
      setBusy(`Something went wrong: ${error.message}`, false, true);
    } finally {
      running = null;
    }
  }

  // ------------------------------------------------------------------ selection mode + on-page bar
  const selected = new Set();
  let selecting = false;
  let hovered = null;
  let bar = null;
  let markTimer = 0;
  let moveFrame = 0;

  // Highlights are drawn as overlay boxes laid exactly over each product card (above images, never clipped by the
  // page's own overflow rules, immune to the page's CSS). They live in a shadow root and ignore the mouse.
  let layer = null;
  let repositionFrame = 0;
  let ticker = 0;

  const TICK_SVG = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M4 10.5l4 4 8-9" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function ensureLayer() {
    if (layer) return;
    const host = document.createElement('div');
    host.id = '__ss-overlay';
    host.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483646;pointer-events:none;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        [hidden] { display:none !important; }
        .box { position:absolute; box-sizing:border-box; pointer-events:none; border-radius:var(--r, 10px); }
        .pick { border:3px solid #1d9a5a; background:rgba(29,154,90,.22); box-shadow:0 0 0 2px rgba(255,255,255,.9), 0 8px 24px rgba(0,0,0,.28); }
        .tick { position:absolute; top:10px; left:10px; width:30px; height:30px; border-radius:50%; background:#1d9a5a; box-shadow:0 0 0 2px #fff, 0 2px 8px rgba(0,0,0,.3); display:grid; place-items:center; }
        .hover { border:3px dashed #d98e2b; background:rgba(224,164,92,.16); }
        .hover.on-pick { border-color:transparent; background:transparent; }
        .tip { position:absolute; left:50%; top:10px; transform:translateX(-50%); background:#1d1a16; color:#f4efe6; font:600 12px/1 system-ui,'Segoe UI',sans-serif; padding:7px 12px; border-radius:999px; white-space:nowrap; box-shadow:0 2px 8px rgba(0,0,0,.3); }
      </style>
      <div class="box hover" hidden><span class="tip"></span></div>`;
    document.documentElement.appendChild(host);
    layer = { host, root, hover: root.querySelector('.hover'), tip: root.querySelector('.tip'), boxes: new Map(), base: { left: 0, top: 0 } };
  }

  const radiusOf = (el) => Math.min(40, Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);

  function placeBox(box, el) {
    const r = el.getBoundingClientRect();
    if (!el.isConnected || r.width < 2 || r.height < 2) { box.hidden = true; return; }
    box.hidden = false;
    box.style.left = `${r.left - layer.base.left}px`;
    box.style.top = `${r.top - layer.base.top}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
  }

  function repositionAll() {
    if (!layer) return;
    const base = layer.host.getBoundingClientRect();
    layer.base = { left: base.left, top: base.top };
    layer.boxes.forEach((entry) => placeBox(entry.box, entry.el));
    if (hovered) placeBox(layer.hover, hovered.el);
  }

  const scheduleReposition = () => {
    if (repositionFrame) return;
    repositionFrame = requestAnimationFrame(() => { repositionFrame = 0; repositionAll(); });
  };

  function addBox(key, el) {
    const box = document.createElement('div');
    box.className = 'box pick';
    box.style.setProperty('--r', `${radiusOf(el)}px`);
    box.innerHTML = `<span class="tick">${TICK_SVG}</span>`;
    layer.root.appendChild(box);
    layer.boxes.set(key, { el, box });
    placeBox(box, el);
  }

  function removeBox(key) {
    const entry = layer.boxes.get(key);
    if (!entry) return;
    entry.box.remove();
    layer.boxes.delete(key);
  }

  /** Re-matches the selected products to whatever cards are on the page right now (they may have been re-rendered). */
  function markAll() {
    if (!layer) return;
    const cards = selected.size ? allCards() : new Map();
    [...layer.boxes.keys()].forEach((key) => { if (!selected.has(key)) removeBox(key); });
    selected.forEach((key) => {
      const card = cards.get(key);
      const entry = layer.boxes.get(key);
      if (!card) { if (entry) entry.box.hidden = true; return; } // not on this page right now
      if (entry) entry.el = card.el; else addBox(key, card.el);
    });
    repositionAll();
  }

  const scheduleMark = () => {
    clearTimeout(markTimer);
    markTimer = setTimeout(markAll, 250);
  };

  function setHover(card) {
    if (hovered && card && hovered.el === card.el) return;
    if (hovered) hovered.el.style.cursor = hovered.cursor;
    if (!card || !layer) {
      hovered = null;
      if (layer) layer.hover.hidden = true;
      return;
    }
    hovered = { el: card.el, key: card.key, cursor: card.el.style.cursor };
    card.el.style.cursor = 'pointer';
    const picked = selected.has(card.key);
    layer.hover.classList.toggle('on-pick', picked);
    layer.hover.style.setProperty('--r', `${radiusOf(card.el)}px`);
    layer.tip.textContent = picked ? 'Click to remove' : 'Click to select';
    placeBox(layer.hover, card.el);
  }

  function ensureBar() {
    if (bar) return;
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;left:0;right:0;bottom:18px;display:flex;justify-content:center;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        .bar { pointer-events:auto; display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:center; max-width:calc(100vw - 24px);
          background:#1d1a16; color:#f4efe6; border:1px solid #3d362e; border-radius:999px; padding:8px 10px 8px 18px;
          font:600 14px/1.2 system-ui, 'Segoe UI', sans-serif; box-shadow:0 10px 36px rgba(0,0,0,.4); }
        .count { margin-right:4px; white-space:nowrap; }
        .msg { font-weight:500; color:#cdc4b4; font-size:13px; max-width:360px; }
        .msg:empty { display:none; }
        button { font:inherit; font-size:13px; border:1px solid #4a4238; background:transparent; color:#f4efe6; border-radius:999px; padding:9px 14px; cursor:pointer; }
        button:hover:not(:disabled) { background:#2a2520; }
        button:disabled { opacity:.4; cursor:default; }
        button.go { background:#e0a45c; border-color:#e0a45c; color:#1d1204; }
        button.go:hover:not(:disabled) { background:#eab06a; }
        button.x { padding:9px 12px; }
        [hidden] { display:none !important; }
      </style>
      <div class="bar" role="toolbar" aria-label="Store Scraper">
        <span class="count"></span>
        <button class="all" type="button">Select all on page</button>
        <button class="clear" type="button">Clear</button>
        <button class="go" type="button">Scrape selected</button>
        <button class="cancel" type="button" hidden>Cancel</button>
        <button class="x" type="button" aria-label="Close" title="Close (Esc)">&#10005;</button>
        <span class="msg" role="status"></span>
      </div>`;
    document.documentElement.appendChild(host);

    const q = (selector) => root.querySelector(selector);
    bar = { host, count: q('.count'), all: q('.all'), go: q('.go'), clear: q('.clear'), cancel: q('.cancel'), msg: q('.msg') };

    bar.all.addEventListener('click', () => {
      allCards().forEach((card, key) => selected.add(key));
      markAll();
      updateBar(`${selected.size} on this page. Scroll or load more to add others.`);
    });
    bar.clear.addEventListener('click', () => { selected.clear(); markAll(); updateBar(''); });
    q('.x').addEventListener('click', closeBar);
    bar.cancel.addEventListener('click', () => { if (running) running.cancelled = true; });
    bar.go.addEventListener('click', sendSelection);
  }

  function updateBar(message) {
    if (!bar) return;
    bar.count.textContent = selected.size === 1 ? '1 product selected' : `${selected.size} products selected`;
    bar.go.disabled = selected.size === 0;
    bar.clear.disabled = selected.size === 0;
    if (message !== undefined) bar.msg.textContent = message;
  }

  /** Switches the bar into "working" display: no select buttons, just progress text (and Cancel while running). */
  function setBusy(text, cancellable = false, finished = false) {
    ensureBar();
    bar.count.textContent = 'Store Scraper';
    bar.all.hidden = bar.clear.hidden = bar.go.hidden = true;
    bar.cancel.hidden = !cancellable;
    bar.msg.textContent = text;
    if (finished) setTimeout(() => { if (!running) closeBar(); }, 6000);
  }

  function closeBar() {
    if (running) running.cancelled = true;
    stopSelecting();
    if (bar) bar.host.remove();
    bar = null;
  }

  function toggle(card) {
    if (selected.has(card.key)) { selected.delete(card.key); removeBox(card.key); }
    else { selected.add(card.key); addBox(card.key, card.el); }
    setHover(card); // refresh the tip text
    updateBar('');
  }

  let lastMoveTarget = null;
  const onMove = (event) => {
    lastMoveTarget = event.target; // always the latest position, even when a frame is already queued
    if (moveFrame) return;
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      keyCache = new WeakMap();
      setHover(cardFor(lastMoveTarget));
    });
  };

  const onClick = (event) => {
    if (inOurUi(event.target)) return;
    keyCache = new WeakMap();
    const card = cardFor(event.target);
    if (!card) return; // not on a product: let the page behave normally
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    toggle(card);
  };

  const onKey = (event) => { if (event.key === 'Escape') closeBar(); };
  let observer = null;

  function sendSelection() {
    if (selected.size === 0) return;
    const urls = [...selected];

    if (platform === 'generic') {
      stopSelecting();
      runGeneric({ urls });
      return;
    }

    bar.go.disabled = true;
    updateBar('Starting…');
    chrome.runtime.sendMessage({ type: 'scrape-selection', platform, urls }, (response) => {
      if (chrome.runtime.lastError || !response) {
        updateBar(`Couldn't reach the extension: ${chrome.runtime.lastError ? chrome.runtime.lastError.message : 'no answer'}`);
        bar.go.disabled = false;
      } else if (!response.ok) {
        updateBar(response.error);
        bar.go.disabled = false;
      } else {
        updateBar('Started. Opening the dashboard…');
        setTimeout(closeBar, 1200);
      }
    });
  }

  function startSelection(forcedPlatform) {
    platform = forcedPlatform || detectKnownPlatform() || 'generic';
    if (selecting) return { ok: true };
    selecting = true;
    ensureLayer();
    ensureBar();
    updateBar('Click product cards to select them. Esc to exit.');
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', scheduleReposition, true);
    window.addEventListener('resize', scheduleReposition);
    ticker = setInterval(scheduleReposition, 400); // catches lazy images and other layout shifts
    observer = new MutationObserver(scheduleMark);
    observer.observe(document.body, { childList: true, subtree: true });
    return { ok: true };
  }

  function stopSelecting() {
    if (!selecting) return;
    selecting = false;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', scheduleReposition, true);
    window.removeEventListener('resize', scheduleReposition);
    clearInterval(ticker);
    if (observer) observer.disconnect();
    setHover(null);
    selected.clear();
    if (layer) layer.host.remove();
    layer = null;
  }

  // ------------------------------------------------------------------ what the popup calls
  function detect() {
    const known = detectKnownPlatform();
    platform = known || 'generic';
    let pageType = detectPageType(known);
    let productCount = 0;
    try { productCount = allCards().size; } catch { productCount = 0; }

    if (!known) {
      pageType = looksLikeProductPage() && productCount < 2 ? 'product' : (productCount >= 2 ? 'collection' : 'other');
    }
    return { platform, known: Boolean(known), pageType, url: location.href, origin: location.origin, title: document.title, productCount, selecting };
  }

  window.__ssScraper = {
    detect,
    startSelection,
    scrapeGeneric(options) {
      runGeneric(options || {}); // runs in the page; progress shows in the bar
      return { ok: true };
    },
  };
})();
