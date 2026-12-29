import test from 'node:test';
import assert from 'node:assert/strict';
import { code, figures, lines, publish, readDiscount, readPrices, record } from './update.mjs';

const D = 86400, T = 1800000000;
/** Checks every 6 hours from day 0 to `end`. Steps are [day, price]; the first price was already known to hold from day 0. */
function run(steps, end) {
  const h = { products: {} };
  for (let t = 0; t <= end; t += 0.25) record(h, { p: { a: steps.filter((s) => s[0] <= t).at(-1)[1] } }, T + t * D);
  return figures(h.products.p.a, T + end * D);
}
const cases = [
  ['nothing until 30 days are known', [[0, 2000]], 29.75, null],
  ['shown once 30 days are known', [[0, 2000]], 30, [2000, 2000, 2000]],
  ['price cut: the lowest before the cut', [[0, 2000], [40, 1500]], 41, [1500, 2000, 1500]],
  ['cut after an earlier dip: the dip', [[0, 2000], [20, 1400], [25, 2000], [40, 1500]], 41, [1500, 1400, 1400]],
  ['a dip over 30 days before the cut is ignored', [[0, 2000], [5, 1400], [8, 2000], [40, 1500]], 41, [1500, 2000, 1500]],
  ['second cut: the lowest before the second cut', [[0, 2000], [40, 1800], [45, 1500]], 46, [1500, 1800, 1500]],
  ['sale over: the sale price', [[0, 2000], [40, 1500], [45, 2000]], 50, [2000, 1500, 1500]],
  ['sale over for 30 days: the normal price', [[0, 2000], [40, 1500], [45, 2000]], 75.25, [2000, 2000, 2000]],
  ['reduced for 30 days: the current price', [[0, 2000], [40, 1500]], 70.25, [1500, 1500, 1500]],
];
for (const [name, steps, end, expected] of cases) test(name, () => assert.deepEqual(run(steps, end), expected));

test('a size added later counts from the day it went on sale', () => {
  const h = { products: {} };
  record(h, { p: { a: 100 } }, T);
  record(h, { p: { a: 100, b: 90 } }, T + D / 4);
  assert.deepEqual([figures(h.products.p.a, T + D), figures(h.products.p.b, T + D)], [null, [90, 90, 90]]);
});
test('after a long stop, unknown sizes are not treated as new', () => {
  const h = { products: {} };
  record(h, { p: { a: 100 } }, T);
  record(h, { p: { a: 100, b: 90 } }, T + 5 * D);
  assert.equal(figures(h.products.p.b, T + 6 * D), null);
});
test('the card shows the cheapest size, and waits until every size is known', () => {
  const h = { products: { p: { a: [[T - 90 * D, 200]], b: [[T - 90 * D, 190], [T - 3 * D, 180]], c: [[T - 90 * D, 185], [T - 3 * D, 180]] } } };
  const now = { p: { a: 200, b: 180, c: 180 } };
  assert.deepEqual(publish(h, now, T).products.p.c, [180, 185, 180]);
  h.products.p.a = [[T, 200]];
  const waiting = publish(h, now, T).products.p;
  assert.equal(waiting.c, undefined);
  assert.deepEqual(waiting.v, [[180, 190, 180, 'b'], [180, 185, 180, 'c']]);
});
test('the biggest group of sizes stands for all the others', () => {
  const h = { products: { p: { a: [[T - 90 * D, 200]], b: [[T - 90 * D, 180]], c: [[T - 90 * D, 180]] } } };
  assert.deepEqual(publish(h, { p: { a: 200, b: 180, c: 180 } }, T).products.p.v, [[200, 200, 200, 'a'], [180, 180, 180]]);
});
test('old history is trimmed, and files read back unchanged', () => {
  const h = { products: { p: { a: [[T - 200 * D, 9], [T - 150 * D, 8], [T - 100 * D, 7]] } } };
  record(h, { p: { a: 7 } }, T);
  assert.deepEqual(h.products.p.a, [[T - 100 * D, 7]]);
  assert.deepEqual(JSON.parse(lines(h)), h);
});
test('reads every page, tries again when busy, and accepts rupees only', async (t) => {
  const product = (id, amount, currencyCode = 'INR') => ({ id: 'x/' + id, variants: { pageInfo: {}, nodes: [{ id: 'x/' + id + 1, price: { amount, currencyCode } }] } });
  const page = (node, next) => ({ ok: true, json: async () => ({ data: { products: { pageInfo: { hasNextPage: !!next, endCursor: next }, nodes: [node] } } }) });
  const answers = [{ ok: false, status: 429 }, page(product(1, '1999.5'), 'more'), { ok: true, json: async () => ({ errors: ['busy'] }) }, page(product(2, '800.0'))];
  t.mock.method(globalThis, 'setTimeout', (f) => setImmediate(f));
  const fetched = t.mock.method(globalThis, 'fetch', async () => answers.shift());
  assert.deepEqual(await readPrices('x'), { [code(1, 12)]: { [code(11, 8)]: 199950 }, [code(2, 12)]: { [code(21, 8)]: 80000 } });
  assert.equal(JSON.parse(fetched.mock.calls[3].arguments[1].body).variables.after, 'more');
  answers.push(page(product(1, '20.0', 'USD')));
  await assert.rejects(readPrices('x'), /USD, not INR/);
  answers.push(...Array(5).fill({ ok: false, status: 403 }));
  await assert.rejects(readPrices('x'), /5 tries: status 403/);
});

// The extra discount
const long = [[T - 90 * D, 158000]], ten = [[T - 90 * D, 10]];
test('the discount is taken off, and the price now stays as listed', () => assert.deepEqual(figures(long, T, ten), [158000, 142200, 142200]));
test('whole rupees, halves up, as the website rounds', () => assert.deepEqual(figures([[T - 90 * D, 111500]], T, ten), [111500, 100400, 100400]));
test('no discount: paise are kept', () => assert.deepEqual(figures([[T - 90 * D, 199950]], T, [[T, 0]]), [199950, 199950, 199950]));
test('price cut: the lowest before the cut, after the discount', () => assert.deepEqual(figures([...long, [T - 3 * D, 120000]], T, ten), [120000, 142200, 108000]));
test('a bigger discount counts as a price cut', () => assert.deepEqual(figures(long, T, [...ten, [T - 3 * D, 20]]), [158000, 142200, 126400]));
test('a discount that ended still counts for 30 days', () => {
  const off = [...ten, [T - 3 * D, 0]];
  assert.deepEqual(figures(long, T, off), [158000, 142200, 142200]);
  assert.deepEqual(figures(long, T + 28 * D, off), [158000, 158000, 158000]);
});
test('a new product with a discount older than itself', () => assert.deepEqual(figures([[T - D, 100000, 1]], T, ten), [100000, 90000, 90000]));
test('the card and the sizes use the discount', () => {
  const h = { off: ten, products: { p: { a: [[T - 90 * D, 200000]], b: [[T - 90 * D, 158000]], c: [[T - 90 * D, 158000]] } } };
  assert.deepEqual(publish(h, { p: { a: 200000, b: 158000, c: 158000 } }, T).products.p, {
    c: [158000, 142200, 142200], v: [[200000, 180000, 180000, 'a'], [158000, 142200, 142200]],
  });
});
test('the discount is recorded, stays when it could not be read, and is saved with the history', () => {
  const h = { products: {} };
  for (const [day, percent] of [[0, 10], [1, 10], [2, null], [3, 15], [4, 0]]) record(h, { p: { a: 100 } }, T + day * D, percent);
  assert.deepEqual(h.off, [[T, 10], [T + 3 * D, 15], [T + 4 * D, 0]]);
  assert.deepEqual(JSON.parse(lines(h)), h);
  record(h, { p: { a: 100 } }, T + 200 * D, 0);
  assert.deepEqual(h.off, [[T + 4 * D, 0]]);
});
test('the discount is read from a normal product page only', async (t) => {
  process.env.GITHUB_REPOSITORY = 'owner/repo';
  const list = { ok: true, json: async () => ({ data: { products: { nodes: [{ handle: 'x' }] } } }) };
  const page = (text) => ({ ok: true, text: async () => text });
  const answers = [];
  t.mock.method(globalThis, 'setTimeout', (f) => setImmediate(f));
  t.mock.method(globalThis, 'fetch', async () => answers.shift());
  answers.push(list, { ok: false, status: 429 }, page('{\n pct: 10,\n prefix: "a" } owner/repo'));
  assert.equal(await readDiscount('x'), 10);
  answers.push(list, page('owner/repo, no extra discount, pct: 50'));
  assert.equal(await readDiscount('x'), 0);
  answers.push(list, ...Array(5).fill(page('pct: 10, prefix: another page')));
  await assert.rejects(readDiscount('x'), /5 tries: not a normal page/);
});

test('codes match the ones the website makes', () => assert.equal(code('123', 8), 'a665a459'));
