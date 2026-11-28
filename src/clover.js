const { canonical, lineQuantity, serviceTone } = require('./tally');

const ENVIRONMENTS = {
  sandbox: {
    label: 'Sandbox',
    api: 'https://apisandbox.dev.clover.com',
    authorize: 'https://sandbox.dev.clover.com',
  },
  na: {
    label: 'United States and Canada',
    api: 'https://api.clover.com',
    authorize: 'https://www.clover.com',
  },
  eu: {
    label: 'Europe',
    api: 'https://api.eu.clover.com',
    authorize: 'https://www.eu.clover.com',
  },
  la: {
    label: 'Latin America',
    api: 'https://api.la.clover.com',
    authorize: 'https://www.la.clover.com',
  },
};

function asList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (Array.isArray(value.elements)) return value.elements;
  return [];
}

function flag(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function tagNames(source) {
  if (!source) return [];
  const tags = asList(source.tags || source);
  return tags.map((tag) => canonical(typeof tag === 'string' ? tag : tag.name)).filter(Boolean);
}

function labelNames(...groups) {
  const names = [];
  groups.flat().forEach((name) => {
    const cleaned = canonical(name);
    if (cleaned && !names.includes(cleaned)) names.push(cleaned);
  });
  return names;
}

function normalizeLine(line) {
  const modifiers = asList(line.modifications || line.modifiers)
    .map((mod) => ({
      name: canonical(mod.name || mod.alternateName || (mod.modifier && mod.modifier.name) || ''),
      labels: labelNames(tagNames(mod), tagNames(mod.modifier), tagNames(mod.item), mod.labels),
    }))
    .filter((mod) => mod.name);
  return {
    id: line.id,
    name: canonical(line.name || line.alternateName || 'Item'),
    qty: lineQuantity(line),
    note: canonical(line.note || ''),
    modifiers,
    refunded: flag(line.refunded),
    hidden: flag(line.hidden),
    fee: flag(line.isOrderFee) || flag(line.orderFee),
    exchanged: flag(line.exchanged),
    unitName: line.unitName || '',
    unitQty: line.unitQty == null ? null : Number(line.unitQty),
    createdTime: Number(line.createdTime || 0),
    clientCreatedTime: Number(line.clientCreatedTime || 0),
    labels: labelNames(tagNames(line.item), tagNames(line), line.labels),
  };
}

function customerName(order) {
  const customer = asList(order.customers)[0] || {};
  return canonical([customer.firstName, customer.lastName].filter(Boolean).join(' '));
}

function normalizeOrder(order) {
  if (!order || !order.id) return null;
  const state = String(order.state || '').toLowerCase();
  if (state !== 'open' && state !== 'locked') return null;
  const lines = asList(order.lineItems).map(normalizeLine);
  const active = lines.filter((line) => !line.refunded && !line.hidden && !line.fee && !line.exchanged && line.name);
  if (!active.length) return null;
  const employee = order.employee && typeof order.employee === 'object' ? order.employee.name : '';
  const orderType = order.orderType && typeof order.orderType === 'object' ? order.orderType.label || '' : '';
  const title = canonical(order.title) || customerName(order) || `Order ${String(order.id).slice(-4)}`;
  return {
    id: String(order.id),
    title,
    orderType: canonical(orderType),
    serviceTone: serviceTone(orderType),
    serverName: canonical(employee || ''),
    note: canonical(order.note || ''),
    createdTime: Number(order.createdTime || order.clientCreatedTime || Date.now()),
    modifiedTime: Number(order.modifiedTime || order.createdTime || order.clientCreatedTime || 0),
    paymentState: String(order.paymentState || '').toUpperCase(),
    state,
    lines,
    fulfillmentEvent: fulfillmentEvent(order.orderFulfillmentEvent),
  };
}

function fulfillmentEvent(event) {
  if (!event || !event.type) return null;
  return {
    type: String(event.type),
    createdTime: Number(event.createdTime || 0),
    clientCreatedTime: Number(event.clientCreatedTime || 0),
  };
}

let cloverPauseUntil = 0;
let cloverNextAt = 0;
let cloverQueue = Promise.resolve();

function rateLimitWaitMs(retryAfter) {
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(60_000, Math.round(seconds * 1000));
  return 20_000;
}

function enqueueClover(task) {
  const run = cloverQueue.then(async () => {
    const wait = Math.max(cloverPauseUntil, cloverNextAt) - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      return await task();
    } finally {
      cloverNextAt = Date.now() + 350;
    }
  });
  cloverQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function cloverFetch(url, token) {
  return enqueueClover(() => cloverFetchNow(url, token));
}

async function cloverFetchNow(url, token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch (error) {
      body = { message: text.slice(0, 200) };
    }
    if (!response.ok) {
      const failure = new Error(body?.message || `Clover returned ${response.status}`);
      failure.status = response.status;
      if (response.status === 429) {
        failure.retryAfterMs = rateLimitWaitMs(response.headers.get('retry-after'));
        cloverPauseUntil = Date.now() + failure.retryAfterMs;
      }
      throw failure;
    }
    return body;
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('Clover took too long to respond.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function environmentFor(name) {
  return ENVIRONMENTS[name] || ENVIRONMENTS.sandbox;
}

async function fetchMerchantName({ apiBase, merchantId, token }) {
  try {
    const body = await cloverFetch(new URL(`/v3/merchants/${encodeURIComponent(merchantId)}`, apiBase), token);
    return body?.name || '';
  } catch (error) {
    if (error.status === 401 || error.status === 429) throw error;
    return '';
  }
}

async function fetchOrderPage({ apiBase, merchantId, token, since, offset, expand }) {
  const url = new URL(`/v3/merchants/${encodeURIComponent(merchantId)}/orders`, apiBase);
  url.searchParams.append('filter', `createdTime>=${since}`);
  url.searchParams.set('expand', expand);
  url.searchParams.set('limit', '100');
  url.searchParams.set('offset', String(offset));
  return asList(await cloverFetch(url, token));
}

async function fetchOrders({ apiBase, merchantId, token, lookbackHours }) {
  const since = Date.now() - Number(lookbackHours || 18) * 60 * 60 * 1000;
  const plain = 'lineItems.modifications,orderType,employee,customers,orderFulfillmentEvent';
  const withTags = 'lineItems.modifications,lineItems.item.tags,orderType,employee,customers,orderFulfillmentEvent';
  let expand = withTags;
  const orders = [];
  let offset = 0;
  while (orders.length < 400) {
    let batch;
    try {
      batch = await fetchOrderPage({ apiBase, merchantId, token, since, offset, expand });
    } catch (error) {
      const canDropTags = expand !== plain && (error.status === 400 || error.status === 401 || error.status === 403);
      if (!canDropTags) throw error;
      expand = plain;
      batch = await fetchOrderPage({ apiBase, merchantId, token, since, offset, expand });
    }
    orders.push(...batch);
    if (batch.length < 100) break;
    offset += batch.length;
  }
  return orders.map(normalizeOrder).filter(Boolean);
}

const kitchenEventCache = new Map();

function eventKey(event) {
  if (event && event.id) return String(event.id);
  return [event && event.orderId, event && event.lineItemId, event && event.type, event && event.createdTime].join(':');
}

async function fetchKitchenEvents({ apiBase, merchantId, token, lookbackHours }) {
  const key = `${apiBase}:${merchantId}`;
  const cached = kitchenEventCache.get(key);
  const lookbackStart = Date.now() - Number(lookbackHours || 18) * 60 * 60 * 1000;
  const since = cached ? Math.max(lookbackStart, cached.at - 60_000) : lookbackStart;
  const events = [];
  let offset = 0;
  try {
    while (events.length < 4000) {
      const url = new URL(`/v3/merchants/${encodeURIComponent(merchantId)}/line_item_events`, apiBase);
      url.searchParams.append('filter', `createdTime>=${since}`);
      url.searchParams.set('limit', '1000');
      url.searchParams.set('offset', String(offset));
      const batch = asList(await cloverFetch(url, token));
      events.push(...batch);
      if (batch.length < 1000) break;
      offset += batch.length;
    }
  } catch (error) {
    if (error.status === 429) throw error;
    return cached ? cached.events.filter((event) => Number(event.createdTime) >= lookbackStart) : events;
  }
  const merged = new Map();
  [...(cached ? cached.events : []), ...events].forEach((event) => {
    if (Number(event.createdTime) && Number(event.createdTime) < lookbackStart) return;
    merged.set(eventKey(event), event);
  });
  const next = [...merged.values()];
  kitchenEventCache.set(key, { at: Date.now(), events: next });
  return next;
}

async function fetchPrinterLabels({ apiBase, merchantId, token }) {
  const names = [];
  try {
    const url = new URL(`/v3/merchants/${encodeURIComponent(merchantId)}/tags`, apiBase);
    url.searchParams.set('expand', 'printers');
    url.searchParams.set('limit', '1000');
    const tags = asList(await cloverFetch(url, token));
    const onPrinters = tags.filter((tag) => asList(tag && tag.printers).length > 0);
    const source = onPrinters.length ? onPrinters : tags;
    names.push(...source.map((tag) => tag && tag.name));
  } catch (error) {
    if (error.status === 429) throw error;
  }
  if (!names.length) {
    try {
      const url = new URL(`/v3/merchants/${encodeURIComponent(merchantId)}/printers`, apiBase);
      url.searchParams.set('expand', 'tags');
      url.searchParams.set('limit', '100');
      asList(await cloverFetch(url, token)).forEach((printer) => {
        asList(printer && printer.tags).forEach((tag) => names.push(tag && tag.name));
      });
    } catch (error) {
      if (error.status === 429) throw error;
    }
  }
  return labelNames(names);
}

async function testClover(settings) {
  const merchantId = canonical(settings.merchantId);
  const token = String(settings.accessToken || '').trim();
  if (!merchantId || !token) {
    throw new Error('Enter the merchant ID and access token first.');
  }
  const env = environmentFor(settings.environment);
  const merchantName = await fetchMerchantName({ apiBase: env.api, merchantId, token });
  const orders = await fetchOrders({
    apiBase: env.api,
    merchantId,
    token,
    lookbackHours: settings.lookbackHours,
  });
  return {
    merchantName: merchantName || merchantId,
    orderCount: orders.length,
  };
}

function describeNetworkError(error) {
  const message = String(error && error.message ? error.message : error);
  if (message === 'Failed to fetch' || message.includes('Network request failed')) {
    return 'Could not reach Clover. Check the internet connection on this device.';
  }
  if (error && error.status === 401) return 'Clover refused the access token. Create a new token and paste it again.';
  if (error && error.status === 403) return 'This token can read the merchant, but orders need the Read orders permission.';
  if (error && error.status === 429) return 'Clover asked this screen to wait. The tickets stay on the board.';
  return message || 'Could not reach Clover.';
}

module.exports = {
  ENVIRONMENTS,
  asList,
  normalizeOrder,
  fetchMerchantName,
  fetchOrders,
  fetchKitchenEvents,
  fetchPrinterLabels,
  testClover,
  environmentFor,
  describeNetworkError,
  rateLimitWaitMs,
};
