CREATE TABLE IF NOT EXISTS retailers (
lookup_key TEXT PRIMARY KEY,
retailer_id TEXT,
dsr TEXT NOT NULL,
name TEXT NOT NULL,
market TEXT,
owner TEXT,
bkash TEXT,
target INTEGER DEFAULT 0,
approved_sold INTEGER DEFAULT 0,
due_amount REAL DEFAULT 0,
photo_url TEXT
);

CREATE TABLE IF NOT EXISTS lottery_gifts (
id TEXT PRIMARY KEY,
slab_key TEXT,
name TEXT NOT NULL,
qty INTEGER DEFAULT 1,
photo_url TEXT,
updated_by TEXT,
updated_at TEXT
);

CREATE TABLE IF NOT EXISTS lottery_winners (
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

CREATE TABLE IF NOT EXISTS srs (
code TEXT PRIMARY KEY,
name TEXT NOT NULL,
phone TEXT,
area TEXT,
active INTEGER DEFAULT 1
);

INSERT OR IGNORE INTO srs (code, name, phone, area, active) VALUES
('MILON', 'MILON', '', '', 1),
('CHANDAN', 'CHANDAN', '', '', 1),
('MAMUN', 'MAMUN', '', '', 1),
('HABIB', 'HABIB', '', '', 1),
('RANA', 'RANA', '', '', 1),
('RUHUL', 'RUHUL', '', '', 1);