from fastapi.middleware.cors import CORSMiddleware
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from datetime import date
from typing import Literal
import sqlite3

from database import get_connection, create_tables


# Initialize database
create_tables()

app = FastAPI(
    title="Invoice and Payment Management System",
    description="Backend using FastAPI and SQLite",
    version="1.0"
)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"]
)


# ==================================================
# PYDANTIC MODELS
# ==================================================

class Customer(BaseModel):
    name: str = Field(min_length=1)
    email: str
    phone: str
    address: str


class InvoiceItem(BaseModel):
    description: str = Field(min_length=1)
    quantity: int = Field(gt=0)
    unit_price_paise: int = Field(ge=0)


class InvoiceCreate(BaseModel):
    invoice_number: str
    customer_id: int
    invoice_date: date
    due_date: date
    tax_paise: int = Field(default=0, ge=0)
    discount_paise: int = Field(default=0, ge=0)
    items: list[InvoiceItem] = Field(min_length=1)


class PaymentCreate(BaseModel):
    amount_paise: int = Field(gt=0)
    payment_date: date
    payment_method: Literal[
        "cash", "upi", "card", "bank_transfer"
    ]
    transaction_reference: str | None = None


# ==================================================
# HELPER FUNCTIONS
# ==================================================

def get_payment_summary(cursor, invoice_id):

    cursor.execute("""
        SELECT COALESCE(SUM(amount_paise), 0)
        AS total_paid
        FROM payments
        WHERE invoice_id = ?
    """, (invoice_id,))

    result = cursor.fetchone()

    return result["total_paid"]


def calculate_payment_status(total, paid, invoice_status):

    if invoice_status == "cancelled":
        return "cancelled"

    if paid == 0:
        return "unpaid"

    if paid < total:
        return "partially_paid"

    return "paid"


def get_invoice_details(cursor, invoice_id):

    cursor.execute("""
        SELECT *
        FROM invoices
        WHERE invoice_id = ?
    """, (invoice_id,))

    invoice = cursor.fetchone()

    if invoice is None:
        return None

    invoice = dict(invoice)

    # Get customer details
    cursor.execute("""
        SELECT *
        FROM customers
        WHERE customer_id = ?
    """, (invoice["customer_id"],))

    customer = cursor.fetchone()

    # Get invoice items
    cursor.execute("""
        SELECT *
        FROM invoice_items
        WHERE invoice_id = ?
    """, (invoice_id,))

    items = cursor.fetchall()

    # Get payments
    cursor.execute("""
        SELECT *
        FROM payments
        WHERE invoice_id = ?
        ORDER BY payment_id
    """, (invoice_id,))

    payments = cursor.fetchall()

    total_paid = get_payment_summary(cursor, invoice_id)

    invoice["customer"] = dict(customer)
    invoice["items"] = [dict(item) for item in items]
    invoice["payments"] = [dict(payment) for payment in payments]
    invoice["total_paid_paise"] = total_paid
    invoice["balance_paise"] = invoice["total_paise"] - total_paid

    invoice["payment_status"] = calculate_payment_status(
        invoice["total_paise"],
        total_paid,
        invoice["invoice_status"]
    )

    return invoice


# ==================================================
# HOME API
# ==================================================

@app.get("/")
def home():
    return {
        "message": "Welcome to Invoice and Payment Management System"
    }


# ==================================================
# CUSTOMER APIs
# ==================================================

# Add customer
@app.post("/customers", status_code=201)
def create_customer(customer: Customer):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            INSERT INTO customers
            (name, email, phone, address)
            VALUES (?, ?, ?, ?)
        """, (
            customer.name,
            customer.email,
            customer.phone,
            customer.address
        ))

        conn.commit()

        return {
            "message": "Customer added successfully",
            "customer_id": cursor.lastrowid
        }

    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=400,
            detail="Customer email already exists"
        )

    finally:
        conn.close()


# Get all customers
@app.get("/customers")
def get_customers():

    conn = get_connection()

    try:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM customers")

        customers = cursor.fetchall()

        return [dict(customer) for customer in customers]

    finally:
        conn.close()


# Get customer by ID
@app.get("/customers/{customer_id}")
def get_customer(customer_id: int):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            SELECT * FROM customers
            WHERE customer_id = ?
        """, (customer_id,))

        customer = cursor.fetchone()

        if customer is None:
            raise HTTPException(
                status_code=404,
                detail="Customer not found"
            )

        return dict(customer)

    finally:
        conn.close()


# Update customer
@app.put("/customers/{customer_id}")
def update_customer(customer_id: int, customer: Customer):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            UPDATE customers
            SET name = ?, email = ?, phone = ?, address = ?
            WHERE customer_id = ?
        """, (
            customer.name,
            customer.email,
            customer.phone,
            customer.address,
            customer_id
        ))

        if cursor.rowcount == 0:
            raise HTTPException(
                status_code=404,
                detail="Customer not found"
            )

        conn.commit()

        return {"message": "Customer updated successfully"}

    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=400,
            detail="Email already belongs to another customer"
        )

    finally:
        conn.close()


# Delete customer
@app.delete("/customers/{customer_id}")
def delete_customer(customer_id: int):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            DELETE FROM customers
            WHERE customer_id = ?
        """, (customer_id,))

        if cursor.rowcount == 0:
            raise HTTPException(
                status_code=404,
                detail="Customer not found"
            )

        conn.commit()

        return {"message": "Customer deleted successfully"}

    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=400,
            detail="Cannot delete customer because invoices exist"
        )

    finally:
        conn.close()


# ==================================================
# INVOICE APIs
# ==================================================

# Create invoice with multiple items
@app.post("/invoices", status_code=201)
def create_invoice(invoice: InvoiceCreate):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        # Check whether customer exists
        cursor.execute("""
            SELECT customer_id FROM customers
            WHERE customer_id = ?
        """, (invoice.customer_id,))

        if cursor.fetchone() is None:
            raise HTTPException(
                status_code=404,
                detail="Customer not found"
            )

        if invoice.due_date < invoice.invoice_date:
            raise HTTPException(
                status_code=400,
                detail="Due date cannot be before invoice date"
            )

        # Calculate subtotal
        subtotal = sum(
            item.quantity * item.unit_price_paise
            for item in invoice.items
        )

        if invoice.discount_paise > subtotal + invoice.tax_paise:
            raise HTTPException(
                status_code=400,
                detail="Discount cannot exceed subtotal plus tax"
            )

        total = (
            subtotal
            + invoice.tax_paise
            - invoice.discount_paise
        )

        # Insert invoice
        cursor.execute("""
            INSERT INTO invoices (
                invoice_number,
                customer_id,
                invoice_date,
                due_date,
                subtotal_paise,
                tax_paise,
                discount_paise,
                total_paise
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            invoice.invoice_number,
            invoice.customer_id,
            invoice.invoice_date.isoformat(),
            invoice.due_date.isoformat(),
            subtotal,
            invoice.tax_paise,
            invoice.discount_paise,
            total
        ))

        invoice_id = cursor.lastrowid

        # Insert invoice items
        for item in invoice.items:

            line_total = (
                item.quantity * item.unit_price_paise
            )

            cursor.execute("""
                INSERT INTO invoice_items (
                    invoice_id,
                    description,
                    quantity,
                    unit_price_paise,
                    line_total_paise
                )
                VALUES (?, ?, ?, ?, ?)
            """, (
                invoice_id,
                item.description,
                item.quantity,
                item.unit_price_paise,
                line_total
            ))

        conn.commit()

        return {
            "message": "Invoice created successfully",
            "invoice_id": invoice_id,
            "subtotal_paise": subtotal,
            "tax_paise": invoice.tax_paise,
            "discount_paise": invoice.discount_paise,
            "total_paise": total
        }

    except sqlite3.IntegrityError:
        conn.rollback()
        raise HTTPException(
            status_code=400,
            detail="Invoice number already exists or database constraint failed"
        )

    except Exception:
        conn.rollback()
        raise

    finally:
        conn.close()


# Get all invoices
@app.get("/invoices")
def get_all_invoices():

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            SELECT
                invoices.*,
                customers.name AS customer_name
            FROM invoices
            JOIN customers
            ON invoices.customer_id = customers.customer_id
            ORDER BY invoices.invoice_id DESC
        """)

        invoices = cursor.fetchall()

        result = []

        for row in invoices:
            invoice = dict(row)

            paid = get_payment_summary(
                cursor,
                invoice["invoice_id"]
            )

            invoice["total_paid_paise"] = paid
            invoice["balance_paise"] = (
                invoice["total_paise"] - paid
            )

            invoice["payment_status"] = calculate_payment_status(
                invoice["total_paise"],
                paid,
                invoice["invoice_status"]
            )

            result.append(invoice)

        return result

    finally:
        conn.close()


# Get one invoice with items and payment history
@app.get("/invoices/{invoice_id}")
def get_invoice(invoice_id: int):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        invoice = get_invoice_details(cursor, invoice_id)

        if invoice is None:
            raise HTTPException(
                status_code=404,
                detail="Invoice not found"
            )

        return invoice

    finally:
        conn.close()


# Cancel invoice
@app.patch("/invoices/{invoice_id}/cancel")
def cancel_invoice(invoice_id: int):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            SELECT invoice_status
            FROM invoices
            WHERE invoice_id = ?
        """, (invoice_id,))

        invoice = cursor.fetchone()

        if invoice is None:
            raise HTTPException(
                status_code=404,
                detail="Invoice not found"
            )

        if invoice["invoice_status"] == "cancelled":
            raise HTTPException(
                status_code=400,
                detail="Invoice is already cancelled"
            )

        paid = get_payment_summary(cursor, invoice_id)

        if paid > 0:
            raise HTTPException(
                status_code=400,
                detail="Cannot cancel an invoice that has payments"
            )

        cursor.execute("""
            UPDATE invoices
            SET invoice_status = 'cancelled'
            WHERE invoice_id = ?
        """, (invoice_id,))

        conn.commit()

        return {"message": "Invoice cancelled successfully"}

    finally:
        conn.close()


# ==================================================
# PAYMENT APIs
# ==================================================

# Record payment
@app.post("/invoices/{invoice_id}/payments", status_code=201)
def create_payment(invoice_id: int, payment: PaymentCreate):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        # Check invoice
        cursor.execute("""
            SELECT total_paise, invoice_status
            FROM invoices
            WHERE invoice_id = ?
        """, (invoice_id,))

        invoice = cursor.fetchone()

        if invoice is None:
            raise HTTPException(
                status_code=404,
                detail="Invoice not found"
            )

        if invoice["invoice_status"] == "cancelled":
            raise HTTPException(
                status_code=400,
                detail="Cannot pay a cancelled invoice"
            )

        # Calculate previous payments
        already_paid = get_payment_summary(
            cursor,
            invoice_id
        )

        balance = invoice["total_paise"] - already_paid

        if payment.amount_paise > balance:
            raise HTTPException(
                status_code=400,
                detail="Payment exceeds the outstanding balance"
            )

        # Save payment
        cursor.execute("""
            INSERT INTO payments (
                invoice_id,
                amount_paise,
                payment_date,
                payment_method,
                transaction_reference
            )
            VALUES (?, ?, ?, ?, ?)
        """, (
            invoice_id,
            payment.amount_paise,
            payment.payment_date.isoformat(),
            payment.payment_method,
            payment.transaction_reference
        ))

        conn.commit()

        new_total_paid = already_paid + payment.amount_paise
        remaining = invoice["total_paise"] - new_total_paid

        status = calculate_payment_status(
            invoice["total_paise"],
            new_total_paid,
            invoice["invoice_status"]
        )

        return {
            "message": "Payment recorded successfully",
            "invoice_id": invoice_id,
            "amount_paid_paise": payment.amount_paise,
            "total_paid_paise": new_total_paid,
            "remaining_balance_paise": remaining,
            "payment_status": status
        }

    finally:
        conn.close()


# Get payment history for an invoice
@app.get("/invoices/{invoice_id}/payments")
def get_invoice_payments(invoice_id: int):

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            SELECT invoice_id
            FROM invoices
            WHERE invoice_id = ?
        """, (invoice_id,))

        if cursor.fetchone() is None:
            raise HTTPException(
                status_code=404,
                detail="Invoice not found"
            )

        cursor.execute("""
            SELECT *
            FROM payments
            WHERE invoice_id = ?
            ORDER BY payment_id DESC
        """, (invoice_id,))

        payments = cursor.fetchall()

        return [dict(payment) for payment in payments]

    finally:
        conn.close()


# Get all payments
@app.get("/payments")
def get_all_payments():

    conn = get_connection()

    try:
        cursor = conn.cursor()

        cursor.execute("""
            SELECT
                payments.*,
                invoices.invoice_number
            FROM payments
            JOIN invoices
            ON payments.invoice_id = invoices.invoice_id
            ORDER BY payments.payment_id DESC
        """)

        payments = cursor.fetchall()

        return [dict(payment) for payment in payments]

    finally:
        conn.close()