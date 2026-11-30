import { getSetting } from "../../db.js";
import { customerAdminIds, notifyUsers, staffIds } from "../../notify.js";
import { addDays, todayUtc as today } from "../../validate.js";

function setting(db, key, fallback) {
  const value = Number(getSetting(db, key, String(fallback)));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function propertyReminders(db, now = new Date()) {
  const day = today(now);
  const leaseDays = setting(db, "property_lease_expiry_days", 60);
  const staff = staffIds(db);
  let sent = 0;

  for (const lease of db.prepare(`SELECT l.*, p.name AS property_name, u.unit_number, r.name AS resident_name
    FROM leases l JOIN properties p ON p.id = l.property_id JOIN property_units u ON u.id = l.unit_id
    JOIN property_residents r ON r.id = l.resident_id
    WHERE l.status = 'active' AND l.end_date IS NOT NULL AND l.end_date BETWEEN ? AND ?`).all(day, addDays(day, leaseDays))) {
    const recipients = [...new Set([...staff, ...customerAdminIds(db, lease.organization_id)])];
    notifyUsers(db, recipients, {
      title: `Lease expiring: ${lease.lease_number}`,
      body: `${lease.property_name}, Unit ${lease.unit_number}, ${lease.resident_name}. Ends ${lease.end_date}.`,
      kind: "property", link: "properties?tab=tenancy", marker: `property-lease-expiry:${lease.id}:${lease.end_date}`,
    });
    sent += 1;
  }

  for (const inspection of db.prepare(`SELECT i.*, p.name AS property_name FROM inspections i
    LEFT JOIN properties p ON p.id = i.property_id
    WHERE i.status IN ('scheduled','in_progress') AND i.due_date BETWEEN ? AND ?`).all(day, addDays(day, 3))) {
    const overdue = inspection.due_date < day;
    notifyUsers(db, inspection.inspected_by ? [inspection.inspected_by, ...staff] : staff, {
      title: `${overdue ? "Overdue" : "Due soon"}: ${inspection.title}`,
      body: `${inspection.property_name || "Property inspection"}, due ${inspection.due_date}.`,
      kind: "property", link: "properties?tab=inspections", marker: `property-inspection:${inspection.id}:${inspection.due_date}`,
    });
    sent += 1;
  }

  for (const finding of db.prepare(`SELECT f.*, i.title AS inspection_title FROM inspection_findings f
    JOIN inspections i ON i.id = f.inspection_id
    WHERE f.status IN ('open','in_progress') AND f.due_date IS NOT NULL AND f.due_date <= ?`).all(addDays(day, 3))) {
    notifyUsers(db, finding.owner_id ? [finding.owner_id, ...staff] : staff, {
      title: `Corrective action due: ${finding.title}`,
      body: `${finding.inspection_title}. Due ${finding.due_date}; severity ${finding.severity}.`,
      kind: "property", link: "properties?tab=inspections", marker: `property-finding:${finding.id}:${finding.due_date}`,
    });
    sent += 1;
  }

  for (const contract of db.prepare(`SELECT c.*, v.name AS vendor_name FROM vendor_contracts c
    JOIN vendors v ON v.id = c.vendor_id WHERE c.status IN ('active','expiring') AND c.end_date BETWEEN ? AND ?`).all(day, addDays(day, 60))) {
    notifyUsers(db, staff, {
      title: `Vendor contract renews soon: ${contract.title}`,
      body: `${contract.vendor_name} ends ${contract.end_date}. Review before the ${contract.renewal_notice_days}-day notice window.`,
      kind: "property", link: "properties?tab=vendors", marker: `property-contract:${contract.id}:${contract.end_date}`,
    });
    sent += 1;
  }

  for (const document of db.prepare(`SELECT d.*, p.name AS property_name FROM property_documents d
    LEFT JOIN properties p ON p.id = d.property_id
    WHERE d.expires_at IS NOT NULL AND d.expires_at BETWEEN ? AND ?`).all(day, addDays(day, 60))) {
    notifyUsers(db, staff, {
      title: `Property document expiring: ${document.title}`,
      body: `${document.property_name || "Property record"}. Expires ${document.expires_at}.`,
      kind: "property", link: "properties?tab=documents", marker: `property-document:${document.id}:${document.expires_at}`,
    });
    sent += 1;
  }

  for (const charge of db.prepare(`SELECT c.*, r.name AS resident_name, r.email AS resident_email, p.name AS property_name FROM property_charges c
    LEFT JOIN property_residents r ON r.id = c.resident_id JOIN properties p ON p.id = c.property_id
    WHERE c.status = 'issued' AND c.due_date < ?`).all(day)) {
    const users = db.prepare("SELECT id FROM users WHERE active = 1 AND organization_id = ? AND lower(email) = lower(?)").all(charge.organization_id, charge.resident_email || "");
    const recipients = [...staff, ...customerAdminIds(db, charge.organization_id), ...users.map((row) => row.id)];
    notifyUsers(db, recipients, {
      title: `Overdue property charge: ${charge.reference || charge.charge_type}`,
      body: `${charge.property_name}${charge.resident_name ? ` · ${charge.resident_name}` : ""}. Due ${charge.due_date}.`,
      kind: "property", link: "properties?tab=utilities", marker: `property-charge-overdue:${charge.id}:${day}`,
    });
    sent += 1;
  }

  for (const booking of db.prepare(`SELECT b.*, a.name AS amenity_name, r.email AS resident_email, p.name AS property_name FROM amenity_bookings b
    JOIN amenities a ON a.id = b.amenity_id LEFT JOIN property_residents r ON r.id = b.resident_id
    JOIN properties p ON p.id = b.property_id
    WHERE b.status = 'confirmed' AND b.starts_at BETWEEN ? AND ?`).all(now.toISOString(), new Date(now.getTime() + 24 * 3600000).toISOString())) {
    const users = db.prepare("SELECT id FROM users WHERE active = 1 AND organization_id = ? AND lower(email) = lower(?)").all(booking.organization_id, booking.resident_email || "");
    notifyUsers(db, [...new Set([...users.map((row) => row.id), ...staff])], {
      title: `Amenity booking tomorrow: ${booking.title}`,
      body: `${booking.amenity_name} at ${booking.property_name}, starts ${booking.starts_at}.`,
      kind: "property", link: "properties?tab=amenities", marker: `property-booking:${booking.id}:${booking.starts_at}`,
    });
    sent += 1;
  }

  return sent;
}
