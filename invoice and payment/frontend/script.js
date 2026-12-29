
// ==================================================
// CONFIGURATION
// ==================================================

const API_URL = "http://127.0.0.1:8000";

let customers = [];
let invoices = [];
let payments = [];
let editingCustomerId = null;
let invoiceFilter = "all";
let toastTimer;


// ==================================================
// HELPER FUNCTIONS
// ==================================================

const rupeeFormat = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR"
});

function money(paise) {
    return rupeeFormat.format(Number(paise || 0) / 100);
}

function toPaise(rupees) {
    const value = Number(rupees);

    if (!Number.isFinite(value) || value < 0) {
        throw new Error("Enter a valid amount.");
    }

    return Math.round(value * 100);
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function showToast(message) {
    const toast = document.getElementById("toast");

    toast.textContent = message;

    // Re-open so the toast sits above any open dialog
    if (toast.matches(":popover-open")) toast.hidePopover();
    toast.showPopover();

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.hidePopover(), 3500);
}

async function apiRequest(endpoint, options = {}) {
    const response = await fetch(API_URL + endpoint, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            ...options.headers
        }
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        // FastAPI validation errors (422) arrive as a list
        const detail = Array.isArray(data.detail)
            ? data.detail.map(e => `${e.loc.at(-1)}: ${e.msg}`).join(". ")
            : data.detail;

        throw new Error(detail || "Something went wrong.");
    }

    return data;
}

function localDate() {
    const today = new Date();
    const offset = today.getTimezoneOffset();

    return new Date(today.getTime() - offset * 60000)
        .toISOString()
        .slice(0, 10);
}

function statusLabel(status) {
    const labels = {
        paid: "Paid",
        unpaid: "Unpaid",
        partially_paid: "Partly paid",
        cancelled: "Cancelled"
    };

    return labels[status] || status;
}

function statusHTML(status) {
    return `<span class="status ${escapeHTML(status)}">${escapeHTML(statusLabel(status))}</span>`;
}

const METHODS = {
    upi: "UPI",
    cash: "Cash",
    card: "Card",
    bank_transfer: "Bank transfer"
};

function formatDate(value) {
    return new Date(value + "T00:00:00").toLocaleDateString("en-IN", {
        day: "numeric", month: "short", year: "numeric"
    });
}

// Cancelled invoices are never owed, whatever balance_paise says
function amountDue(invoice) {
    return invoice.invoice_status === "cancelled"
        ? 0
        : Math.max(0, invoice.balance_paise);
}

function isOverdue(invoice) {
    return amountDue(invoice) > 0 && invoice.due_date < localDate();
}

function emptyRow(columns, text, action, actionLabel) {
    const button = action
        ? `<button class="link-btn" data-action="${action}">${actionLabel}</button>`
        : "";

    return `<tr><td colspan="${columns}" class="empty">${text}${button}</td></tr>`;
}

const $ = id => document.getElementById(id);

function openDialog(id) {
    const dialog = $(id);
    const error = dialog.querySelector(".form-error");

    if (error) error.textContent = "";
    if (!dialog.open) dialog.showModal();
}

// Runs a form submission once, showing any error inside the form
async function submitForm(form, work) {
    const button = form.querySelector('[type="submit"]');
    const error = form.querySelector(".form-error");

    if (button.disabled) return;

    button.disabled = true;
    error.textContent = "";

    try {
        await work();
    } catch (failure) {
        error.textContent = failure.message;
    } finally {
        button.disabled = false;
    }
}

function askConfirm(title, text, yesLabel) {
    const dialog = $("confirm-dialog");

    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    $("confirm-yes").textContent = yesLabel;
    dialog.returnValue = "no";
    dialog.showModal();

    return new Promise(resolve => {
        dialog.addEventListener("close",
            () => resolve(dialog.returnValue === "yes"),
            { once: true });
    });
}


// ==================================================
// NAVIGATION
// ==================================================

const TITLES = {
    dashboard: "Dashboard",
    customers: "Customers",
    invoices: "Invoices",
    payments: "Payments"
};

function showPage(pageName) {
    if (!TITLES[pageName]) pageName = "dashboard";

    document.querySelectorAll(".page").forEach(page => {
        page.classList.toggle("active", page.id === pageName);
    });

    document.querySelectorAll(".nav-link").forEach(button => {
        const active = button.dataset.page === pageName;
        button.classList.toggle("active", active);
        button.toggleAttribute("aria-current", active);
    });

    $("page-title").textContent = TITLES[pageName];
    history.replaceState(null, "", "#" + pageName);

    loadAllData();
}

document.querySelectorAll(".nav-link").forEach(button => {
    button.addEventListener("click", () => showPage(button.dataset.page));
});


// ==================================================
// LOAD DATA FROM FASTAPI
// ==================================================

async function loadAllData() {
    try {
        const results = await Promise.all([
            apiRequest("/customers"),
            apiRequest("/invoices"),
            apiRequest("/payments")
        ]);

        customers = results[0];
        invoices = results[1];
        payments = results[2];

        displayCustomers();
        displayInvoices();
        displayPayments();
        updateCustomerDropdown();
        updatePaymentDropdown();
        updateDashboard();
        $("offline").hidden = true;

    } catch (error) {
        // fetch() throws TypeError when the server is not running
        if (error instanceof TypeError) $("offline").hidden = false;
        else showToast(error.message);
    }
}


// ==================================================
// CUSTOMER MODULE
// ==================================================

function displayCustomers() {

    const table = $("customers-table");
    const query = $("customer-search").value.trim().toLowerCase();

    const shown = customers.filter(c =>
        [c.name, c.email, c.phone].join(" ").toLowerCase().includes(query)
    );

    if (shown.length === 0) {
        table.innerHTML = customers.length
            ? emptyRow(6, "No customers match your search.")
            : emptyRow(6, "No customers yet.", "new-customer", "Add your first customer");
        return;
    }

    table.innerHTML = shown.map(customer => {
        const owed = invoices
            .filter(i => i.customer_id === customer.customer_id)
            .reduce((sum, i) => sum + amountDue(i), 0);

        return `
            <tr>
                <td>${customer.customer_id}</td>
                <td><strong>${escapeHTML(customer.name)}</strong></td>
                <td>${escapeHTML(customer.email)}<span class="sub">${escapeHTML(customer.phone)}</span></td>
                <td>${escapeHTML(customer.address)}</td>
                <td class="num">${money(owed)}</td>
                <td>
                    <div class="row-actions">
                        <button class="link-btn" data-action="edit-customer" data-id="${customer.customer_id}">Edit</button>
                        <button class="link-btn danger" data-action="delete-customer" data-id="${customer.customer_id}">Delete</button>
                    </div>
                </td>
            </tr>
        `;
    }).join("");
}


// Add or update customer

$("customer-form").addEventListener("submit", event => {

    event.preventDefault();

    const customer = {
        name: $("customer-name").value.trim(),
        email: $("customer-email").value.trim(),
        phone: $("customer-phone").value.trim(),
        address: $("customer-address").value.trim()
    };

    submitForm(event.target, async () => {
        const editing = editingCustomerId !== null;

        await apiRequest(
            editing ? `/customers/${editingCustomerId}` : "/customers",
            {
                method: editing ? "PUT" : "POST",
                body: JSON.stringify(customer)
            }
        );

        $("customer-dialog").close();
        showToast(editing ? "Customer saved" : "Customer added");
        await loadAllData();
    });
});


// Edit customer

function newCustomer() {
    resetCustomerForm();
    openDialog("customer-dialog");
}

function editCustomer(id) {

    const customer = customers.find(item => item.customer_id === id);

    if (!customer) return;

    resetCustomerForm();
    editingCustomerId = id;

    $("customer-name").value = customer.name;
    $("customer-email").value = customer.email;
    $("customer-phone").value = customer.phone;
    $("customer-address").value = customer.address;

    $("customer-form-title").textContent = "Edit customer";
    $("customer-submit").textContent = "Save customer";

    openDialog("customer-dialog");
}


// Delete customer

async function deleteCustomer(id) {

    const customer = customers.find(item => item.customer_id === id);

    if (!await askConfirm(
        `Delete ${customer?.name ?? "this customer"}?`,
        "This can't be undone.",
        "Delete customer"
    )) return;

    try {
        await apiRequest(`/customers/${id}`, { method: "DELETE" });

        showToast("Customer deleted");
        await loadAllData();

    } catch (error) {
        showToast(error.message);
    }
}


function resetCustomerForm() {

    $("customer-form").reset();

    editingCustomerId = null;

    $("customer-form-title").textContent = "Add customer";
    $("customer-submit").textContent = "Add customer";
}


// ==================================================
// INVOICE MODULE
// ==================================================

function updateCustomerDropdown() {

    const select = document.getElementById("invoice-customer");
    const selectedValue = select.value;

    select.innerHTML = `
        <option value="">Select customer</option>
    `;

    customers.forEach(customer => {
        select.innerHTML += `
            <option value="${customer.customer_id}">
                ${escapeHTML(customer.name)}
                (ID: ${customer.customer_id})
            </option>
        `;
    });

    if (customers.some(c => String(c.customer_id) === selectedValue)) {
        select.value = selectedValue;
    }
}


// Add invoice item row

function addInvoiceItem() {

    const table = document.getElementById("invoice-items");

    const row = document.createElement("tr");

    row.innerHTML = `
        <td><input class="item-description" placeholder="Product or service" aria-label="Item" required></td>
        <td><input class="item-quantity" type="number" min="1" step="1" value="1" aria-label="Quantity" required></td>
        <td><input class="item-price" type="number" min="0" step="0.01" placeholder="0.00" aria-label="Unit price in rupees" required></td>
        <td class="num line-total">₹0.00</td>
        <td><button type="button" class="link-btn danger remove-item">Remove</button></td>
    `;

    table.appendChild(row);

    row.querySelectorAll("input").forEach(input => {
        input.addEventListener("input", calculateInvoice);
    });

    calculateInvoice();
}

document.getElementById("add-item-btn")
    .addEventListener("click", addInvoiceItem);


document.getElementById("invoice-items")
    .addEventListener("click", event => {

    if (event.target.classList.contains("remove-item")) {
        event.target.closest("tr").remove();
        calculateInvoice();
    }
});


// Calculate invoice amount

function calculateInvoice() {

    let subtotal = 0;

    document.querySelectorAll("#invoice-items tr").forEach(row => {

        const quantity = Number(
            row.querySelector(".item-quantity").value
        );

        const price = Number(
            row.querySelector(".item-price").value
        );

        let line = 0;

        if (quantity > 0 && price >= 0) {
            // Same rounding as the server: price to paise, then multiply
            line = quantity * Math.round(price * 100);
        }

        subtotal += line;
        row.querySelector(".line-total").textContent = money(line);
    });

    const tax = Math.max(0, Math.round(Number($("invoice-tax").value) * 100) || 0);
    const discount = Math.max(0, Math.round(Number($("invoice-discount").value) * 100) || 0);

    const total = subtotal + tax - discount;

    document.getElementById("subtotal-display").textContent =
        money(subtotal);

    document.getElementById("tax-display").textContent =
        money(tax);

    document.getElementById("discount-display").textContent =
        money(discount);

    document.getElementById("total-display").textContent =
        money(total);

    return { subtotal, tax, discount, total };
}

document.getElementById("invoice-tax")
    .addEventListener("input", calculateInvoice);

document.getElementById("invoice-discount")
    .addEventListener("input", calculateInvoice);


// Create invoice

function newInvoice() {
    if (customers.length === 0) {
        showToast("Add a customer first, then create the invoice.");
        newCustomer();
        return;
    }

    openDialog("invoice-dialog");
}

$("invoice-form").addEventListener("submit", event => {

    event.preventDefault();

    submitForm(event.target, async () => {
        const rows = [
            ...document.querySelectorAll("#invoice-items tr")
        ];

        if (rows.length === 0) {
            throw new Error("Add at least one invoice item.");
        }

        const items = rows.map(row => {

            const description = row.querySelector(
                ".item-description"
            ).value.trim();

            const quantity = Number(
                row.querySelector(".item-quantity").value
            );

            const price = Number(
                row.querySelector(".item-price").value
            );

            if (
                !description ||
                !Number.isInteger(quantity) ||
                quantity <= 0 ||
                !Number.isFinite(price) ||
                price < 0
            ) {
                throw new Error("Check your invoice item details.");
            }

            return {
                description,
                quantity,
                unit_price_paise: toPaise(price)
            };
        });

        const amounts = calculateInvoice();

        if (amounts.total < 0) {
            throw new Error("Discount cannot exceed subtotal plus tax.");
        }

        const invoice = {
            invoice_number: document.getElementById("invoice-number").value.trim(),
            customer_id: Number(
                document.getElementById("invoice-customer").value
            ),
            invoice_date: document.getElementById("invoice-date").value,
            due_date: document.getElementById("due-date").value,
            tax_paise: amounts.tax,
            discount_paise: amounts.discount,
            items
        };

        await apiRequest("/invoices", {
            method: "POST",
            body: JSON.stringify(invoice)
        });

        $("invoice-dialog").close();
        showToast("Invoice created");

        document.getElementById("invoice-form").reset();
        document.getElementById("invoice-items").innerHTML = "";

        addInvoiceItem();
        setInvoiceDates();

        await loadAllData();
    });
});


// Display invoices

function displayInvoices() {

    const table = $("invoices-table");
    const query = $("invoice-search").value.trim().toLowerCase();

    const shown = invoices.filter(invoice => {
        const matchesFilter =
            invoiceFilter === "all" ||
            (invoiceFilter === "overdue"
                ? isOverdue(invoice)
                : invoice.payment_status === invoiceFilter);

        return matchesFilter &&
            `${invoice.invoice_number} ${invoice.customer_name}`
                .toLowerCase().includes(query);
    });

    if (shown.length === 0) {
        table.innerHTML = invoices.length
            ? emptyRow(9, "No invoices match this filter.")
            : emptyRow(9, "No invoices yet.", "new-invoice", "Create your first invoice");
        return;
    }

    table.innerHTML = shown.map(invoice => {
        const id = invoice.invoice_id;
        const due = amountDue(invoice);

        const pay = due > 0
            ? `<button class="link-btn" data-action="pay-invoice" data-id="${id}">Pay</button>`
            : "";

        // The server refuses to cancel an invoice that has payments
        const cancel =
            invoice.invoice_status !== "cancelled" && invoice.total_paid_paise === 0
                ? `<button class="link-btn danger" data-action="cancel-invoice" data-id="${id}">Cancel</button>`
                : "";

        return `
            <tr>
                <td><strong>${escapeHTML(invoice.invoice_number)}</strong></td>
                <td>${escapeHTML(invoice.customer_name)}</td>
                <td class="nowrap">${formatDate(invoice.invoice_date)}</td>
                <td class="nowrap">${formatDate(invoice.due_date)}${isOverdue(invoice) ? '<span class="sub is-due">Overdue</span>' : ""}</td>
                <td class="num">${money(invoice.total_paise)}</td>
                <td class="num">${money(invoice.total_paid_paise)}</td>
                <td class="num"><strong>${money(due)}</strong></td>
                <td>${statusHTML(invoice.payment_status)}</td>
                <td>
                    <div class="row-actions">
                        <button class="link-btn" data-action="view-invoice" data-id="${id}">View</button>
                        ${pay}
                        ${cancel}
                    </div>
                </td>
            </tr>
        `;
    }).join("");
}


// View invoice details

async function viewInvoice(id) {

    try {
        const invoice = await apiRequest(`/invoices/${id}`);
        const c = invoice.customer;

        $("invoice-details").innerHTML = `
            <div class="doc">
                <header class="doc-head">
                    <div>
                        <h2>Invoice ${escapeHTML(invoice.invoice_number)}</h2>
                        ${statusHTML(invoice.payment_status)}
                    </div>
                    <div class="doc-meta">
                        <p>Issued ${formatDate(invoice.invoice_date)}</p>
                        <p>Due ${formatDate(invoice.due_date)}</p>
                    </div>
                </header>

                <div class="bill-to">
                    Billed to
                    <strong>${escapeHTML(c.name)}</strong>
                    ${escapeHTML(c.address)}<br>
                    ${escapeHTML(c.phone)}<br>
                    ${escapeHTML(c.email)}
                </div>

                <div class="table-wrapper">
                    <table>
                        <thead>
                            <tr><th>Item</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Amount</th></tr>
                        </thead>
                        <tbody>
                            ${invoice.items.map(item => `
                                <tr>
                                    <td>${escapeHTML(item.description)}</td>
                                    <td class="num">${item.quantity}</td>
                                    <td class="num">${money(item.unit_price_paise)}</td>
                                    <td class="num">${money(item.line_total_paise)}</td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>

                <dl class="totals doc-totals">
                    <div><dt>Subtotal</dt><dd>${money(invoice.subtotal_paise)}</dd></div>
                    <div><dt>Tax</dt><dd>${money(invoice.tax_paise)}</dd></div>
                    <div><dt>Discount</dt><dd>${money(invoice.discount_paise)}</dd></div>
                    <div><dt>Total</dt><dd>${money(invoice.total_paise)}</dd></div>
                    <div><dt>Paid</dt><dd>${money(invoice.total_paid_paise)}</dd></div>
                    <div class="grand"><dt>Balance due</dt><dd>${money(amountDue(invoice))}</dd></div>
                </dl>

                <h3>Payments</h3>
                <div class="table-wrapper">
                    <table>
                        <thead>
                            <tr><th>Date</th><th>Method</th><th>Reference</th><th class="num">Amount</th></tr>
                        </thead>
                        <tbody>
                            ${invoice.payments.length ? invoice.payments.map(p => `
                                <tr>
                                    <td>${formatDate(p.payment_date)}</td>
                                    <td>${escapeHTML(METHODS[p.payment_method] || p.payment_method)}</td>
                                    <td>${escapeHTML(p.transaction_reference || "-")}</td>
                                    <td class="num">${money(p.amount_paise)}</td>
                                </tr>
                            `).join("") : emptyRow(4, "No payments recorded.")}
                        </tbody>
                    </table>
                </div>
            </div>

            <div class="form-actions no-print">
                <button class="secondary-btn" data-action="close">Close</button>
                <button class="secondary-btn" data-action="print">Print or save as PDF</button>
                ${amountDue(invoice) > 0
                    ? `<button class="primary-btn" data-action="pay-invoice" data-id="${invoice.invoice_id}">Record payment</button>`
                    : ""}
            </div>
        `;

        openDialog("invoice-detail-panel");

    } catch (error) {
        showToast(error.message);
    }
}


// Cancel invoice

async function cancelInvoice(id) {

    const invoice = invoices.find(i => i.invoice_id === id);

    if (!await askConfirm(
        `Cancel invoice ${invoice?.invoice_number ?? ""}?`,
        "It stays in your records as cancelled and can't be reopened.",
        "Cancel invoice"
    )) return;

    try {
        await apiRequest(`/invoices/${id}/cancel`, { method: "PATCH" });

        showToast("Invoice cancelled");
        await loadAllData();

    } catch (error) {
        showToast(error.message);
    }
}


// ==================================================
// PAYMENT MODULE
// ==================================================

function updatePaymentDropdown() {

    const select = document.getElementById("payment-invoice");

    const selectedValue = select.value;

    const pendingInvoices = invoices.filter(invoice =>
        invoice.balance_paise > 0 &&
        invoice.invoice_status !== "cancelled"
    );

    select.innerHTML = `
        <option value="">Select invoice</option>
    `;

    pendingInvoices.forEach(invoice => {

        select.innerHTML += `
            <option value="${invoice.invoice_id}">
                ${escapeHTML(invoice.invoice_number)}
                · ${escapeHTML(invoice.customer_name)} · ${money(invoice.balance_paise)} due
            </option>
        `;
    });

    if (pendingInvoices.some(i => String(i.invoice_id) === selectedValue)) {
        select.value = selectedValue;
    }
}


// Record payment

function selectedInvoice() {
    return invoices.find(
        i => String(i.invoice_id) === $("payment-invoice").value
    );
}

// Offer the full balance and stop over-payment before it is sent
function updatePaymentHint() {
    const invoice = selectedInvoice();
    const due = invoice ? amountDue(invoice) : 0;

    $("pay-full").hidden = due === 0;
    $("pay-full").textContent = `Use full balance of ${money(due)}`;

    if (due > 0) $("payment-amount").max = (due / 100).toFixed(2);
    else $("payment-amount").removeAttribute("max");
}

function newPayment(invoiceId) {
    if (!invoices.some(i => amountDue(i) > 0)) {
        showToast("There are no unpaid invoices.");
        return;
    }

    $("payment-form").reset();
    setPaymentDate();
    $("payment-invoice").value = invoiceId ? String(invoiceId) : "";
    updatePaymentHint();

    if ($("invoice-detail-panel").open) $("invoice-detail-panel").close();
    openDialog("payment-dialog");
}

$("payment-invoice").addEventListener("change", updatePaymentHint);

$("pay-full").addEventListener("click", () => {
    $("payment-amount").value = $("payment-amount").max;
});

$("payment-form").addEventListener("submit", event => {

    event.preventDefault();

    submitForm(event.target, async () => {
        const invoiceId = $("payment-invoice").value;

        const payment = {
            amount_paise: toPaise($("payment-amount").value),
            payment_date: $("payment-date").value,
            payment_method: $("payment-method").value,
            transaction_reference: $("payment-reference").value.trim() || null
        };

        await apiRequest(`/invoices/${invoiceId}/payments`, {
            method: "POST",
            body: JSON.stringify(payment)
        });

        $("payment-dialog").close();
        showToast("Payment recorded");
        await loadAllData();
    });
});


// Display payments

function displayPayments() {

    const table = $("payments-table");
    const query = $("payment-search").value.trim().toLowerCase();

    const shown = payments.filter(p =>
        [p.invoice_number, METHODS[p.payment_method], p.transaction_reference || ""]
            .join(" ").toLowerCase().includes(query)
    );

    if (shown.length === 0) {
        table.innerHTML = payments.length
            ? emptyRow(6, "No payments match your search.")
            : emptyRow(6, "No payments recorded yet.");
        return;
    }

    table.innerHTML = shown.map(payment => `
        <tr>
            <td>${payment.payment_id}</td>
            <td class="nowrap">${formatDate(payment.payment_date)}</td>
            <td><button class="link-btn" data-action="view-invoice" data-id="${payment.invoice_id}">${escapeHTML(payment.invoice_number)}</button></td>
            <td>${escapeHTML(METHODS[payment.payment_method] || payment.payment_method)}</td>
            <td>${escapeHTML(payment.transaction_reference || "-")}</td>
            <td class="num money-in"><strong>${money(payment.amount_paise)}</strong></td>
        </tr>
    `).join("");
}


// ==================================================
// DASHBOARD
// ==================================================

function updateDashboard() {

    const collected = payments.reduce((sum, p) => sum + p.amount_paise, 0);
    const outstanding = invoices.reduce((sum, i) => sum + amountDue(i), 0);
    const billed = collected + outstanding;
    const percent = billed ? Math.floor(collected / billed * 100) : 0;
    const overdue = invoices.filter(isOverdue);

    $("total-customers").textContent = customers.length;
    $("total-invoices").textContent = invoices.length;
    $("total-collected").textContent = money(collected);
    $("total-outstanding").textContent = money(outstanding);
    $("total-billed").textContent = money(billed);

    $("overdue-note").textContent = overdue.length
        ? `${money(overdue.reduce((sum, i) => sum + amountDue(i), 0))} of this is overdue`
        : "Nothing overdue";
    $("overdue-note").classList.toggle("is-due", overdue.length > 0);

    const summary = billed
        ? `${percent}% of billed amount collected`
        : "Nothing billed yet";

    $("meter").firstElementChild.style.width = percent + "%";
    $("meter").setAttribute("aria-label", summary);
    $("meter-text").textContent = summary;

    $("nav-invoices").textContent = overdue.length || "";
    $("nav-invoices").title = overdue.length ? `${overdue.length} overdue` : "";

    $("recent-invoices").innerHTML = invoices.length
        ? invoices.slice(0, 5).map(invoice => `
            <tr>
                <td><button class="link-btn" data-action="view-invoice" data-id="${invoice.invoice_id}">${escapeHTML(invoice.invoice_number)}</button></td>
                <td>${escapeHTML(invoice.customer_name)}</td>
                <td class="num">${money(invoice.total_paise)}</td>
                <td>${statusHTML(invoice.payment_status)}</td>
            </tr>
        `).join("")
        : emptyRow(4, "No invoices yet.", "new-invoice", "Create your first invoice");

    const owed = new Map();

    invoices.forEach(i => {
        if (amountDue(i) === 0) return;

        const entry = owed.get(i.customer_id) || { name: i.customer_name, total: 0 };
        entry.total += amountDue(i);
        owed.set(i.customer_id, entry);
    });

    $("debtors").innerHTML = owed.size
        ? [...owed.values()]
            .sort((a, b) => b.total - a.total)
            .slice(0, 5)
            .map(d => `<li><span>${escapeHTML(d.name)}</span><strong>${money(d.total)}</strong></li>`)
            .join("")
        : '<li class="empty">No one owes you anything.</li>';
}


// ==================================================
// EVENTS
// ==================================================

document.addEventListener("click", event => {

    const button = event.target.closest("[data-action]");

    if (!button) return;

    const id = Number(button.dataset.id);

    const actions = {
        "new-customer": newCustomer,
        "edit-customer": () => editCustomer(id),
        "delete-customer": () => deleteCustomer(id),
        "new-invoice": newInvoice,
        "view-invoice": () => viewInvoice(id),
        "cancel-invoice": () => cancelInvoice(id),
        "new-payment": () => newPayment(),
        "pay-invoice": () => newPayment(id),
        "go": () => showPage(button.dataset.target),
        "close": () => button.closest("dialog").close(),
        "print": () => window.print(),
        "retry": loadAllData
    };

    actions[button.dataset.action]?.();
});

$("invoice-filters").addEventListener("click", event => {
    const button = event.target.closest("[data-filter]");

    if (!button) return;

    invoiceFilter = button.dataset.filter;

    $("invoice-filters").querySelectorAll("button").forEach(b => {
        b.setAttribute("aria-pressed", b === button);
    });

    displayInvoices();
});

$("invoice-search").addEventListener("input", displayInvoices);
$("payment-search").addEventListener("input", displayPayments);
$("customer-search").addEventListener("input", displayCustomers);


// ==================================================
// DATE INITIALIZATION
// ==================================================

function setInvoiceDates() {

    const today = localDate();

    document.getElementById("invoice-date").value = today;
    document.getElementById("due-date").value = today;
}

function setPaymentDate() {
    document.getElementById("payment-date").value = localDate();
}


// ==================================================
// INITIALIZE APPLICATION
// ==================================================

addInvoiceItem();

setInvoiceDates();
setPaymentDate();

showPage(location.hash.slice(1));
