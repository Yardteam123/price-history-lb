# Price history

Records prices every 6 hours and works out the lowest price of the last 30 days, after the extra discount the website gives everyone.

- `history.json`: each price and when it started. `off` is the extra discount in %, read from the website at each check.
- `prices.json`: the figures a website reads. Prices are in paise.
- `update.mjs`: the script. `.github/workflows/update.yml` runs it.

Only prices are kept here. Products and sizes appear as short codes, and the address the prices come from is a private setting (`PRICE_SOURCE`, under Settings > Secrets and variables > Actions).

**Which price counts as the lowest**

- Price cut within the last 30 days: the lowest price in the 30 days before that cut.
- Otherwise: the lowest price in the last 30 days.
- Nothing is published for a size until 30 days are known, or since it went on sale if that is more recent.
- The extra discount is taken off first, rounded to whole rupees as on the website. A bigger discount counts as a price cut.

If a run fails, GitHub emails the owner and the last good figures stay in place. The website hides its price line when the figures are more than 3 days old.

GitHub sends that email to whoever last changed the schedule line or switched the workflow back on. After any change to the schedule line, the owner should disable and enable the workflow once (Actions > Update prices > ...), so the emails keep coming to them.

This repository has to stay public: the website cannot read `prices.json` from a private one.

The website reads GitHub's copy of `prices.json`, which is at most 5 minutes old. Its backup is jsDelivr's copy, which renews every 12 hours.
