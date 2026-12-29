// Records every price and works out the lowest price of the last 30 days, after the extra discount the website gives everyone.
//   history.json  every price, and the extra discount in % ("off"), each with the time it started
//   prices.json   the figures the website reads
// Only prices are saved. Products and sizes appear as short codes (see `code`), never by name, link or id.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAY = 86400;
const WINDOW = 30 * DAY;

/** The website makes the same code from the same id, so it can find its own prices. */
export const code = (id, length) => createHash('sha256').update(String(id)).digest('hex').slice(0, length);

/** Lowest price in force at any moment from `from` to the end of the history given. */
const lowest = (h, from) =>
  Math.min(...h.filter((_, i) => !(i + 1 < h.length && h[i + 1][0] <= from)).map((e) => e[1]));

/** The history of what shoppers really pay: the prices in `h` after the discounts in `off`, in whole rupees as the website shows it. */
function discounted(h, off) {
  const at = (list, time) => (list.findLast((e) => e[0] <= time) ?? list[0])[1];
  const times = [...h, ...off].map((e) => e[0]).filter((time) => time >= h[0][0]).sort((a, b) => a - b);
  const paid = [];
  for (const time of times) {
    const price = at(h, time), percent = at(off, time);
    const after = percent ? Math.round((price * (100 - percent)) / 10000) * 100 : price;
    if (paid.at(-1)?.[1] !== after) paid.push([time, after]);
  }
  return paid;
}

/**
 * One size. `h` is its history: [[time, price], ...]. A third value of 1 on the first entry means it went on sale then.
 * `off` is the history of the extra discount: [[time, percent], ...].
 * Returns [price now, lowest to show, lowest to show if the price changes before the next run], or null if 30 days are not known.
 * The price now is before the discount (the website looks it up by that). The lowest prices are after it.
 *  - price cut within the last 30 days: the lowest price in the 30 days BEFORE that cut
 *  - otherwise: the lowest price in the last 30 days
 */
export function figures(h, now, off = [[0, 0]]) {
  if (h[0][0] > now - WINDOW && !h[0][2]) return null;
  const priceNow = h.at(-1)[1];
  h = discounted(h, off);
  const last = h.length - 1;
  const [changedAt, price] = h[last];
  const low30 = lowest(h, now - WINDOW);
  const recentCut = last > 0 && h[last - 1][1] > price && changedAt > now - WINDOW;
  return [priceNow, recentCut ? lowest(h.slice(0, last), changedAt - WINDOW) : low30, low30];
}

/** Adds a value to a list of [time, value] if it changed, and drops what ended over 60 days ago. */
function note(list, now, value) {
  if (list.at(-1)[1] !== value) list.push([now, value]);
  while (list.length > 1 && list[1][0] <= now - 2 * WINDOW) list.shift();
}

/** Adds today's prices to the history. `catalogue` is { product: { size: price } }. Without `percent`, the last known discount stays. */
export function record(history, catalogue, now, percent = null) {
  const running = history.checked_at && now - history.checked_at <= 1.5 * DAY;
  for (const [p, sizes] of Object.entries(catalogue)) {
    const saved = (history.products[p] ??= {});
    for (const [s, price] of Object.entries(sizes)) {
      // Not there at the last run, and that run was recent: it is new on sale.
      saved[s] ??= [running ? [now, price, 1] : [now, price]];
      note(saved[s], now, price);
    }
  }
  history.off ??= [[now, percent ?? 0]];
  note(history.off, now, percent ?? history.off.at(-1)[1]);
  history.checked_at = now;
}

/** What the website reads: { product: { c: figures for the product card, v: [[...figures, "size codes joined"], ...] } } */
export function publish(history, catalogue, now) {
  const products = {};
  for (const [p, sizes] of Object.entries(catalogue)) {
    const groups = new Map();
    let complete = true;
    const cheapest = Math.min(...Object.values(sizes));
    let cardLow = Infinity, anyLow = Infinity;
    for (const [s, price] of Object.entries(sizes)) {
      const f = figures(history.products[p][s], now, history.off);
      if (!f) { complete = false; continue; }
      groups.set(f.join(), [...(groups.get(f.join()) ?? []), s]);
      anyLow = Math.min(anyLow, f[2]);
      if (price === cheapest) cardLow = Math.min(cardLow, f[1]);
    }
    if (!groups.size) continue;
    // To keep the file small, the biggest group goes last without codes and stands for "all other sizes".
    const v = [...groups].sort((x, y) => x[1].length - y[1].length).map(([f, s]) => [...f.split(',').map(Number), s.join('')]);
    if (complete) v.at(-1).pop();
    products[p] = { ...(complete && { c: [cheapest, cardLow, anyLow] }), v };
  }
  return { checked_at: now, products };
}

/** One product per line, so each change in the history of this repository shows only what moved. */
export const lines = ({ products, ...rest }) =>
  JSON.stringify(rest).slice(0, -1) + ',"products":{\n' +
  Object.keys(products).sort().map((p) => `"${p}":${JSON.stringify(products[p])}`).join(',\n') + '\n}}\n';

const QUERY = `query ($after: String) @inContext(country: IN) {
  products(first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id variants(first: 100) { pageInfo { hasNextPage } nodes { id price { amount currencyCode } } } }
  }
}`;

/** Tries up to 5 times, waiting longer each time. */
async function retry(what, action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (attempt === 5) throw new Error(`${what} did not answer after 5 tries: ${error.message}`);
      await new Promise((done) => setTimeout(done, attempt * 15000));
    }
  }
}

const ask = (shop, query, variables) =>
  retry('The price list', async () => {
    const res = await fetch(`https://${shop}/api/2026-10/graphql.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body = await res.json();
    if (!body.data || body.errors) throw new Error(JSON.stringify(body.errors).slice(0, 300));
    return body.data.products;
  });

export async function readPrices(shop) {
  const catalogue = {};
  for (let after = null, more = true; more; ) {
    const page = await ask(shop, QUERY, { after });
    for (const product of page.nodes) {
      if (product.variants.pageInfo.hasNextPage) throw new Error('A product has more than 100 sizes: raise the limit in QUERY');
      const sizes = (catalogue[code(product.id.split('/').pop(), 12)] = {});
      for (const v of product.variants.nodes) {
        if (v.price.currencyCode !== 'INR') throw new Error('Prices came back in ' + v.price.currencyCode + ', not INR');
        sizes[code(v.id.split('/').pop(), 8)] = Math.round(parseFloat(v.price.amount) * 100);
      }
      if (Object.keys(sizes).length !== product.variants.nodes.length) throw new Error('Two sizes of a product share a code: make the size code longer');
    }
    after = page.pageInfo.endCursor;
    more = page.pageInfo.hasNextPage;
  }
  return catalogue;
}

/** The extra discount, in %, that the website gives everyone. Every product page states it, so the best seller's page is read. */
export async function readDiscount(shop) {
  const { nodes: [product] } = await ask(shop, '{ products(first: 1, sortKey: BEST_SELLING) { nodes { handle } } }');
  return retry('The website', async () => {
    const res = await fetch(`https://${shop}/products/${product.handle}`);
    if (!res.ok) throw new Error(`status ${res.status}`);
    const page = await res.text();
    // Every normal page names this repository, as the place its figures come from.
    if (!page.includes(process.env.GITHUB_REPOSITORY)) throw new Error('not a normal page');
    return +(page.match(/\bpct: (\d+),\s*prefix:/)?.[1] ?? 0);
  });
}

async function main() {
  const shop = process.env.PRICE_SOURCE;
  if (!shop) throw new Error('Add the secret PRICE_SOURCE: Settings > Secrets and variables > Actions');
  const history = JSON.parse(readFileSync('history.json', 'utf8'));
  const catalogue = await readPrices(shop);

  // A half-empty list means something went wrong at the other end. Stop, and keep the last good figures.
  const found = Object.keys(catalogue).length;
  const before = Object.keys(JSON.parse(readFileSync('prices.json', 'utf8')).products).length;
  if (!found || found < before * 0.7) throw new Error(`Only ${found} products found, ${before} last time. Nothing was saved.`);

  const percent = await readDiscount(shop).catch((error) => {
    // The prices still count, with the last known discount. The workflow then marks the run as failed, so the owner hears about it.
    console.log(`The extra discount could not be read, so the last known one was used. ${error.message}`);
    if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, 'DISCOUNT_NOT_READ=1\n');
    return null;
  });

  const now = Math.floor(Date.now() / 1000);
  record(history, catalogue, now, percent);
  writeFileSync('history.json', lines(history));
  writeFileSync('prices.json', lines(publish(history, catalogue, now)));
  console.log(`${found} products checked, extra discount ${history.off.at(-1)[1]}%`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
