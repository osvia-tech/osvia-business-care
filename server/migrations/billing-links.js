function addColumn(db, table, definition) {
  const name = definition.split(/\s+/)[0];
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some((column) => column.name === name);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}

export function up(db) {
  addColumn(db, "property_charges", "invoice_id INTEGER REFERENCES invoices(id)");
  addColumn(db, "property_charges", "invoiced_at TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_property_charges_invoice ON property_charges(invoice_id) WHERE invoice_id IS NOT NULL");
}
