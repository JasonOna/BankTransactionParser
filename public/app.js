const csvInput = document.querySelector('#csv-input');
const notice = document.querySelector('#notice');
const processButton = document.querySelector('#process-button');
const stageButton = document.querySelector('#stage-button');
const sendButton = document.querySelector('#send-button');
const rowsSection = document.querySelector('#rows-section');
const rowsBody = document.querySelector('#rows');
const rowCount = document.querySelector('#row-count');
const payloadOutput = document.querySelector('#payload-output');
const payloadCount = document.querySelector('#payload-count');
const transactionsTab = document.querySelector('#transactions-tab');
const payloadTab = document.querySelector('#payload-tab');
const transactionsPanel = document.querySelector('#transactions-panel');
const payloadPanel = document.querySelector('#payload-panel');
const backButton = document.querySelector('#back-button');
const payeeOptions = document.querySelector('#payee-options');

let importSessionId;
let stagedImportId;
let transactions = [];
let categories = [];
let payees = [];
let ynabPayeeNames = new Set();

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy) {
    button.dataset.originalLabel = button.textContent;
    button.textContent = label;
  } else if (button.dataset.originalLabel) {
    button.textContent = button.dataset.originalLabel;
    delete button.dataset.originalLabel;
  }
}

function showTab(tab) {
  const showPayload = tab === 'payload';
  transactionsPanel.classList.toggle('hidden', showPayload);
  payloadPanel.classList.toggle('hidden', !showPayload);
  transactionsTab.classList.toggle('active', !showPayload);
  payloadTab.classList.toggle('active', showPayload);
}

function normalizePayeeName(name) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function updatePayeeHighlight(input, value) {
  const existsInYnab = ynabPayeeNames.has(normalizePayeeName(value));
  input.classList.toggle('unknown-payee', !existsInYnab);
  input.title = existsInYnab
    ? 'Existing YNAB payee'
    : 'Not an existing YNAB payee; sending may create a new payee.';
}

function renderRows() {
  rowsBody.replaceChildren();
  const payeeNames = payees.map(payee => payee.name);
  payeeOptions.replaceChildren(...payeeNames.map(name => {
    const option = document.createElement('option');
    option.value = name;
    return option;
  }));

  for (const transaction of transactions) {
    const tr = document.createElement('tr');
    if (transaction.ynabMatch) tr.classList.add('ynab-match');
    if (!transaction.isProcessed) tr.classList.add('unprocessed');

    const date = document.createElement('td');
    date.className = 'date-cell';
    date.textContent = transaction.date;
    tr.append(date);

    const payeeCell = document.createElement('td');
    const payee = document.createElement('input');
    payee.className = 'row-input';
    payee.type = 'text';
    payee.maxLength = 100;
    payee.setAttribute('list', 'payee-options');
    payee.value = transaction.payee;
    payee.setAttribute('aria-label', `Payee for ${transaction.date}`);
    updatePayeeHighlight(payee, payee.value);
    payee.addEventListener('input', () => {
      transaction.payee = payee.value;
      updatePayeeHighlight(payee, payee.value);
    });
    payeeCell.append(payee);
    tr.append(payeeCell);

    const categoryCell = document.createElement('td');
    const category = document.createElement('select');
    category.className = 'row-select';
    category.setAttribute('aria-label', `Category for ${transaction.date}`);
    const blankOption = document.createElement('option');
    blankOption.value = '';
    blankOption.textContent = 'Unassigned';
    category.append(blankOption);
    for (const item of categories) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.name;
      category.append(option);
    }
    category.value = transaction.categoryId;
    category.addEventListener('change', () => { transaction.categoryId = category.value; });
    categoryCell.append(category);
    tr.append(categoryCell);

    const memo = document.createElement('td');
    memo.className = 'memo-cell';
    memo.textContent = transaction.memo || '—';
    tr.append(memo);

    const amount = document.createElement('td');
    amount.className = 'amount-cell';
    amount.textContent = `$${(transaction.amountMinor / 100).toFixed(2)}`;
    tr.append(amount);

    const status = document.createElement('td');
    const badges = document.createElement('div');
    badges.className = 'status-list';
    if (transaction.ynabMatch) {
      const match = makeBadge('YNAB match', 'ynab-match');
      match.title = `${transaction.ynabMatch.payee || 'Transaction'} on ${transaction.ynabMatch.date}`;
      badges.append(match);
    }
    if (!transaction.isProcessed) badges.append(makeBadge('Unprocessed', 'unprocessed'));
    if (!transaction.ynabMatch && transaction.isProcessed) badges.append(makeBadge('Ready', 'ready'));
    status.append(badges);
    tr.append(status);

    rowsBody.append(tr);
  }

  const matches = transactions.filter(row => row.ynabMatch).length;
  const unprocessed = transactions.filter(row => !row.isProcessed).length;
  rowCount.textContent = `${transactions.length} rows · ${matches} possible YNAB matches · ${unprocessed} unprocessed`;
  rowsSection.classList.toggle('hidden', transactions.length === 0);
}

function makeBadge(label, kind) {
  const badge = document.createElement('span');
  badge.className = `badge ${kind}`;
  badge.textContent = label;
  return badge;
}

processButton.addEventListener('click', async () => {
  notice.textContent = '';
  setBusy(processButton, true, 'Processing…');
  try {
    const result = await request('/api/parse', {
      method: 'POST',
      body: JSON.stringify({ csv: csvInput.value }),
    });
    importSessionId = result.sessionId;
    transactions = result.rows;
    categories = result.categories;
    payees = result.payees;
    ynabPayeeNames = new Set(payees.map(payee => normalizePayeeName(payee.name)));
    stagedImportId = undefined;
    payloadTab.disabled = true;
    payloadOutput.textContent = '';
    payloadCount.textContent = '';
    sendButton.disabled = false;
    sendButton.textContent = 'Send to YNAB';
    showTab('transactions');
    renderRows();
    if (transactions.length === 0) notice.textContent = 'No transaction rows were found in that CSV.';
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    setBusy(processButton, false);
  }
});

stageButton.addEventListener('click', async () => {
  notice.textContent = '';
  setBusy(stageButton, true, 'Preparing payload…');
  try {
    const result = await request(`/api/sessions/${importSessionId}/stage`, {
      method: 'POST',
      body: JSON.stringify({
        rows: transactions.map(({ id, payee, categoryId }) => ({ id, payee, categoryId })),
      }),
    });
    stagedImportId = result.stageId;
    payloadOutput.textContent = JSON.stringify({ transactions: result.payload }, null, 2);
    payloadCount.textContent = `${result.included} included · ${result.excludedUnprocessed} unprocessed excluded`;
    payloadTab.disabled = false;
    sendButton.disabled = result.included === 0;
    showTab('payload');
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    setBusy(stageButton, false);
  }
});

sendButton.addEventListener('click', async () => {
  if (!window.confirm('Send this reviewed payload to YNAB?')) return;
  sendButton.disabled = true;
  sendButton.textContent = 'Sending…';
  try {
    const result = await request(`/api/stages/${stagedImportId}/send`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    payloadCount.textContent = `${result.created} transactions sent`;
    sendButton.textContent = 'Sent to YNAB';
  } catch (error) {
    payloadCount.textContent = `${error.message} Check YNAB before attempting another send.`;
    sendButton.disabled = true;
    sendButton.textContent = 'Verify before retrying';
  }
});

transactionsTab.addEventListener('click', () => showTab('transactions'));
payloadTab.addEventListener('click', () => showTab('payload'));
backButton.addEventListener('click', () => showTab('transactions'));

request('/api/options').then(result => {
  categories = result.categories;
  payees = result.payees;
  ynabPayeeNames = new Set(payees.map(payee => normalizePayeeName(payee.name)));
}).catch(error => {
  notice.textContent = error.message;
});
