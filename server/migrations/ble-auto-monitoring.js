function addColumn(db, table, definition) {
  const name = definition.split(/\s+/)[0];
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((column) => column.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  }
}

export function up(db) {
  for (const definition of [
    "auto_read INTEGER NOT NULL DEFAULT 0",
    "auto_interval_seconds INTEGER NOT NULL DEFAULT 60",
    "illuminance_min_lux REAL",
    "illuminance_max_lux REAL",
  ]) addColumn(db, "ble_sensors", definition);
  addColumn(db, "ble_sensor_readings", "illuminance_lux REAL");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_ble_sensors_auto ON ble_sensors(active, auto_read);
  `);
}
