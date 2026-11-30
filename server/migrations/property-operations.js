function addColumn(db, table, definition) {
  const column = definition.split(" ")[0];
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}

export function up(db) {
  // Commuza-style property operations. Additive only: no existing row is removed or rewritten.
  for (const definition of [
    "property_code TEXT",
    "registration_no TEXT",
    "country TEXT NOT NULL DEFAULT 'Uganda'",
    "levy_basis TEXT NOT NULL DEFAULT 'equal' CHECK (levy_basis IN ('equal','unit_factor','floor_area'))",
    "gate_count INTEGER NOT NULL DEFAULT 0",
    "gate_log_retention_months INTEGER NOT NULL DEFAULT 24",
  ]) addColumn(db, "properties", definition);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_properties_code ON properties(organization_id, property_code) WHERE property_code IS NOT NULL");

  for (const definition of [
    "unit_factor REAL NOT NULL DEFAULT 1",
    "floor_area_sqm REAL",
    "usage_type TEXT NOT NULL DEFAULT 'unknown' CHECK (usage_type IN ('owner_occupied','tenant','vacant','common','commercial','unknown'))",
    "status TEXT NOT NULL DEFAULT 'vacant' CHECK (status IN ('occupied','vacant','maintenance','retired'))",
    "account_no TEXT",
  ]) addColumn(db, "property_units", definition);

  for (const definition of [
    "id_type TEXT",
    "id_reference TEXT",
    "date_of_birth TEXT",
    "gender TEXT",
    "occupation TEXT",
    "emergency_contact TEXT",
    "emergency_phone TEXT",
    "primary_contact INTEGER NOT NULL DEFAULT 0",
    "portal_user_id INTEGER REFERENCES users(id)",
  ]) addColumn(db, "property_residents", definition);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_property_residents_id_org ON property_residents(id, organization_id)");

  for (const definition of [
    "system_name TEXT",
    "parent_asset_id INTEGER REFERENCES facility_assets(id)",
    "qr_code TEXT",
    "last_service_date TEXT",
    "next_service_date TEXT",
    "replacement_cost_ugx INTEGER",
    "depreciation_percent REAL",
    "supplier TEXT",
    "lifecycle_state TEXT NOT NULL DEFAULT 'operational' CHECK (lifecycle_state IN ('operational','standby','disposed'))",
  ]) addColumn(db, "facility_assets", definition);
  db.exec("UPDATE facility_assets SET qr_code = 'FAC-' || printf('%06d', id) WHERE qr_code IS NULL");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_facility_asset_qr ON facility_assets(organization_id, qr_code) WHERE qr_code IS NOT NULL");

  for (const definition of [
    "vendor_id INTEGER",
    "service_category TEXT CHECK (service_category IS NULL OR service_category IN ('maintenance','billing','noise','security','other'))",
    "cost_estimate_ugx INTEGER",
    "actual_cost_ugx INTEGER",
    "approval_status TEXT NOT NULL DEFAULT 'not_required' CHECK (approval_status IN ('not_required','pending','approved','rejected'))",
    "approved_by INTEGER REFERENCES users(id)",
    "approved_at TEXT",
    "satisfaction_rating INTEGER CHECK (satisfaction_rating IS NULL OR satisfaction_rating BETWEEN 1 AND 5)",
    "requester_id INTEGER REFERENCES users(id)",
    "closed_at TEXT",
  ]) addColumn(db, "maintenance_schedules", definition);

  for (const definition of [
    "property_category TEXT CHECK (property_category IS NULL OR property_category IN ('maintenance','billing','noise','security','other'))",
    "satisfaction_rating INTEGER CHECK (satisfaction_rating IS NULL OR satisfaction_rating BETWEEN 1 AND 5)",
    "cost_estimate_ugx INTEGER",
    "actual_cost_ugx INTEGER",
  ]) addColumn(db, "tickets", definition);

  db.exec(`
    CREATE TABLE leases (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      unit_id INTEGER NOT NULL,
      resident_id INTEGER NOT NULL,
      lease_number TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT,
      rent_ugx INTEGER NOT NULL DEFAULT 0,
      deposit_ugx INTEGER NOT NULL DEFAULT 0,
      notice_days INTEGER NOT NULL DEFAULT 30,
      escalation_percent REAL NOT NULL DEFAULT 0,
      renewal_date TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','pending','expired','terminated')),
      document_reference TEXT,
      notes TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      UNIQUE (organization_id, lease_number),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (unit_id, organization_id) REFERENCES property_units(id, organization_id),
      FOREIGN KEY (resident_id, organization_id) REFERENCES property_residents(id, organization_id)
    );
    CREATE INDEX idx_leases_org_status ON leases(organization_id, status, end_date);
    CREATE INDEX idx_leases_unit ON leases(unit_id, status);

    CREATE TABLE lease_parties (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      lease_id INTEGER NOT NULL,
      resident_id INTEGER NOT NULL,
      party_role TEXT NOT NULL DEFAULT 'co_tenant' CHECK (party_role IN ('primary','co_tenant','guarantor')),
      created_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      UNIQUE (lease_id, resident_id),
      FOREIGN KEY (lease_id, organization_id) REFERENCES leases(id, organization_id),
      FOREIGN KEY (resident_id, organization_id) REFERENCES property_residents(id, organization_id)
    );

    CREATE TABLE occupancy_history (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      unit_id INTEGER NOT NULL,
      resident_id INTEGER NOT NULL,
      lease_id INTEGER,
      event_type TEXT NOT NULL CHECK (event_type IN ('move_in','move_out','transfer','lease_start','lease_end')),
      effective_date TEXT NOT NULL,
      note TEXT,
      recorded_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (unit_id, organization_id) REFERENCES property_units(id, organization_id),
      FOREIGN KEY (resident_id, organization_id) REFERENCES property_residents(id, organization_id),
      FOREIGN KEY (lease_id, organization_id) REFERENCES leases(id, organization_id)
    );
    CREATE INDEX idx_occupancy_history_unit ON occupancy_history(unit_id, effective_date);

    CREATE TABLE vendors (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      name TEXT NOT NULL,
      contact_name TEXT,
      phone TEXT,
      email TEXT,
      trades TEXT,
      registration_no TEXT,
      insurance_expiry TEXT,
      licence_expiry TEXT,
      service_area TEXT,
      availability TEXT,
      rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
      blacklisted INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      UNIQUE (organization_id, name)
    );
    CREATE INDEX idx_vendors_org ON vendors(organization_id, active, name);

    CREATE TABLE vendor_contracts (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      vendor_id INTEGER NOT NULL,
      property_id INTEGER,
      title TEXT NOT NULL,
      contract_type TEXT NOT NULL DEFAULT 'one_off' CHECK (contract_type IN ('amc','sla','one_off','framework')),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      value_ugx INTEGER NOT NULL DEFAULT 0,
      scope TEXT,
      renewal_notice_days INTEGER NOT NULL DEFAULT 30,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expiring','expired','cancelled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (end_date >= start_date),
      UNIQUE (id, organization_id),
      FOREIGN KEY (vendor_id, organization_id) REFERENCES vendors(id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id)
    );
    CREATE INDEX idx_vendor_contracts_dates ON vendor_contracts(organization_id, end_date, status);

    CREATE TABLE job_plans (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'maintenance',
      frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('weekly','monthly','quarterly','annual','meter')),
      interval_value INTEGER NOT NULL DEFAULT 1,
      instructions TEXT,
      checklist_json TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      UNIQUE (organization_id, name)
    );

    CREATE TABLE inspections (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER,
      room_id INTEGER,
      asset_id INTEGER,
      title TEXT NOT NULL,
      inspection_type TEXT NOT NULL DEFAULT 'routine' CHECK (inspection_type IN ('fire','electrical','lift','generator','water','safety','routine','handover','other')),
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_progress','completed','overdue','cancelled')),
      score INTEGER CHECK (score IS NULL OR score BETWEEN 0 AND 100),
      statutory INTEGER NOT NULL DEFAULT 0,
      performed_at TEXT,
      next_due TEXT,
      inspected_by INTEGER REFERENCES users(id),
      findings_summary TEXT,
      notes TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (room_id, organization_id) REFERENCES property_rooms(id, organization_id),
      FOREIGN KEY (asset_id, organization_id) REFERENCES facility_assets(id, organization_id)
    );
    CREATE INDEX idx_inspections_due ON inspections(organization_id, due_date, status);

    CREATE TABLE inspection_items (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      inspection_id INTEGER NOT NULL,
      label TEXT NOT NULL,
      result TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','pass','fail','not_applicable')),
      note TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (inspection_id, organization_id) REFERENCES inspections(id, organization_id)
    );
    CREATE INDEX idx_inspection_items_parent ON inspection_items(inspection_id);

    CREATE TABLE inspection_findings (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      inspection_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','closed')),
      due_date TEXT,
      owner_id INTEGER REFERENCES users(id),
      corrective_action TEXT,
      evidence_note TEXT,
      closed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (inspection_id, organization_id) REFERENCES inspections(id, organization_id)
    );
    CREATE INDEX idx_inspection_findings_open ON inspection_findings(organization_id, status, due_date);

    CREATE TABLE visitor_passes (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      resident_id INTEGER,
      visitor_name TEXT NOT NULL,
      visitor_phone TEXT,
      vehicle_plate TEXT,
      purpose TEXT,
      valid_from TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      expected_at TEXT,
      pass_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','completed','cancelled','refused')),
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (valid_until >= valid_from),
      UNIQUE (id, organization_id),
      UNIQUE (organization_id, pass_code),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (resident_id, organization_id) REFERENCES property_residents(id, organization_id)
    );
    CREATE INDEX idx_visitor_passes_window ON visitor_passes(organization_id, valid_from, valid_until);
    CREATE INDEX idx_visitor_passes_code ON visitor_passes(pass_code);

    CREATE TABLE gate_logs (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      pass_id INTEGER,
      direction TEXT NOT NULL CHECK (direction IN ('in','out')),
      event_time TEXT NOT NULL,
      gate_name TEXT,
      officer_name TEXT,
      visitor_name TEXT NOT NULL,
      vehicle_plate TEXT,
      status TEXT NOT NULL DEFAULT 'allowed' CHECK (status IN ('allowed','refused','overstay')),
      reason TEXT,
      photo_reference TEXT,
      watchlist_hit INTEGER NOT NULL DEFAULT 0,
      recorded_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (pass_id, organization_id) REFERENCES visitor_passes(id, organization_id)
    );
    CREATE INDEX idx_gate_logs_time ON gate_logs(organization_id, event_time);

    CREATE TABLE watchlist (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER,
      subject_name TEXT NOT NULL,
      id_reference TEXT,
      phone TEXT,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','removed')),
      expires_at TEXT,
      approved_by INTEGER REFERENCES users(id),
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id)
    );
    CREATE INDEX idx_watchlist_status ON watchlist(organization_id, status);

    CREATE TABLE patrol_checkpoints (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      location_note TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      UNIQUE (organization_id, code),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id)
    );

    CREATE TABLE patrol_scans (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      checkpoint_id INTEGER NOT NULL,
      scanned_by INTEGER REFERENCES users(id),
      scanned_at TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      note TEXT,
      UNIQUE (id, organization_id),
      FOREIGN KEY (checkpoint_id, organization_id) REFERENCES patrol_checkpoints(id, organization_id)
    );
    CREATE INDEX idx_patrol_scans_time ON patrol_scans(organization_id, scanned_at);

    CREATE TABLE amenities (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      amenity_type TEXT NOT NULL DEFAULT 'other',
      capacity INTEGER NOT NULL DEFAULT 1,
      opening_hours TEXT,
      fee_ugx INTEGER NOT NULL DEFAULT 0,
      rules TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      UNIQUE (property_id, name),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id)
    );

    CREATE TABLE amenity_bookings (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      amenity_id INTEGER NOT NULL,
      resident_id INTEGER,
      booked_by INTEGER REFERENCES users(id),
      title TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','confirmed','cancelled','completed')),
      fee_ugx INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (ends_at > starts_at),
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (amenity_id, organization_id) REFERENCES amenities(id, organization_id),
      FOREIGN KEY (resident_id, organization_id) REFERENCES property_residents(id, organization_id)
    );
    CREATE INDEX idx_amenity_bookings_window ON amenity_bookings(amenity_id, starts_at, ends_at, status);

    CREATE TABLE property_documents (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER,
      unit_id INTEGER,
      lease_id INTEGER,
      vendor_id INTEGER,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('deed','lease','bylaw','contract','insurance','invoice','permit','policy','other')),
      reference TEXT,
      version TEXT,
      access_role TEXT NOT NULL DEFAULT 'staff' CHECK (access_role IN ('staff','community','resident','public')),
      expires_at TEXT,
      notes TEXT,
      uploaded_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (unit_id, organization_id) REFERENCES property_units(id, organization_id),
      FOREIGN KEY (lease_id, organization_id) REFERENCES leases(id, organization_id),
      FOREIGN KEY (vendor_id, organization_id) REFERENCES vendors(id, organization_id)
    );
    CREATE INDEX idx_property_documents_expiry ON property_documents(organization_id, expires_at);

    CREATE TABLE utility_meters (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      room_id INTEGER,
      asset_id INTEGER,
      meter_number TEXT NOT NULL,
      utility_type TEXT NOT NULL CHECK (utility_type IN ('water','electricity','gas','solar','waste')),
      unit TEXT NOT NULL DEFAULT 'units' CHECK (unit IN ('kwh','litres','m3','units')),
      provider TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      UNIQUE (organization_id, meter_number),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (room_id, organization_id) REFERENCES property_rooms(id, organization_id),
      FOREIGN KEY (asset_id, organization_id) REFERENCES facility_assets(id, organization_id)
    );

    CREATE TABLE meter_readings (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      meter_id INTEGER NOT NULL,
      reading REAL NOT NULL,
      reading_at TEXT NOT NULL,
      recorded_by INTEGER REFERENCES users(id),
      note TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (id, organization_id),
      FOREIGN KEY (meter_id, organization_id) REFERENCES utility_meters(id, organization_id)
    );
    CREATE INDEX idx_meter_readings_time ON meter_readings(meter_id, reading_at);

    CREATE TABLE property_charges (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER NOT NULL,
      unit_id INTEGER,
      resident_id INTEGER,
      charge_type TEXT NOT NULL CHECK (charge_type IN ('levy','rent','water','electricity','sinking_fund','penalty','other')),
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      amount_ugx INTEGER NOT NULL CHECK (amount_ugx > 0),
      due_date TEXT NOT NULL,
      basis TEXT NOT NULL DEFAULT 'equal' CHECK (basis IN ('equal','unit_factor','floor_area','meter','manual')),
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','paid','void')),
      reference TEXT,
      notes TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (period_end >= period_start),
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (unit_id, organization_id) REFERENCES property_units(id, organization_id),
      FOREIGN KEY (resident_id, organization_id) REFERENCES property_residents(id, organization_id)
    );
    CREATE INDEX idx_property_charges_due ON property_charges(organization_id, status, due_date);

    CREATE TABLE announcements (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      property_id INTEGER,
      unit_id INTEGER,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all','owners','tenants','unit','staff')),
      priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','important','emergency')),
      pinned INTEGER NOT NULL DEFAULT 0,
      publish_at TEXT NOT NULL,
      expires_at TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (expires_at IS NULL OR expires_at >= publish_at),
      UNIQUE (id, organization_id),
      FOREIGN KEY (property_id, organization_id) REFERENCES properties(id, organization_id),
      FOREIGN KEY (unit_id, organization_id) REFERENCES property_units(id, organization_id)
    );
    CREATE INDEX idx_announcements_publish ON announcements(organization_id, publish_at, pinned);

    CREATE TABLE announcement_receipts (
      id INTEGER PRIMARY KEY,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      announcement_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      read_at TEXT NOT NULL,
      UNIQUE (announcement_id, user_id),
      FOREIGN KEY (announcement_id, organization_id) REFERENCES announcements(id, organization_id)
    );
  `);

  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('property_visitor_code_prefix', 'VIS')").run();
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('property_booking_conflict_minutes', '15')").run();
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('property_lease_expiry_days', '60')").run();
}
