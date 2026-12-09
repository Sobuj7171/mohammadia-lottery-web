DROP TABLE IF EXISTS retailers;
DROP TABLE IF EXISTS daily_sales;
DROP TABLE IF EXISTS offer_gift_status;
DROP TABLE IF EXISTS incentive_payouts;
DROP TABLE IF EXISTS lottery_gifts;
DROP TABLE IF EXISTS lottery_winners;
DROP TABLE IF EXISTS audit_log;
DROP TABLE IF EXISTS srs;

CREATE TABLE retailers (
  lookup_key TEXT PRIMARY KEY,
  retailer_id TEXT,
  dsr TEXT NOT NULL,
  name TEXT NOT NULL,
  market TEXT,
  owner TEXT,
  bkash TEXT,
  target INTEGER DEFAULT 0,
  approved_sold INTEGER DEFAULT 0,
  sale_amount REAL DEFAULT 0,
  cash_paid REAL DEFAULT 0,
  due_amount REAL DEFAULT 0,
  photo_url TEXT
);

CREATE TABLE daily_sales (
  entry_id TEXT PRIMARY KEY,
  sale_date TEXT NOT NULL,
  retailer_key TEXT NOT NULL,
  retailer_id TEXT,
  dsr TEXT NOT NULL,
  retailer_name TEXT NOT NULL,
  market TEXT,
  sale_pcs INTEGER DEFAULT 0,
  sale_amount REAL DEFAULT 0,
  cash_paid REAL DEFAULT 0,
  invoice_no TEXT,
  status TEXT DEFAULT 'Pending',
  entered_by TEXT,
  approved_by TEXT,
  note TEXT
);

CREATE TABLE offer_gift_status (
  retailer_key TEXT PRIMARY KEY,
  status TEXT DEFAULT '',
  delivery_date TEXT DEFAULT '',
  receiver_note TEXT DEFAULT '',
  updated_by TEXT DEFAULT ''
);

CREATE TABLE incentive_payouts (
  payout_id TEXT PRIMARY KEY,
  payout_date TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount REAL DEFAULT 0,
  paid_by TEXT,
  note TEXT
);

CREATE TABLE lottery_gifts (
  id TEXT PRIMARY KEY,
  slab_key TEXT,
  name TEXT NOT NULL,
  qty INTEGER DEFAULT 1,
  photo_url TEXT,
  updated_by TEXT,
  updated_at TEXT
);

CREATE TABLE lottery_winners (
  id TEXT PRIMARY KEY,
  draw_date TEXT NOT NULL,
  month_str TEXT NOT NULL,
  tier_label TEXT,
  lookup_key TEXT NOT NULL,
  dsr TEXT NOT NULL,
  retailer_name TEXT NOT NULL,
  market TEXT,
  qualified_qty INTEGER DEFAULT 0,
  prize TEXT NOT NULL,
  retailer_photo TEXT,
  gift_photo TEXT,
  delivery_photo TEXT,
  status TEXT DEFAULT 'Selected',
  updated_by TEXT
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_by TEXT,
  updated_at TEXT
);

CREATE TABLE srs (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  area TEXT,
  active INTEGER DEFAULT 1
);

INSERT INTO srs (code, name, phone, area, active) VALUES
('MILON', 'MILON', '', 'Satkhira Sadar', 1),
('HABIB', 'HABIB', '', 'Kalaroa', 1),
('RANA', 'RANA', '', 'Paruliya / Satkhira', 1),
('RUHUL', 'RUHUL', '', 'Basdha / Satkhira', 1),
('MAMUN', 'MAMUN', '', 'All Area', 1),
('CHANDAN', 'CHANDAN', '', 'All Area', 1);
