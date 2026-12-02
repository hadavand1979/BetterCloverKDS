function canonical(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function lineQuantity(line) {
  if (line.qty != null && line.qty !== '') {
    const qty = Number(line.qty);
    if (Number.isFinite(qty) && qty > 0) return qty;
  }
  const sold = Number(line.quantitySold);
  if (Number.isFinite(sold) && sold > 0) return sold;
  return 1;
}

const INSTRUCTION = /^(no\b|without\b|w\/o\b|w\/out\b|wo\b|hold\b|allergy\b|allergic\b|light\b|lite\b|easy\b|sub\b|substitute\b|on the side\b|ots\b|see note\b|see server\b|\*)/i;
const DONENESS = /^(rare|medium rare|med rare|med\. rare|medium|med|medium well|med well|med\. well|well done|well|hot|iced|sweet|unsweet)$/i;

function isInstructionModifier(name) {
  const cleaned = canonical(name);
  if (!cleaned) return true;
  return INSTRUCTION.test(cleaned) || DONENESS.test(cleaned);
}

function groupKey(name) {
  let key = canonical(name).toLowerCase();
  if (key.endsWith('ies') && key.length > 4) return `${key.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|zes)$/.test(key) && key.length > 4) return key.slice(0, -2);
  if (key.endsWith('s') && !key.endsWith('ss') && key.length > 3) return key.slice(0, -1);
  return key;
}

function pluralizeDisplay(name, count) {
  const cleaned = canonical(name);
  if (!(count > 1)) return cleaned;
  const parts = cleaned.split(' ');
  if (parts.length !== 1) return cleaned;
  const word = parts[0];
  if (/s$/i.test(word) || /[^a-z]/i.test(word)) return cleaned;
  if (/(ch|sh|x|z|s)$/i.test(word)) return `${word}es`;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

function formatCount(count) {
  const rounded = Math.round(Number(count) * 10) / 10;
  if (!Number.isFinite(rounded)) return '0';
  if (Math.abs(rounded - Math.round(rounded)) < 0.001) return String(Math.round(rounded));
  return String(rounded);
}

function tallyLines(lines, options = {}) {
  const includeModifiers = options.includeModifiers !== false;
  const map = new Map();
  const order = [];

  function add(name, count, bucket) {
    const label = canonical(name);
    if (!label || !(count > 0)) return;
    const key = groupKey(label);
    let row = map.get(key);
    if (!row) {
      row = { key, name: label, count: 0, bucket };
      map.set(key, row);
      order.push(key);
    }
    row.count += count;
    if (label.length > row.name.length) row.name = label;
    if (bucket === 'item') row.bucket = 'item';
  }

  lines.forEach((line) => {
    if (line.done || line.countItem === false) return;
    add(line.name, lineQuantity(line), 'item');
  });

  if (includeModifiers) {
    lines.forEach((line) => {
      if (line.done) return;
      const qty = lineQuantity(line);
      (line.modifiers || []).forEach((mod) => {
        const name = typeof mod === 'string' ? mod : mod.name;
        if (isInstructionModifier(name)) return;
        add(name, qty, 'mod');
      });
    });
  }

  const rows = order.map((key) => map.get(key));
  rows.sort((a, b) => {
    if (a.bucket === b.bucket) return 0;
    return a.bucket === 'item' ? -1 : 1;
  });

  return rows.map((row) => ({
    name: pluralizeDisplay(row.name, row.count),
    count: Math.round(row.count * 10) / 10,
  }));
}

function filterWords(value) {
  return String(value || '')
    .split(',')
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);
}

function matchesStation(line, words) {
  if (!words.length) return true;
  const mods = (line.modifiers || [])
    .map((mod) => (typeof mod === 'string' ? mod : mod.name))
    .join(' ');
  const haystack = `${line.name || ''} ${mods}`.toLowerCase();
  return words.some((word) => haystack.includes(word));
}

function unitLabel(line) {
  if (!line.unitName || !line.unitQty) return '';
  const qty = Number(line.unitQty) / 1000;
  if (!Number.isFinite(qty) || qty <= 0) return '';
  return `${formatCount(qty)} ${line.unitName}`;
}

function groupLines(lines) {
  const groups = [];
  const index = new Map();
  lines.forEach((line) => {
    const mods = (line.modifiers || [])
      .map((mod) => canonical(typeof mod === 'string' ? mod : mod.name))
      .filter(Boolean);
    const key = [
      canonical(line.name).toLowerCase(),
      canonical(line.note).toLowerCase(),
      unitLabel(line).toLowerCase(),
      ...mods.map((mod) => mod.toLowerCase()).sort(),
    ].join('|');
    const qty = lineQuantity(line);
    const existing = index.get(key);
    if (existing) {
      existing.qty += qty;
      return;
    }
    const group = {
      qty,
      name: canonical(line.name),
      note: canonical(line.note),
      unit: unitLabel(line),
      modifiers: mods.map((name) => ({ name, instruction: isInstructionModifier(name) })),
    };
    index.set(key, group);
    groups.push(group);
  });
  return groups;
}

function serviceTone(label) {
  const value = canonical(label).toLowerCase();
  if (value.includes('deliv') || value.includes('doordash') || value.includes('door dash') || value.includes('ubereats') || value.includes('uber eats') || value.includes('grubhub')) return 'delivery';
  if (value.includes('pick')) return 'pickup';
  if (value.includes('go') || value.includes('take') || value.includes('carry')) return 'togo';
  return 'here';
}

function orderTone(order) {
  const tone = (order && order.serviceTone) || serviceTone(order && order.orderType);
  if (tone !== 'here') return tone;
  const title = canonical(order && order.title).toLowerCase();
  if (title.includes('doordash') || title.includes('door dash') || title.includes('ubereats') || title.includes('uber eats') || title.includes('grubhub')) return 'delivery';
  return 'here';
}

function selectedLabels(settings) {
  const raw = settings.printerLabels;
  const list = Array.isArray(raw) ? raw : [];
  return list.map((label) => canonical(label).toLowerCase()).filter(Boolean);
}

function hasLabel(labels, wanted) {
  return (labels || []).some((label) => wanted.includes(canonical(label).toLowerCase()));
}

function applyPrinterLabels(line, wanted) {
  if (!wanted.length) return { ...line, countItem: line.countItem !== false };
  if (hasLabel(line.labels, wanted)) return { ...line, countItem: true };
  const modifiers = (line.modifiers || []).filter((mod) => {
    const labels = typeof mod === 'string' ? [] : mod.labels;
    return hasLabel(labels, wanted);
  });
  if (!modifiers.length) return null;
  return { ...line, modifiers, countItem: false };
}

function stationQuantity(line) {
  const qty = lineQuantity(line);
  if (line.countItem !== false) return qty;
  const mods = (line.modifiers || []).filter((mod) => !isInstructionModifier(typeof mod === 'string' ? mod : mod.name));
  return mods.length ? qty * mods.length : 0;
}

function visibleLines(order, settings = {}) {
  const words = filterWords(settings.stationFilter);
  const wanted = selectedLabels(settings);
  return (order.lines || []).reduce((lines, line) => {
    if (line.refunded || line.hidden || line.fee || line.exchanged) return lines;
    if (!canonical(line.name)) return lines;
    const routed = applyPrinterLabels(line, wanted);
    if (!routed || !matchesStation(routed, words)) return lines;
    lines.push(routed);
    return lines;
  }, []);
}

function lineKitchenTime(line, order) {
  const opened = Number(order.createdTime) || 0;
  const status = order.kdsStatus && line.id ? order.kdsStatus[String(line.id)] : null;
  const requestedAt = status && Number(status.requestedAt);
  if (requestedAt) return requestedAt;
  const created = Number(line.createdTime) || 0;
  const client = Number(line.clientCreatedTime) || 0;
  const afterOpen = [created, client].filter((time) => time > opened + 1500);
  if (afterOpen.length) return Math.min(...afterOpen);
  const any = [created, client].filter((time) => time > 0);
  if (any.length) return Math.min(...any);
  return opened;
}

function lineFinishedBefore(order, line, before) {
  const sent = lineKitchenTime(line, order);
  const refiredAt = Number(order.kdsRefiredAt) || 0;
  if (refiredAt && sent && sent <= refiredAt && refiredAt < before) return true;
  const entry = order.kdsStatus && line.id ? order.kdsStatus[String(line.id)] : null;
  if (statusName(entry) === 'ready') {
    const at = Number(entry.at) || 0;
    return at === 0 || at <= before;
  }
  const completedAt = Number(order.kdsCompletedAt) || 0;
  if (completedAt && completedAt < before && sent && sent <= completedAt + 1500) return true;
  return false;
}

function kitchenTime(order, lines) {
  const stamped = (lines || [])
    .map((line) => ({ line, time: lineKitchenTime(line, order) }))
    .filter((item) => item.time > 0)
    .sort((a, b) => a.time - b.time);
  if (!stamped.length) return Number(order.createdTime) || 0;
  let start = stamped[0].time;
  for (let index = 1; index < stamped.length; index += 1) {
    const sentAt = stamped[index].time;
    const earlier = [];
    const sameWave = [];
    stamped.slice(0, index).forEach((item) => {
      if (item.time + 1500 < sentAt) earlier.push(item);
      else sameWave.push(item);
    });
    if (!earlier.length || sameWave.length) continue;
    if (earlier.every((item) => lineFinishedBefore(order, item.line, sentAt))) start = sentAt;
  }
  return start;
}

function prepareTicket(order, settings = {}) {
  const lines = visibleLines(order, settings).map((line) => ({ ...line, unit: unitLabel(line) }));
  const includeModifiers = settings.includeModifiers !== false;
  const itemCount = lines.reduce((sum, line) => sum + stationQuantity(line), 0);
  return {
    id: order.id,
    title: order.title,
    orderType: order.orderType || '',
    serviceTone: orderTone(order),
    serverName: order.serverName || '',
    note: order.note || '',
    createdTime: kitchenTime(order, lines),
    modifiedTime: order.modifiedTime || 0,
    paymentState: order.paymentState || '',
    state: order.state || 'open',
    itemCount,
    lines,
    groups: groupLines(lines),
    tally: tallyLines(lines, { includeModifiers }),
  };
}

function orderRevision(order) {
  return (order.lines || [])
    .filter((line) => line && !line.refunded && !line.hidden && !line.fee && !line.exchanged)
    .map((line) => {
      const mods = (line.modifiers || []).map((mod) => (typeof mod === 'string' ? mod : mod.name)).join(',');
      return `${line.id || ''}:${line.qty}:${line.name}:${line.note || ''}:${mods}`;
    })
    .sort()
    .join('|');
}

function eventKind(type) {
  const name = String(type || '').toLowerCase().split('.').pop();
  if (name === 'ready') return 'ready';
  if (name === 'requested') return 'requested';
  if (name === 'completed' || name === 'complete' || name === 'bumped' || name === 'fulfilled' || name === 'order_completed') return 'completed';
  return '';
}

function fulfillmentCompletedAt(event) {
  if (!event || eventKind(event.type) !== 'completed') return 0;
  return Number(event.createdTime || event.clientCreatedTime || 0);
}

function kitchenStatus(events) {
  const latest = new Map();
  const completedAt = {};
  (events || []).forEach((event) => {
    const orderId = String(event.orderId || '');
    const lineId = String(event.lineItemId || '');
    const kind = eventKind(event.type);
    const at = Number(event.createdTime || event.clientCreatedTime || 0);
    const sequence = Number(event.clientCreatedTime) || at;
    if (orderId && kind === 'completed' && at >= (completedAt[orderId] || 0)) completedAt[orderId] = at;
    if (!orderId || !lineId || (kind !== 'ready' && kind !== 'requested')) return;
    const key = `${orderId}:${lineId}`;
    const prev = latest.get(key) || { at: 0, status: '', requestedAt: 0, sequence: 0 };
    const next = { ...prev };
    if (kind === 'requested' && at) next.requestedAt = next.requestedAt ? Math.min(next.requestedAt, at) : at;
    if (!prev.sequence || sequence > prev.sequence || (sequence === prev.sequence && kind === 'ready')) {
      next.sequence = sequence;
      next.at = at || sequence;
      next.status = kind === 'ready' ? 'ready' : 'requested';
    }
    latest.set(key, next);
  });
  const byOrder = {};
  latest.forEach((value, key) => {
    const split = key.indexOf(':');
    const orderId = key.slice(0, split);
    const lineId = key.slice(split + 1);
    if (!byOrder[orderId]) byOrder[orderId] = {};
    byOrder[orderId][lineId] = { status: value.status, at: value.at, requestedAt: value.requestedAt || 0 };
  });
  return { byOrder, completedAt };
}

function statusName(entry) {
  if (!entry) return '';
  return typeof entry === 'string' ? entry : entry.status;
}

function wholeTicketDone(order, settings = {}) {
  const completedAt = Number(order.kdsCompletedAt) || 0;
  if (!completedAt) return false;
  const lines = visibleLines(order, settings).filter((line) => line.id);
  if (!lines.length) return false;
  const latestSend = lines.reduce((max, line) => Math.max(max, lineKitchenTime(line, order)), 0);
  return completedAt + 1500 >= latestSend;
}

function stationDone(order, settings = {}) {
  if (wholeTicketDone(order, settings)) return true;
  const status = order.kdsStatus || {};
  const tracked = visibleLines(order, settings).filter((line) => line.id && statusName(status[line.id]));
  return tracked.length > 0 && tracked.every((line) => statusName(status[line.id]) === 'ready');
}

function readyAt(order, settings = {}) {
  if (wholeTicketDone(order, settings)) return Number(order.kdsCompletedAt) || 0;
  const status = order.kdsStatus || {};
  const tracked = visibleLines(order, settings).filter((line) => line.id && statusName(status[line.id]));
  if (!tracked.length || tracked.some((line) => statusName(status[line.id]) !== 'ready')) return 0;
  return tracked.reduce((max, line) => Math.max(max, Number(status[line.id] && status[line.id].at) || 0), 0);
}

function closeTime(order, mark, settings = {}) {
  if (mark && (mark.status === 'reopened' || mark.reopened)) return 0;
  if (mark && mark.closedAt) return Number(mark.closedAt);
  if (mark && mark.status === 'bumped' && mark.at) return Number(mark.at);
  const finished = readyAt(order, settings);
  if (finished) return finished;
  if (String(order.state || '') === 'locked') return Number(order.modifiedTime) || Number(order.createdTime) || 0;
  return 0;
}

function freezeClosedTimes(orders, bumps, settings = {}, now = Date.now()) {
  const next = { ...bumps };
  let changed = false;
  (orders || []).forEach((order) => {
    const mark = next[order.id];
    if (mark && (mark.status === 'reopened' || mark.reopened)) return;
    const bumped = Boolean(mark && mark.status === 'bumped');
    const registerClosed = String(order.state || 'open') === 'locked';
    const kitchenDone = order.kdsStatus ? stationDone(order, settings) : Boolean(order.kitchenDone);
    if (!(bumped || registerClosed || kitchenDone)) return;
    if (mark && mark.closedAt) return;
    const at = closeTime(order, mark, settings) || now;
    next[order.id] = { ...(mark || {}), closedAt: at };
    changed = true;
  });
  return { bumps: next, changed };
}

function applyKitchenStatus(orders, events, settings = {}) {
  const parsed = Array.isArray(events) ? kitchenStatus(events) : null;
  const byOrder = parsed && parsed.byOrder;
  const completedAt = parsed && parsed.completedAt || {};
  return (orders || []).map((order) => {
    const fromEvents = Number(completedAt[order.id]) || 0;
    const fromOrder = fulfillmentCompletedAt(order.fulfillmentEvent);
    const next = {
      ...order,
      kdsStatus: byOrder ? (byOrder[order.id] || {}) : (order.kdsStatus || {}),
      kdsCompletedAt: Math.max(fromEvents, fromOrder),
    };
    next.kitchenDone = stationDone(next, settings);
    return next;
  });
}

function reconcileBumps(orders, bumps) {
  const next = { ...bumps };
  let changed = false;
  orders.forEach((order) => {
    let mark = next[order.id];
    if (!mark) return;
    if (mark.done && typeof mark.done === 'object') {
      const live = new Set((order.lines || []).map((line) => line && String(line.id || '')).filter(Boolean));
      const done = {};
      Object.keys(mark.done).forEach((id) => {
        if (live.has(id)) done[id] = mark.done[id];
      });
      if (Object.keys(done).length !== Object.keys(mark.done).length) {
        mark = { ...mark };
        if (Object.keys(done).length) mark.done = done;
        else delete mark.done;
        changed = true;
      }
    }
    if (mark.status === 'bumped' && mark.revision && mark.revision !== orderRevision(order)) {
      const refiredAt = Number(mark.closedAt || mark.at) || 0;
      const done = mark.done && Object.keys(mark.done).length ? mark.done : null;
      mark = {};
      if (done) mark.done = done;
      if (refiredAt) mark.refiredAt = refiredAt;
      changed = true;
    }
    if (!mark || (!mark.status && !(mark.done && Object.keys(mark.done).length) && !mark.closedAt && !mark.refiredAt)) {
      delete next[order.id];
      changed = true;
      return;
    }
    if (next[order.id] !== mark) next[order.id] = mark;
  });
  return { bumps: next, changed };
}

function withDone(ticket, order, mark, settings = {}) {
  const local = mark && mark.done && typeof mark.done === 'object' ? mark.done : {};
  const status = order.kdsStatus || {};
  const lines = (ticket.lines || []).map((line) => {
    const id = String(line.id || '');
    const entry = status[id];
    const ready = statusName(entry) === 'ready';
    const markedAt = Number(local[id]) || 0;
    const readyAt = ready ? Number(entry && entry.at) || 0 : 0;
    return {
      ...line,
      done: Boolean(id && (local[id] || ready)),
      doneAt: markedAt || readyAt,
    };
  });
  const firstAt = lines.reduce((min, line) => {
    const at = line.done && Number(line.doneAt) || 0;
    if (!at) return min;
    return min && min < at ? min : at;
  }, 0);
  lines.forEach((line) => {
    const at = line.done && Number(line.doneAt) || 0;
    line.doneGap = at && firstAt && at > firstAt ? at - firstAt : 0;
  });
  return {
    ...ticket,
    lines,
    groups: groupLines(lines),
    tally: tallyLines(lines, { includeModifiers: settings.includeModifiers !== false }),
  };
}

function settingsForBoard(settings = {}) {
  if (settings.mode !== 'demo') return settings;
  const { DEMO_LABELS } = require('./demo');
  const allowed = new Set((DEMO_LABELS || []).map((label) => canonical(label).toLowerCase()));
  const printerLabels = (Array.isArray(settings.printerLabels) ? settings.printerLabels : [])
    .filter((label) => allowed.has(canonical(label).toLowerCase()));
  return { ...settings, printerLabels };
}

function startOfLocalDay(now) {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function lookbackHoursValue(settings) {
  return Math.min(72, Math.max(1, Number(settings && settings.lookbackHours) || 18));
}

function closedSince(settings = {}, now = Date.now()) {
  if (settings.closedWindow === 'hours') return now - lookbackHoursValue(settings) * 60 * 60 * 1000;
  return startOfLocalDay(now);
}

function orderLookbackHours(settings = {}, now = Date.now()) {
  const hours = lookbackHoursValue(settings);
  if (settings.closedWindow === 'hours') return hours;
  const todayHours = Math.max(1, Math.ceil((now - startOfLocalDay(now)) / (60 * 60 * 1000)));
  return Math.min(72, Math.max(hours, todayHours));
}

function boardTickets(orders, bumps, settings = {}, now = Date.now()) {
  const active = [];
  const closed = [];
  orders.forEach((order) => {
    const mark = bumps[order.id];
    const bumped = Boolean(mark && mark.status === 'bumped');
    const registerClosed = String(order.state || 'open') === 'locked';
    const paidHere = registerClosed && orderTone(order) === 'here';
    const refiredAt = Number(mark && mark.refiredAt) || 0;
    const timed = refiredAt ? { ...order, kdsRefiredAt: refiredAt } : order;
    const kitchenDone = timed.kdsStatus ? stationDone(timed, settings) : Boolean(timed.kitchenDone);
    const reopened = Boolean(mark && (mark.status === 'reopened' || mark.reopened));
    const inClosed = bumped || ((paidHere || kitchenDone) && !reopened);
    const ticket = withDone(prepareTicket(timed, inClosed ? { ...settings, stationFilter: '' } : settings), timed, mark, settings);
    if (inClosed) {
      closed.push({ ...ticket, bumped, registerClosed, kitchenDone, closedAt: closeTime(order, mark, settings) });
      return;
    }
    if (!ticket.groups.length) return;
    active.push({ ...ticket, held: Boolean(mark && mark.status === 'held') });
  });
  active.sort((a, b) => Number(a.held) - Number(b.held) || a.createdTime - b.createdTime);
  closed.sort((a, b) => b.createdTime - a.createdTime);
  const windowed = settings.closedWindow === 'today' || settings.closedWindow === 'hours'
    ? closed.filter((ticket) => (Number(ticket.closedAt) || Number(ticket.createdTime) || 0) >= closedSince(settings, now))
    : closed;
  return { active, closed: windowed };
}

function arrivedTicketIds(seen, orders, bumps, settings, primed) {
  const board = boardTickets(orders || [], bumps || {}, settingsForBoard(settings || {}));
  const active = board.active.map((ticket) => ticket.id);
  const closed = board.closed.map((ticket) => ticket.id);
  if (!primed) {
    active.forEach((id) => seen.add(id));
    closed.forEach((id) => seen.add(id));
    return [];
  }
  const fresh = active.filter((id) => !seen.has(id));
  active.forEach((id) => seen.add(id));
  closed.forEach((id) => seen.add(id));
  return fresh;
}

function tallySentence(rows) {
  return rows.map((row) => `${formatCount(row.count)} ${row.name}`).join(', ');
}

module.exports = {
  canonical,
  lineQuantity,
  isInstructionModifier,
  tallyLines,
  prepareTicket,
  orderRevision,
  applyKitchenStatus,
  reconcileBumps,
  freezeClosedTimes,
  settingsForBoard,
  closedSince,
  orderLookbackHours,
  boardTickets,
  arrivedTicketIds,
  formatCount,
  tallySentence,
  serviceTone,
  collectLabels,
};

function collectLabels(orders) {
  const names = new Set();
  (orders || []).forEach((order) => {
    (order.lines || []).forEach((line) => {
      (line.labels || []).forEach((label) => {
        const cleaned = canonical(label);
        if (cleaned) names.add(cleaned);
      });
      (line.modifiers || []).forEach((mod) => {
        const labels = typeof mod === 'string' ? [] : mod.labels;
        (labels || []).forEach((label) => {
          const cleaned = canonical(label);
          if (cleaned) names.add(cleaned);
        });
      });
    });
  });
  return [...names].sort((a, b) => a.localeCompare(b));
}
