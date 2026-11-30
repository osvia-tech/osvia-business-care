function addColumn(db, table, definition) {
  const name = definition.split(/\s+/)[0];
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some((column) => column.name === name);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}

export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ble_sensors (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      reference TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      location TEXT,
      customer_visible INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1,
      temp_min_c REAL,
      temp_max_c REAL,
      humidity_min_percent REAL,
      humidity_max_percent REAL,
      battery_min_percent REAL,
      breach_readings INTEGER NOT NULL DEFAULT 2,
      last_reading_at TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ble_sensor_readings (
      id INTEGER PRIMARY KEY,
      sensor_id INTEGER NOT NULL REFERENCES ble_sensors(id) ON DELETE CASCADE,
      recorded_at TEXT NOT NULL,
      temperature_c REAL,
      humidity_percent REAL,
      battery_percent REAL,
      device_model TEXT,
      source TEXT NOT NULL DEFAULT 'web_bluetooth',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ble_readings_sensor_time ON ble_sensor_readings(sensor_id, recorded_at DESC, id DESC);
  `);
  addColumn(db, "incidents", "ble_sensor_id INTEGER REFERENCES ble_sensors(id)");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_incident_open_ble_sensor_kind ON incidents(ble_sensor_id, kind) WHERE status = 'open' AND ble_sensor_id IS NOT NULL");
  addColumn(db, "mfa_challenges", "ip_fingerprint TEXT");
  addColumn(db, "mfa_challenges", "user_agent_fingerprint TEXT");
}
