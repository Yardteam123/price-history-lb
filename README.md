# Price history

Records prices every 6 hours and works out the lowest price of the last 30 days.

- `history.json`: each price and when it started.
- `prices.json`: the figures a website reads. Prices are in paise.
- `update.mjs`: the script. `.github/workflows/update.yml` runs it.

Only prices are kept here. Products and sizes appear as short codes, and the address the prices come from is a private setting (`PRICE_SOURCE`, under Settings > Secrets and variables > Actions).

**Which price counts as the lowest**

- Price cut within the last 30 days: the lowest price in the 30 days before that cut.
- Otherwise: the lowest price in the last 30 days.
- Nothing is published for a size until 30 days are known, or since it went on sale if that is more recent.
- Discount codes are not counted.

If a run fails, GitHub emails the owner and the last good figures stay in place. The website hides its price line when the figures are more than 3 days old.

This repository has to stay public: the website cannot read `prices.json` from a private one.
