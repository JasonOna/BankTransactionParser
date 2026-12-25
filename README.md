# YNAB Transaction Review

A local webpage for pasting bank or credit-card CSV exports, reviewing payees and categories, previewing the YNAB payload, and explicitly sending transactions.

## Run locally

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env` and set `YNAB_API_KEY`, `YNAB_BUDGET_ID`, `SAVINGS_ACCOUNT_ID`, and `CREDIT_CARD_ACCOUNT_ID`.
3. Start the local web app with `npm run dev`.
4. Open [http://127.0.0.1:3000](http://127.0.0.1:3000).

The server binds to localhost only. YNAB credentials stay on the server and are not sent to the browser. Set `PORT` to use a different local port.

`npm run build` creates the production build and `npm run web` serves it. The previous terminal sync remains available with `npm run sync`.

## Review workflow

1. Paste a supported bank or card CSV into the text area. The app detects the format from its header and uses the configured YNAB account mapping.
2. Review every row. Payee and category are editable, and payees are suggested from YNAB. Orange payee fields don't match an existing YNAB payee. Saved payee/category mappings are applied automatically before review.
3. The app checks YNAB for transactions from the last 30 days. Rows with the same account and exact amount as a YNAB transaction within 3 days are highlighted red as possible matches. They are still included in the payload.
4. Card rows with a blank or invalid `Processed On` date are highlighted grey and excluded from the payload. Bank rows are treated as processed.
5. Submit the reviewed rows to stage the payload. Inspect the exact YNAB request on the payload tab, then choose **Send to YNAB** to confirm.
6. Only after YNAB accepts the request are manual payee/category choices remembered locally.

The local SQLite database is stored at `data/transactions.sqlite` and is used for payee/category preferences, not duplicate detection. On its first run, the app imports mappings from `data/payee-aliases.json` and `data/payee-categories.json` if present. Duplicate detection uses the recent YNAB transaction history fetched by the server.

## Supported CSV formats

- Bank: `Date`, `Description`, `Debit`, `Credit`, `Balance`
- Credit card: includes `Date`, `Amount`, `Transaction Details`, `Merchant Name`, and `Processed On`; the export's `# opening_balance=...` metadata is also required by the existing adapter.

The API token and budget/account IDs must be configured before opening the app. No transaction data is uploaded except the reviewed payload sent directly to YNAB.

## Development checks

- `npm run build`
- `npm test`
- `npm run lint`
