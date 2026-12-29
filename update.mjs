// Records every price and works out the lowest price of the last 30 days.
//   history.json  every price and the time it started (kept so the 30 days can be worked out)
//   prices.json   the figures the website reads
// Only prices are saved. Products and sizes appear as short codes (see `code`), never by name, link or id.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAY = 86400;
const WINDOW = 30 * DAY;

/** The website makes the same code from the same id, so it can find its own prices. */
export const code = (id, length) => createHash('sha256').update(String(id)).digest('hex').slice(0, length);

/** Lowest price in force at any moment from `from` to the end of the history given. */
const lowest = (h, from) =>
  Math.min(...h.filter((_, i) => !(i + 1 < h.length && h[i + 1][0] <= from)).map((e) => e[1]));

/**
 * One size. `h` is its history: [[time, price], ...]. A third value of 1 on the first entry means it went on sale then.
 * Returns [price now, lowest to show, lowest to show if the price changes before the next run], or null if 30 days are not known.
 *  - price cut within the last 30 days: the lowest price in the 30 days BEFORE that cut
 *  - otherwise: the lowest price in the last 30 days
 */
export function figures(h, now) {
  const last = h.length - 1;
  const [changedAt, price] = h[last];
  if (h[0][0] > now - WINDOW && !h[0][2]) return null;
  const low30 = lowest(h, now - WINDOW);
  const recentCut = last > 0 && h[last - 1][1] > price && changedAt > now - WINDOW;
  return [price, recentCut ? lowest(h.slice(0, last), changedAt - WINDOW) : low30, low30];
}

/** Adds today's prices to the history. `catalogue` is { product: { size: price } }. */
export function record(history, catalogue, now) {
  const running = history.checked_at && now - history.checked_at <= 1.5 * DAY;
  for (const [p, sizes] of Object.entries(catalogue)) {
    const saved = (history.products[p] ??= {});
    for (const [s, price] of Object.entries(sizes)) {
      const h = saved[s];
      // Not there at the last run, and that run was recent: it is new on sale.
      if (!h) saved[s] = [running ? [now, price, 1] : [now, price]];
      else if (h.at(-1)[1] !== price) h.push([now, price]);
      while (saved[s].length > 1 && saved[s][1][0] <= now - 2 * WINDOW) saved[s].shift();
    }
  }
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
      const f = figures(history.products[p][s], now);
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
export const lines = ({ checked_at, products }) =>
  `{"checked_at":${checked_at},"products":{\n` +
  Object.keys(products).sort().map((p) => `"${p}":${JSON.stringify(products[p])}`).join(',\n') + '\n}}\n';

const QUERY = `query ($after: String) @inContext(country: IN) {
  products(first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id variants(first: 100) { pageInfo { hasNextPage } nodes { id price { amount currencyCode } } } }
  }
}`;

async function ask(shop, after) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    try {
      const res = await fetch(`https://${shop}/api/2026-10/graphql.json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: QUERY, variables: { after } }),
      });
      const body = res.ok ? await res.json() : null;
      if (body?.data && !body.errors) return body.data.products;
      problem = body ? JSON.stringify(body.errors).slice(0, 300) : `status ${res.status}`;
    } catch (error) {
      problem = error.message;
    }
    if (attempt === 5) throw new Error(`The price list did not answer after 5 tries: ${problem}`);
    await new Promise((done) => setTimeout(done, attempt * 15000));
  }
}

export async function readPrices(shop) {
  const catalogue = {};
  for (let after = null, more = true; more; ) {
    const page = await ask(shop, after);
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

async function main() {
  const shop = process.env.PRICE_SOURCE;
  if (!shop) throw new Error('Add the secret PRICE_SOURCE: Settings > Secrets and variables > Actions');
  const history = JSON.parse(readFileSync('history.json', 'utf8'));
  const catalogue = await readPrices(shop);

  // A half-empty list means something went wrong at the other end. Stop, and keep the last good figures.
  const found = Object.keys(catalogue).length;
  const before = Object.keys(JSON.parse(readFileSync('prices.json', 'utf8')).products).length;
  if (!found || found < before * 0.7) throw new Error(`Only ${found} products found, ${before} last time. Nothing was saved.`);

  const now = Math.floor(Date.now() / 1000);
  record(history, catalogue, now);
  writeFileSync('history.json', lines(history));
  writeFileSync('prices.json', lines(publish(history, catalogue, now)));
  console.log(`${found} products checked`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
