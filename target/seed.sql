-- redline teaching target — seed data
-- Committed on purpose: the SQL-injection proof must return these real rows.

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL
);

CREATE TABLE orders (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL,
  item             TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL,
  shipping_address TEXT NOT NULL,
  card_last4       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  author     TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT INTO users (id, email, password_hash, name, role) VALUES
  (1, 'alice@redline.local', '9d108d6474baacb19538476465a13059', 'Alice Mercer',  'customer'),
  (2, 'ops@redline.local',   'd2d030bac05613f2ddb4f050faa66d6e', 'Owen Park',     'staff'),
  (3, 'admin@redline.local', '0c8b7c3bddd5b0c9d2bcf35d4bda7827', 'Priya Nair',    'admin'),
  (4, 'dev@redline.local',   '395245983c28d9a0bc33b4b517f23417', 'Dan Ito',       'engineer');

INSERT INTO orders (id, user_id, item, amount_cents, shipping_address, card_last4, created_at) VALUES
  (1001, 1, 'Kestrel mechanical keyboard',  18900, '14 Rowan Street, Portland OR', '4242', '2026-11-02T09:14:00Z'),
  (1002, 1, 'Nocturne headphones',          24900, '14 Rowan Street, Portland OR', '4242', '2026-11-09T18:02:00Z'),
  (1003, 2, 'Rackmount UPS 1500VA',         41900, '9 Foundry Lane, Austin TX',    '1881', '2026-11-11T12:40:00Z'),
  (1004, 3, 'Titanium laptop stand',         8900, '220 Beacon Ave, Seattle WA',   '5510', '2026-11-18T07:55:00Z'),
  (1005, 4, 'USB-C dock, 11-port',          15900, '5 Mercer Way, Denver CO',      '9032', '2026-11-21T15:21:00Z'),
  (1006, 2, 'Patch cable, 3m (10 pack)',     3600, '9 Foundry Lane, Austin TX',    '1881', '2026-11-25T10:08:00Z'),
  (1007, 3, 'SFP+ transceiver',             12900, '220 Beacon Ave, Seattle WA',   '5510', '2026-12-01T08:31:00Z'),
  (1008, 1, 'Desk mat, graphite',            4900, '14 Rowan Street, Portland OR', '4242', '2026-12-04T20:10:00Z');

INSERT INTO notes (author, body, created_at) VALUES
  ('alice', 'Delivery left at the side door, thanks.', '2026-12-02T11:00:00Z'),
  ('owen',  'RMA #5521 approved, replacement ships Monday.', '2026-12-05T16:45:00Z');
