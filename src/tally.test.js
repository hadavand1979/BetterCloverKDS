const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareTicket, tallyLines, reconcileBumps, freezeClosedTimes, boardTickets, settingsForBoard, isInstructionModifier, orderRevision, applyKitchenStatus, orderLookbackHours, arrivedTicketIds } = require('./tally');
const { createDemoOrders } = require('./demo');
const { normalizeOrder } = require('./clover');

test('a 10-item ticket tallies plates first and fries from every item', () => {
  const ticket = prepareTicket(createDemoOrders(1_700_000_000_000)[0], { includeModifiers: true });
  assert.equal(ticket.itemCount, 10);
  assert.deepEqual(
    ticket.tally.map((row) => [row.name, row.count]),
    [
      ['Burgers', 4],
      ['Chicken Fingers', 2],
      ['Steak and Cheese', 2],
      ['Steaks', 2],
      ['Fries', 10],
    ],
  );
  assert.equal(ticket.groups.length, 5);
  assert.equal(ticket.groups[0].qty, 1);
  assert.equal(ticket.groups[0].modifiers.some((mod) => mod.name === 'NO onion' && mod.instruction), true);
  assert.equal(ticket.groups[1].qty, 3);
  assert.equal(ticket.tally.some((row) => row.name === 'Medium'), false);
  assert.equal(ticket.tally.some((row) => /onion/i.test(row.name)), false);
});

test('prep instructions stay off the tally', () => {
  assert.equal(isInstructionModifier('NO onion'), true);
  assert.equal(isInstructionModifier('Medium'), true);
  assert.equal(isInstructionModifier('Fries'), false);
  const rows = tallyLines([
    { name: 'Burger', qty: 1, modifiers: [{ name: 'NO onion' }, { name: 'Fries' }] },
  ]);
  assert.deepEqual(rows.map((row) => row.name), ['Burger', 'Fries']);
});

test('Burger and Burgers count as one group', () => {
  const rows = tallyLines([
    { name: 'Burger', qty: 1, modifiers: [] },
    { name: 'Burgers', qty: 2, modifiers: [] },
  ]);
  assert.deepEqual(rows, [{ name: 'Burgers', count: 3 }]);
});

test('summary can count nachos alone or with the items under them', () => {
  const lines = [{
    name: 'Nachos',
    qty: 1,
    modifiers: ['Lettuce', 'Tomato', 'Red Onion', 'Salsa', 'Sour Cream', 'Queso', 'NO onion'].map((name) => ({ name })),
  }];
  assert.deepEqual(
    tallyLines(lines, { includeModifiers: true }).map((row) => row.name),
    ['Nachos', 'Lettuce', 'Tomato', 'Red Onion', 'Salsa', 'Sour Cream', 'Queso'],
  );
  assert.deepEqual(tallyLines(lines, { includeModifiers: false }).map((row) => row.name), ['Nachos']);
});

test('turning off sides leaves the plate counts', () => {
  const ticket = prepareTicket(createDemoOrders(0)[0], { includeModifiers: false });
  assert.deepEqual(
    ticket.tally.map((row) => row.name),
    ['Burgers', 'Chicken Fingers', 'Steak and Cheese', 'Steaks'],
  );
});

test('a saved Clover printer label does not hide the sample kitchen', () => {
  const orders = createDemoOrders(0);
  const board = boardTickets(orders, {}, settingsForBoard({ mode: 'demo', includeModifiers: true, printerLabels: ['KDS'] }));
  assert.deepEqual(board.active.map((ticket) => ticket.title), ['Table 12', 'Order 55', 'Pickup 18', 'Maya']);
  const grill = boardTickets(orders, {}, settingsForBoard({ mode: 'demo', includeModifiers: true, printerLabels: ['KDS', 'Grill'] }));
  assert.deepEqual(grill.active.map((ticket) => ticket.title), ['Table 12', 'Maya']);
});

test('a printer label keeps that station and a fry label counts only the sides', () => {
  const orders = createDemoOrders(0);
  const grill = prepareTicket(orders[0], { includeModifiers: true, printerLabels: ['Grill'] });
  assert.equal(grill.itemCount, 10);
  assert.deepEqual(
    grill.tally.map((row) => [row.name, row.count]),
    [
      ['Burgers', 4],
      ['Chicken Fingers', 2],
      ['Steak and Cheese', 2],
      ['Steaks', 2],
      ['Fries', 10],
    ],
  );
  const fry = prepareTicket(orders[0], { includeModifiers: true, printerLabels: ['Fry'] });
  assert.equal(fry.itemCount, 10);
  assert.deepEqual(fry.tally.map((row) => [row.name, row.count]), [['Fries', 10]]);
  const bar = prepareTicket(orders[2], { printerLabels: ['Bar'] });
  assert.deepEqual(bar.tally.map((row) => [row.name, row.count]), [['Sodas', 2]]);
  const hidden = boardTickets(orders, {}, { printerLabels: ['Cold'] });
  assert.deepEqual(hidden.active.map((ticket) => ticket.title), ['Pickup 18']);
});

test('a station filter keeps matching plates and their sides', () => {
  const ticket = prepareTicket(createDemoOrders(0)[0], {
    includeModifiers: true,
    stationFilter: 'steak',
  });
  assert.deepEqual(
    ticket.tally.map((row) => [row.name, row.count]),
    [
      ['Steak and Cheese', 2],
      ['Steaks', 2],
      ['Fries', 4],
    ],
  );
});

test('Clover payloads group line items and skip refunded or fee lines', () => {
  const order = normalizeOrder({
    id: 'ABC12345',
    state: 'open',
    title: '',
    createdTime: 100,
    modifiedTime: 100,
    lineItems: {
      elements: [
        {
          id: '1',
          name: 'Burger',
          refunded: false,
          item: { tags: { elements: [{ name: 'Grill' }] } },
          modifications: { elements: [{ name: 'Fries', modifier: { tags: { elements: [{ name: 'Fry' }] } } }] },
        },
        {
          id: '2',
          name: 'Burger',
          refunded: 'true',
          modifications: { elements: [{ name: 'Fries' }] },
        },
        { id: '3', name: 'Service Fee', isOrderFee: 'true' },
      ],
    },
    orderType: { label: 'To Go' },
    employee: { name: 'Sam' },
  });
  const ticket = prepareTicket(order, { includeModifiers: true });
  assert.equal(ticket.title, 'Order 2345');
  assert.equal(ticket.serverName, 'Sam');
  assert.equal(ticket.serviceTone, 'togo');
  assert.equal(ticket.itemCount, 1);
  assert.deepEqual(order.lines[0].labels, ['Grill']);
  assert.deepEqual(order.lines[0].modifiers[0].labels, ['Fry']);
  assert.deepEqual(
    ticket.tally.map((row) => [row.name, row.count]),
    [
      ['Burger', 1],
      ['Fries', 1],
    ],
  );
});

test('a bar tab clock starts when the food reaches the kitchen', () => {
  const opened = 1_000;
  const sent = 50_000;
  const stamped = normalizeOrder({
    id: 'tab',
    state: 'open',
    title: '16 - Main Bar',
    createdTime: opened,
    lineItems: {
      elements: [
        { id: 'burger', name: 'Classic Burger', createdTime: opened, clientCreatedTime: sent },
      ],
    },
  });
  assert.equal(prepareTicket(stamped, {}).createdTime, sent);

  const fired = applyKitchenStatus([
    normalizeOrder({
      id: 'tab2',
      state: 'open',
      title: 'Order 7DXA',
      createdTime: opened,
      lineItems: {
        elements: [
          { id: 'burger', name: 'Classic Burger', createdTime: opened, clientCreatedTime: opened, item: { tags: { elements: [{ name: 'KDS' }] } } },
          { id: 'soda', name: 'Soda', createdTime: opened, clientCreatedTime: opened, item: { tags: { elements: [{ name: 'Bar' }] } } },
        ],
      },
    }),
  ], [
    { orderId: 'tab2', lineItemId: 'soda', type: 'com.clover.kds.REQUESTED', createdTime: opened },
    { orderId: 'tab2', lineItemId: 'burger', type: 'com.clover.kds.REQUESTED', createdTime: sent },
    { orderId: 'tab2', lineItemId: 'burger', type: 'com.clover.kds.READY', createdTime: sent + 10_000 },
  ]);
  const ticket = prepareTicket(fired[0], { printerLabels: ['KDS'] });
  assert.equal(ticket.createdTime, sent);
  assert.equal(ticket.lines.some((line) => line.name === 'Soda'), false);
});

test('the clock starts when the kitchen items are added', () => {
  const order = normalizeOrder({
    id: 'TABLE201',
    state: 'open',
    title: '201 - Main Dining Room',
    createdTime: 1_000,
    modifiedTime: 50_000,
    lineItems: {
      elements: [
        { id: 'drink', name: 'Soda', createdTime: 1_000, item: { tags: { elements: [{ name: 'Bar' }] } } },
        { id: 'food', name: 'Wings', createdTime: 48_000, item: { tags: { elements: [{ name: 'KDS' }] } } },
      ],
    },
  });
  const ticket = prepareTicket(order, { printerLabels: ['KDS'], includeModifiers: true });
  assert.equal(ticket.createdTime, 48_000);
  assert.equal(ticket.itemCount, 1);
  const board = boardTickets([order], {}, { printerLabels: ['KDS'] });
  assert.equal(board.active[0].createdTime, 48_000);
});

test('marking one item done leaves the ticket open and crosses that item off', () => {
  const order = {
    id: 'table',
    state: 'open',
    title: '201',
    createdTime: 1_000,
    lines: [
      { id: 'wings', name: 'Wings', qty: 1, modifiers: [] },
      { id: 'steak', name: 'Sirloin', qty: 1, modifiers: [] },
    ],
  };
  const marked = boardTickets([order], { table: { done: { wings: 5_000 } } }, {});
  assert.equal(marked.active.length, 1);
  assert.equal(marked.active[0].lines.find((line) => line.id === 'wings').done, true);
  assert.equal(marked.active[0].lines.find((line) => line.id === 'wings').doneAt, 5_000);
  assert.equal(marked.active[0].lines.find((line) => line.id === 'steak').done, false);
  assert.equal(marked.active[0].lines.find((line) => line.id === 'steak').doneAt, 0);
  assert.equal(marked.active[0].lines.find((line) => line.id === 'wings').doneGap, 0);
  assert.deepEqual(marked.active[0].tally.map((row) => row.name), ['Sirloin']);
  assert.deepEqual(
    tallyLines([
      { name: 'Hot Pepper Cheese Balls', qty: 1, done: true, modifiers: [{ name: 'Ranch' }] },
      { name: 'Applemen Special Burger', qty: 1, modifiers: [{ name: 'Fries' }] },
    ]).map((row) => row.name),
    ['Applemen Special Burger', 'Fries'],
  );
  const changed = reconcileBumps(
    [{ ...order, lines: [order.lines[1]] }],
    { table: { status: 'bumped', at: 9, revision: 'old', done: { wings: 5_000, steak: 6_000 } } },
  );
  assert.deepEqual(changed.bumps.table, { done: { steak: 6_000 }, refiredAt: 9 });
});

test('later finished items show the gap from the first one', () => {
  const order = {
    id: 'table',
    state: 'open',
    title: '201',
    createdTime: 1_000,
    lines: [
      { id: 'wings', name: 'Wings', qty: 1, modifiers: [] },
      { id: 'steak', name: 'Sirloin', qty: 1, modifiers: [] },
      { id: 'fries', name: 'Fries', qty: 1, modifiers: [] },
    ],
  };
  const first = 5_000;
  const marked = boardTickets([order], {
    table: {
      done: {
        steak: first,
        wings: first + 4 * 60_000,
        fries: first + 11 * 60_000,
      },
    },
  }, {});
  const lines = marked.active[0].lines;
  assert.equal(lines.find((line) => line.id === 'steak').doneGap, 0);
  assert.equal(lines.find((line) => line.id === 'wings').doneGap, 4 * 60_000);
  assert.equal(lines.find((line) => line.id === 'fries').doneGap, 11 * 60_000);
});

test('a bumped ticket stays completed until its items change', () => {
  const order = {
    id: 'a',
    modifiedTime: 9000,
    lines: [{ id: '1', name: 'Burger', qty: 1, modifiers: [] }],
  };
  const revision = orderRevision(order);
  const same = reconcileBumps([order], { a: { status: 'bumped', at: 1000, revision } });
  assert.equal(same.changed, false);
  assert.equal(same.bumps.a.status, 'bumped');
  const changedOrder = { ...order, lines: [...order.lines, { id: '2', name: 'Fries', qty: 1, modifiers: [] }] };
  const next = reconcileBumps([changedOrder], { a: { status: 'bumped', at: 1000, revision } });
  assert.equal(next.changed, true);
  assert.deepEqual(next.bumps, { a: { refiredAt: 1000 } });
});

test('a ticket leaves the open board once every kitchen item is ready', () => {
  const order = {
    id: 'k',
    state: 'open',
    title: 'Table 8',
    createdTime: 5,
    lines: [
      { id: 'a', name: 'Burger', qty: 1, modifiers: [] },
      { id: 'b', name: 'Fries', qty: 1, modifiers: [] },
    ],
  };
  const events = [
    { orderId: 'k', lineItemId: 'a', type: 'com.clover.kds.REQUESTED', createdTime: 1 },
    { orderId: 'k', lineItemId: 'b', type: 'com.clover.kds.REQUESTED', createdTime: 1 },
    { orderId: 'k', lineItemId: 'a', type: 'com.clover.kds.READY', createdTime: 2 },
  ];
  const working = boardTickets(applyKitchenStatus([order], events), {}, {});
  assert.deepEqual(working.active.map((ticket) => ticket.id), ['k']);
  const doneEvents = events.concat({ orderId: 'k', lineItemId: 'b', type: 'com.clover.kds.READY', createdTime: 3 });
  const done = boardTickets(applyKitchenStatus([order], doneEvents), {}, {});
  assert.equal(done.active.length, 0);
  assert.equal(done.closed[0].kitchenDone, true);
  const recalled = boardTickets(applyKitchenStatus([order], doneEvents), { k: { status: 'reopened', at: 4 } }, {});
  assert.deepEqual(recalled.active.map((ticket) => ticket.id), ['k']);
});

test('bumping the whole ticket clears items that were not marked ready', () => {
  const order = {
    id: 'table',
    state: 'open',
    title: '403 - Main Dining Room',
    createdTime: 1_000,
    fulfillmentEvent: { type: 'com.clover.kds.COMPLETED', createdTime: 9_000 },
    lines: [
      { id: 'cheese', name: 'Hot Pepper Cheese Balls', qty: 1, modifiers: [], createdTime: 2_000 },
      { id: 'nachos', name: 'Nachos Supreme', qty: 1, modifiers: [], createdTime: 2_000 },
    ],
  };
  const events = [
    { orderId: 'table', lineItemId: 'cheese', type: 'com.clover.kds.REQUESTED', createdTime: 2_000 },
    { orderId: 'table', lineItemId: 'nachos', type: 'com.clover.kds.REQUESTED', createdTime: 2_000 },
    { orderId: 'table', lineItemId: 'cheese', type: 'com.clover.kds.READY', createdTime: 5_000 },
    { orderId: 'table', type: 'com.clover.kds.COMPLETED', createdTime: 9_000 },
  ];
  const bumped = boardTickets(applyKitchenStatus([order], events), {}, {});
  assert.equal(bumped.active.length, 0);
  assert.equal(bumped.closed[0].kitchenDone, true);
  assert.equal(bumped.closed[0].closedAt, 9_000);

  const refired = {
    ...order,
    lines: order.lines.concat({ id: 'pickle', name: 'Pickle Nickel', qty: 1, modifiers: [], createdTime: 12_000 }),
  };
  const back = boardTickets(applyKitchenStatus([refired], events), {}, {});
  assert.deepEqual(back.active.map((ticket) => ticket.id), ['table']);
});

test('a ready mark saved in the same batch is not replaced by the send', () => {
  const order = {
    id: 'table',
    state: 'open',
    title: '403 - Main Dining Room',
    createdTime: 1_000,
    lines: [
      { id: 'cheese', name: 'Hot Pepper Cheese Balls', qty: 1, modifiers: [], createdTime: 5_000 },
      { id: 'nachos', name: 'Nachos Supreme', qty: 1, modifiers: [], createdTime: 5_000 },
      { id: 'pickle', name: 'Pickle Nickel', qty: 1, modifiers: [], createdTime: 5_000 },
    ],
  };
  const sent = 8_000;
  const events = ['cheese', 'nachos', 'pickle'].flatMap((id) => [
    { orderId: 'table', lineItemId: id, type: 'com.clover.kds.READY', createdTime: sent, clientCreatedTime: 4_000 },
    { orderId: 'table', lineItemId: id, type: 'com.clover.kds.REQUESTED', createdTime: sent, clientCreatedTime: 2_000 },
  ]);
  const bumped = boardTickets(applyKitchenStatus([order], events), {}, {});
  assert.equal(bumped.active.length, 0);
  assert.equal(bumped.closed[0].kitchenDone, true);
  const refired = events.concat({
    orderId: 'table',
    lineItemId: 'pickle',
    type: 'com.clover.kds.REQUESTED',
    createdTime: 9_000,
    clientCreatedTime: 9_000,
  });
  const back = boardTickets(applyKitchenStatus([order], refired), {}, {});
  assert.deepEqual(back.active.map((ticket) => ticket.title), ['403 - Main Dining Room']);
});

test('drinks still requested on the check do not keep a finished station ticket open', () => {
  const order = {
    id: 'table',
    state: 'open',
    title: '12 - Main Bar',
    createdTime: 5,
    lines: [
      { id: 'food', name: 'Steak and Cheese Sub', qty: 1, modifiers: [], labels: ['KDS'] },
      { id: 'side', name: 'Macaroni Salad', qty: 1, modifiers: [], labels: ['KDS'] },
      { id: 'drink', name: 'Ketel One', qty: 1, modifiers: [], labels: ['Bar'] },
    ],
  };
  const events = [
    { orderId: 'table', lineItemId: 'food', type: 'com.clover.kds.READY', createdTime: 2 },
    { orderId: 'table', lineItemId: 'side', type: 'com.clover.kds.READY', createdTime: 2 },
    { orderId: 'table', lineItemId: 'drink', type: 'com.clover.kds.REQUESTED', createdTime: 3 },
  ];
  const settings = { printerLabels: ['KDS'] };
  const board = boardTickets(applyKitchenStatus([order], events, settings), {}, settings);
  assert.equal(board.active.length, 0);
  assert.equal(board.closed[0].kitchenDone, true);
});

test('a closed ticket keeps the time it took to finish', () => {
  const order = {
    id: 'c',
    state: 'locked',
    title: 'Table 5',
    createdTime: 1000,
    modifiedTime: 61000,
    lines: [{ name: 'Burger', qty: 1, modifiers: [] }],
  };
  assert.equal(boardTickets([order], {}, {}).closed[0].closedAt, 61000);
  const frozen = freezeClosedTimes([order], {}, {}, 999000);
  assert.equal(frozen.bumps.c.closedAt, 61000);
  const moved = { ...order, modifiedTime: 200000 };
  assert.equal(boardTickets([moved], frozen.bumps, {}).closed[0].closedAt, 61000);
});

test('hidden Clover orders are left off the board', () => {
  assert.equal(normalizeOrder({ id: 'x', state: null, lineItems: { elements: [{ name: 'Burger' }] } }), null);
  const locked = normalizeOrder({ id: 'z', state: 'locked', title: 'Table 9', lineItems: { elements: [{ name: 'Burger' }] } });
  assert.equal(locked.state, 'locked');
});

test('today keeps closed tickets from this calendar day and hours can include yesterday', () => {
  const now = new Date(2026, 10, 22, 10, 0, 0).getTime();
  const yesterday = new Date(2026, 10, 21, 20, 0, 0).getTime();
  const today = new Date(2026, 10, 22, 9, 0, 0).getTime();
  const line = { name: 'Burger', qty: 1, modifiers: [] };
  const orders = [
    { id: 'old', state: 'locked', title: 'Yesterday', createdTime: yesterday, modifiedTime: yesterday, lines: [line] },
    { id: 'open', state: 'open', title: 'Still open', createdTime: yesterday, modifiedTime: yesterday, lines: [line] },
    { id: 'fresh', state: 'locked', title: 'Today', createdTime: today, modifiedTime: today, lines: [line] },
  ];
  const day = boardTickets(orders, {}, { closedWindow: 'today' }, now);
  assert.deepEqual(day.closed.map((ticket) => ticket.id), ['fresh']);
  assert.deepEqual(day.active.map((ticket) => ticket.id), ['open']);
  const hours = boardTickets(orders, {}, { closedWindow: 'hours', lookbackHours: 18 }, now);
  assert.deepEqual(hours.closed.map((ticket) => ticket.id), ['fresh', 'old']);
  const late = new Date(2026, 10, 22, 23, 0, 0).getTime();
  assert.equal(orderLookbackHours({ closedWindow: 'today', lookbackHours: 18 }, late), 23);
  assert.equal(orderLookbackHours({ closedWindow: 'hours', lookbackHours: 18 }, late), 18);
});

test('closed orders stay off the open board until they are made active', () => {
  const open = {
    id: 'o',
    state: 'open',
    title: 'Table 1',
    createdTime: 1,
    modifiedTime: 1,
    lines: [{ name: 'Steak', qty: 1, modifiers: [] }],
  };
  const locked = {
    id: 'c',
    state: 'locked',
    title: 'Table 9',
    createdTime: 2,
    modifiedTime: 2,
    lines: [{ name: 'Fries', qty: 2, modifiers: [] }],
  };
  const first = boardTickets([open, locked], {}, { stationFilter: 'steak' });
  assert.deepEqual(first.active.map((ticket) => ticket.id), ['o']);
  assert.deepEqual(first.closed.map((ticket) => ticket.id), ['c']);
  assert.equal(first.closed[0].lines.length, 1);

  const reopened = boardTickets([open, locked], { c: { status: 'reopened', at: 3 } }, {});
  assert.deepEqual(reopened.active.map((ticket) => ticket.id), ['o', 'c']);
  assert.equal(reopened.closed.length, 0);

  const held = boardTickets([locked], { c: { status: 'held', at: 4, reopened: true } });
  assert.equal(held.active[0].held, true);
  assert.equal(held.closed.length, 0);

  const bumped = boardTickets([open], { o: { status: 'bumped', at: 9 } });
  assert.equal(bumped.active.length, 0);
  assert.equal(bumped.closed[0].bumped, true);
});

test('a new open ticket chimes once, and another station stays quiet', () => {
  const burger = {
    id: 'b',
    state: 'open',
    title: 'Table 4',
    createdTime: 2,
    modifiedTime: 2,
    lines: [{ name: 'Burger', labels: ['Grill'], modifiers: [] }],
  };
  const drink = {
    id: 'd',
    state: 'open',
    title: 'Bar',
    createdTime: 1,
    modifiedTime: 1,
    lines: [{ name: 'Soda', labels: ['Bar'], modifiers: [] }],
  };
  const seen = new Set();
  assert.deepEqual(arrivedTicketIds(seen, [], {}, { printerLabels: ['Grill'] }, false), []);
  assert.deepEqual(arrivedTicketIds(seen, [burger], {}, { printerLabels: ['Grill'] }, true), ['b']);
  assert.deepEqual(arrivedTicketIds(seen, [burger], {}, { printerLabels: ['Grill'] }, true), []);

  const grill = new Set();
  assert.deepEqual(arrivedTicketIds(grill, [drink], {}, { printerLabels: ['Grill'] }, false), []);
  assert.equal(grill.has('d'), false);
  const withBurger = {
    ...drink,
    lines: [...drink.lines, { name: 'Burger', labels: ['Grill'], modifiers: [] }],
  };
  assert.deepEqual(arrivedTicketIds(grill, [withBurger], {}, { printerLabels: ['Grill'] }, true), ['d']);

  const closed = new Set();
  const locked = { ...burger, id: 'c', state: 'locked', title: 'Paid' };
  assert.deepEqual(arrivedTicketIds(closed, [locked], {}, {}, false), []);
  assert.deepEqual(arrivedTicketIds(closed, [locked], { c: { status: 'reopened', at: 5 } }, {}, true), []);
  assert.deepEqual(arrivedTicketIds(seen, [burger], { b: { status: 'bumped', at: 9 } }, {}, true), []);
});

test('a paid pickup or to-go order stays on the board until the kitchen finishes it', () => {
  const line = { id: 'sub', name: 'Steak & Cheese Sub', qty: 1, modifiers: [], createdTime: 1_000 };
  const door = {
    id: 'dash',
    state: 'locked',
    title: 'DoorDash · Justin S.',
    orderType: 'PickUp',
    serviceTone: 'pickup',
    createdTime: 1_000,
    modifiedTime: 1_000,
    lines: [line, { id: 'dip', name: 'Crab Dip', qty: 1, modifiers: [], createdTime: 1_000 }],
  };
  const togo = {
    id: 'go',
    state: 'locked',
    title: 'Window',
    orderType: 'To Go',
    serviceTone: 'togo',
    createdTime: 2_000,
    modifiedTime: 2_000,
    lines: [{ id: 'chili', name: 'Sweet & Spicy Chili', qty: 1, modifiers: [], createdTime: 2_000 }],
  };
  const here = {
    id: 'table',
    state: 'locked',
    title: 'Table 09',
    orderType: 'Dine-IN',
    serviceTone: 'here',
    createdTime: 3_000,
    modifiedTime: 3_000,
    lines: [{ id: 'dip2', name: 'Crab Dip', qty: 1, modifiers: [], createdTime: 3_000 }],
  };
  const open = boardTickets([door, togo, here], {}, {});
  assert.deepEqual(open.active.map((ticket) => ticket.id), ['dash', 'go']);
  assert.deepEqual(open.closed.map((ticket) => ticket.id), ['table']);

  const ready = applyKitchenStatus([door], [
    { orderId: 'dash', lineItemId: 'sub', type: 'com.clover.kds.READY', createdTime: 4_000 },
    { orderId: 'dash', lineItemId: 'dip', type: 'com.clover.kds.READY', createdTime: 4_000 },
  ]);
  const cooked = boardTickets(ready, {}, {});
  assert.equal(cooked.active.length, 0);
  assert.equal(cooked.closed[0].id, 'dash');
});

test('a ticket fired back to the kitchen starts the clock at that fire', () => {
  const opened = 1_000;
  const first = 10_000;
  const again = 3_700_000;
  const order = {
    id: 'table',
    state: 'open',
    title: '201 - Main Dining Room',
    createdTime: opened,
    lines: [
      { id: 'burger', name: 'Classic Burger', qty: 1, modifiers: [], createdTime: first },
      { id: 'dip', name: 'Crab Dip', qty: 1, modifiers: [], createdTime: again },
    ],
    kdsStatus: {
      burger: { status: 'ready', at: first + 60_000, requestedAt: first },
    },
  };
  assert.equal(prepareTicket(order, {}).createdTime, again);

  const stillCooking = {
    ...order,
    kdsStatus: {
      burger: { status: 'requested', at: first, requestedAt: first },
    },
  };
  assert.equal(prepareTicket(stillCooking, {}).createdTime, first);

  const bumped = {
    id: 'table',
    state: 'open',
    title: '201 - Main Dining Room',
    createdTime: opened,
    lines: [
      { id: 'burger', name: 'Classic Burger', qty: 1, modifiers: [], createdTime: first },
    ],
  };
  const revision = orderRevision(bumped);
  const refired = {
    ...bumped,
    lines: bumped.lines.concat({ id: 'dip', name: 'Crab Dip', qty: 1, modifiers: [], createdTime: again }),
  };
  const marks = reconcileBumps([refired], { table: { status: 'bumped', at: again - 60_000, revision, closedAt: again - 60_000 } });
  const board = boardTickets([refired], marks.bumps, {});
  assert.equal(board.active.length, 1);
  assert.equal(board.active[0].createdTime, again);
});

test('a bump on a station-filtered screen stays bumped on the next refresh', () => {
  const order = {
    id: 'o1', title: 'Table 4', state: 'open', createdTime: 1_700_000_000_000,
    lines: [
      { id: 'a', name: 'Nachos Supreme', qty: 1, modifiers: [{ name: 'Lettuce', labels: [] }], labels: ['Kitchen'] },
      { id: 'b', name: 'Bud Light', qty: 2, modifiers: [], labels: ['Bar'] },
    ],
  };
  const settings = { printerLabels: ['Kitchen'] };
  const ticket = boardTickets([order], {}, settings).active[0];
  assert.notEqual(orderRevision(ticket), orderRevision(order));
  const bumps = { o1: { status: 'bumped', at: 1, revision: orderRevision(order), closedAt: 1 } };
  assert.equal(reconcileBumps([order], bumps).bumps.o1.status, 'bumped');
  assert.equal(boardTickets([order], bumps, settings).active.length, 0);
});
