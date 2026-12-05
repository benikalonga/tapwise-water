-- Water utility domain. People are never stored: accounts, sites and staff are opaque codes.

CREATE TABLE IF NOT EXISTS zones (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS zone_production (
  zone_code VARCHAR(32) NOT NULL,
  period CHAR(7) NOT NULL,
  produced_m3 INT UNSIGNED NOT NULL,
  recorded_by VARCHAR(64) NOT NULL,
  PRIMARY KEY (zone_code, period),
  CONSTRAINT fk_prod_zone FOREIGN KEY (zone_code) REFERENCES zones (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tariffs (
  customer_class ENUM('DOMESTIC', 'COMMERCIAL', 'INSTITUTION', 'KIOSK') NOT NULL PRIMARY KEY,
  fixed_charge INT UNSIGNED NOT NULL,
  bands JSON NOT NULL,
  sewer_bps INT UNSIGNED NOT NULL DEFAULT 0,
  vat_bps INT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS accounts (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  zone_code VARCHAR(32) NOT NULL,
  book_code VARCHAR(32) NOT NULL,
  walk_order INT UNSIGNED NOT NULL,
  customer_class ENUM('DOMESTIC', 'COMMERCIAL', 'INSTITUTION', 'KIOSK') NOT NULL,
  sewer_connected TINYINT(1) NOT NULL DEFAULT 0,
  dial_digits TINYINT UNSIGNED NOT NULL DEFAULT 5,
  register_value INT UNSIGNED NOT NULL DEFAULT 0,
  last_period CHAR(7) NULL,
  avg_m3 INT UNSIGNED NOT NULL DEFAULT 0,
  billed_months INT UNSIGNED NOT NULL DEFAULT 0,
  credit BIGINT NOT NULL DEFAULT 0,
  status ENUM('ACTIVE', 'DISCONNECTED') NOT NULL DEFAULT 'ACTIVE',
  KEY idx_account_book (zone_code, book_code, walk_order),
  CONSTRAINT fk_account_zone FOREIGN KEY (zone_code) REFERENCES zones (code),
  CONSTRAINT chk_credit CHECK (credit >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS readings (
  id CHAR(36) NOT NULL PRIMARY KEY,
  account_code VARCHAR(32) NOT NULL,
  period CHAR(7) NOT NULL,
  read_on DATE NOT NULL,
  flag ENUM('READ', 'NO_ACCESS', 'METER_DAMAGED', 'METER_REVERSED') NOT NULL,
  value INT UNSIGNED NULL,
  m3 INT UNSIGNED NOT NULL,
  rollover TINYINT(1) NOT NULL DEFAULT 0,
  estimated TINYINT(1) NOT NULL DEFAULT 0,
  anomaly ENUM('NONE', 'ZERO_USE', 'HIGH_USE', 'LOW_USE') NOT NULL DEFAULT 'NONE',
  read_by VARCHAR(64) NOT NULL,
  UNIQUE KEY uq_reading_period (account_code, period),
  CONSTRAINT fk_reading_account FOREIGN KEY (account_code) REFERENCES accounts (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bills (
  id CHAR(36) NOT NULL PRIMARY KEY,
  account_code VARCHAR(32) NOT NULL,
  zone_code VARCHAR(32) NOT NULL,
  period CHAR(7) NOT NULL,
  m3 INT UNSIGNED NOT NULL,
  estimated TINYINT(1) NOT NULL DEFAULT 0,
  line_items JSON NOT NULL,
  total BIGINT NOT NULL,
  paid BIGINT NOT NULL DEFAULT 0,
  due_on DATE NOT NULL,
  UNIQUE KEY uq_bill_period (account_code, period),
  KEY idx_bill_zone (zone_code, period),
  CONSTRAINT fk_bill_account FOREIGN KEY (account_code) REFERENCES accounts (code),
  CONSTRAINT chk_bill_paid CHECK (paid >= 0 AND paid <= total)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
  id CHAR(36) NOT NULL PRIMARY KEY,
  account_code VARCHAR(32) NOT NULL,
  zone_code VARCHAR(32) NOT NULL,
  amount BIGINT NOT NULL,
  channel ENUM('CASH', 'MOBILE_MONEY', 'BANK_DEPOSIT') NOT NULL,
  reference VARCHAR(40) NOT NULL DEFAULT '',
  paid_on DATE NOT NULL,
  allocations JSON NOT NULL,
  credit_added BIGINT NOT NULL DEFAULT 0,
  received_by VARCHAR(64) NOT NULL,
  KEY idx_payment_zone (zone_code, paid_on),
  CONSTRAINT fk_payment_account FOREIGN KEY (account_code) REFERENCES accounts (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS kiosks (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  zone_code VARCHAR(32) NOT NULL,
  price_per_litre INT UNSIGNED NOT NULL,
  last_closing_litres INT UNSIGNED NOT NULL DEFAULT 0,
  CONSTRAINT fk_kiosk_zone FOREIGN KEY (zone_code) REFERENCES zones (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS kiosk_days (
  id CHAR(36) NOT NULL PRIMARY KEY,
  kiosk_code VARCHAR(32) NOT NULL,
  day DATE NOT NULL,
  opening_litres INT UNSIGNED NOT NULL,
  closing_litres INT UNSIGNED NOT NULL,
  sales JSON NOT NULL,
  cash_declared BIGINT NOT NULL,
  result JSON NOT NULL,
  closed_by VARCHAR(64) NOT NULL,
  UNIQUE KEY uq_kiosk_day (kiosk_code, day),
  CONSTRAINT fk_kday_kiosk FOREIGN KEY (kiosk_code) REFERENCES kiosks (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS service_requests (
  id CHAR(36) NOT NULL PRIMARY KEY,
  type ENUM('NEW_CONNECTION', 'DISCONNECTION', 'RECONNECTION', 'METER_CHANGE') NOT NULL,
  zone_code VARCHAR(32) NOT NULL,
  account_code VARCHAR(32) NULL,
  site_ref VARCHAR(40) NOT NULL,
  status VARCHAR(24) NOT NULL,
  opened_on DATE NOT NULL,
  history JSON NOT NULL,
  KEY idx_request_zone (zone_code, status),
  CONSTRAINT fk_request_zone FOREIGN KEY (zone_code) REFERENCES zones (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
