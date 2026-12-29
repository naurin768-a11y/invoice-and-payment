
import sqlite3
from pathlib import Path

DB_NAME = Path(__file__).resolve().parent / "invoice.db"


def get_connection():
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def create_tables():
    conn = get_connection()
    cursor = conn.cursor()

    cursor.execute("""
    CREATE TABLE IF NOT EXISTS customers (
        customer_id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE,
        phone TEXT,
        address TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
    """)

    cursor.execute("""
    CREATE TABLE IF NOT EXISTS invoices (
        invoice_id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT NOT NULL UNIQUE,
        customer_id INTEGER NOT NULL,
        invoice_date TEXT NOT NULL,
        due_date TEXT NOT NULL,
        subtotal_paise INTEGER NOT NULL DEFAULT 0,
        tax_paise INTEGER NOT NULL DEFAULT 0,
        discount_paise INTEGER NOT NULL DEFAULT 0,
        total_paise INTEGER NOT NULL DEFAULT 0,
        invoice_status TEXT NOT NULL DEFAULT 'issued'
            CHECK(invoice_status IN ('draft', 'issued', 'cancelled')),
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (customer_id)
            REFERENCES customers(customer_id),

        CHECK(subtotal_paise >= 0),
        CHECK(tax_paise >= 0),
        CHECK(discount_paise >= 0),
        CHECK(total_paise >= 0)
    )
    """)

    cursor.execute("""
    CREATE TABLE IF NOT EXISTS invoice_items (
        item_id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL,
        description TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        unit_price_paise INTEGER NOT NULL,
        line_total_paise INTEGER NOT NULL,

        FOREIGN KEY (invoice_id)
            REFERENCES invoices(invoice_id),

        CHECK(quantity > 0),
        CHECK(unit_price_paise >= 0),
        CHECK(line_total_paise >= 0)
    )
    """)

    cursor.execute("""
    CREATE TABLE IF NOT EXISTS payments (
        payment_id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL,
        amount_paise INTEGER NOT NULL,
        payment_date TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        transaction_reference TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (invoice_id)
            REFERENCES invoices(invoice_id),

        CHECK(amount_paise > 0),
        CHECK(payment_method IN (
            'cash', 'upi', 'card', 'bank_transfer'
        ))
    )
    """)

    conn.commit()
    conn.close()

    print("Database tables created successfully!")
