import { api, badge, clear, fmtDate, fmtDateTime, h } from "../core.js";
import {
  GATE_DIRECTIONS, localDateTime, orgFilterConfig, resourceSection, sectionHeader, treeOptions,
} from "./shared.js";

const VISITOR_STATUSES = ["planned", "active", "completed", "cancelled", "refused"];
const WATCHLIST_STATUSES = ["active", "expired", "removed"];

export async function gateSection(main, query) {
  clear(main, ...sectionHeader("Gate & visitor", "Visitor pre-approval, pass codes, gate movement logs, watchlist screening and guard patrol checkpoints.", "gate"), h("div", { class: "loading" }, "Loading gate records…"));
  try {
    const properties = await treeOptions("properties");
    const residents = [];
    for (const property of properties) {
      const data = await api("GET", `/api/properties/residents?propertyId=${property[0]}`).catch(() => ({ items: [] }));
      residents.push(...data.items.map((item) => [String(item.id), `${item.name} · Unit ${item.unitNumber}`]));
    }

    const passes = resourceSection({
      title: "Visitor passes", singular: "visitor pass", endpoint: "/api/property/gate/passes",
      columns: [
        { label: "Visitor", sort: "visitor", key: "visitorName" },
        { label: "Resident", key: "residentName" },
        { label: "Property", sort: "property", key: "propertyName" },
        { label: "Vehicle", sort: "visitor", key: "vehiclePlate" },
        { label: "Valid from", sort: "from", render: (row) => h("div", {}, fmtDate(row.validFrom), h("small", { class: "muted block" }, row.validUntil ? `until ${fmtDate(row.validUntil)}` : "")) },
        { label: "Pass code", render: (row) => h("code", {}, row.passCode) },
        { label: "Status", sort: "status", render: (row) => badge(row.expired && row.status !== "completed" ? "expired" : row.status) },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] },
        { name: "status", label: "Status", value: "", options: [["", "All statuses"], ...VISITOR_STATUSES.map((value) => [value, value])] },
      ],
      defaultSort: { key: "from", dir: "desc" },
      fields: (row) => row ? [
        { name: "status", label: "Status", type: "select", required: true, options: VISITOR_STATUSES.map((value) => [value, value]) },
      ] : [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
        { name: "residentId", label: "Host resident (optional)", type: "select", options: [["", "No resident linked"], ...residents] },
        { name: "visitorName", label: "Visitor name", required: true, max: 120 },
        { name: "visitorPhone", label: "Visitor phone", max: 40 },
        { name: "vehiclePlate", label: "Vehicle plate", max: 40 },
        { name: "purpose", label: "Purpose of visit", max: 300 },
        { name: "validFrom", label: "Valid from", type: "datetime-local", required: true },
        { name: "validUntil", label: "Valid until", type: "datetime-local", required: true },
        { name: "expectedAt", label: "Expected arrival", type: "datetime-local" },
        { name: "status", label: "Status", type: "select", options: VISITOR_STATUSES.map((value) => [value, value]) },
      ],
      wide: true,
    });

    const logs = resourceSection({
      title: "Gate movement log", singular: "gate log", endpoint: "/api/property/gate/logs",
      columns: [
        { label: "Time", sort: "time", render: (row) => h("div", {}, fmtDate(row.eventTime), h("small", { class: "muted block" }, row.gateName || "Gate not recorded")) },
        { label: "Direction", sort: "visitor", render: (row) => badge(row.direction === "in" ? "active" : "cancelled") },
        { label: "Visitor", sort: "visitor", key: "visitorName" },
        { label: "Vehicle", sort: "plate", key: "vehiclePlate" },
        { label: "Property", key: "propertyName" },
        { label: "Officer", key: "officerName" },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [
        await orgFilterConfig(),
        { name: "propertyId", label: "Property", value: query.get("propertyId") || "", options: [["", "All properties"], ...properties] },
        { name: "direction", label: "Direction", value: "", options: [["", "Both"], ["in", "Entry"], ["out", "Exit"]] },
      ],
      defaultSort: { key: "time", dir: "desc" },
      canEdit: false,
      fields: async () => {
        const list = await api("GET", "/api/property/gate/passes?limit=100");
        return [
          { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
          { name: "passId", label: "Visitor pass (optional)", type: "select", options: [["", "Walk-in / no pass"], ...list.items.map((item) => [String(item.id), `${item.visitorName} · ${item.passCode}`])] },
          { name: "direction", label: "Direction", type: "select", required: true, options: GATE_DIRECTIONS.map((value) => [value, value === "in" ? "Entry" : "Exit"]) },
          { name: "eventTime", label: "Event time", type: "datetime-local", value: localDateTime(new Date().toISOString()) },
          { name: "gateName", label: "Gate", max: 80 },
          { name: "officerName", label: "Officer on duty", max: 120 },
          { name: "visitorName", label: "Visitor name (if no pass)", max: 120 },
          { name: "vehiclePlate", label: "Vehicle plate", max: 40 },
          { name: "status", label: "Result", type: "select", options: [["allowed", "Allowed"], ["refused", "Refused"], ["overstay", "Overstay"]] },
          { name: "reason", label: "Reason / note", max: 500 },
        ];
      },
      wide: true,
    });

    const watchlist = resourceSection({
      title: "Watchlist", singular: "watchlist entry", endpoint: "/api/property/gate/watchlist",
      columns: [
        { label: "Subject", sort: "name", key: "subjectName" },
        { label: "ID / phone", render: (row) => h("div", {}, row.idReference || "—", row.phone ? h("small", { class: "muted block" }, row.phone) : null) },
        { label: "Property", key: "propertyName" },
        { label: "Reason", key: "reason" },
        { label: "Expires", sort: "expires", render: (row) => row.expiresAt ? fmtDate(row.expiresAt) : "No expiry" },
        { label: "Status", sort: "status", render: (row) => badge(row.status) },
      ],
      filters: [await orgFilterConfig(), { name: "status", label: "Status", value: "", options: [["", "All statuses"], ...WATCHLIST_STATUSES.map((value) => [value, value])] }],
      defaultSort: { key: "name", dir: "asc" },
      fields: async (row) => {
        if (row) return [
          { name: "status", label: "Status", type: "select", required: true, options: WATCHLIST_STATUSES.map((value) => [value, value]) },
          { name: "expiresAt", label: "Expires at", type: "datetime-local", value: localDateTime(row.expiresAt) },
        ];
        return [
          { name: "propertyId", label: "Property (optional)", type: "select", options: [["", "All properties in organization"], ...properties] },
          { name: "organizationId", label: "Organization (if no property)", type: "select", options: (await orgFilterConfig()).options.filter(([value]) => value) },
          { name: "subjectName", label: "Subject name", required: true, max: 120 },
          { name: "idReference", label: "ID reference", max: 80 },
          { name: "phone", label: "Phone", max: 40 },
          { name: "reason", label: "Reason", required: true, max: 1000 },
          { name: "status", label: "Status", type: "select", options: WATCHLIST_STATUSES.map((value) => [value, value]) },
          { name: "expiresAt", label: "Expires at", type: "datetime-local" },
        ];
      },
      wide: true,
    });

    const checkpoints = resourceSection({
      title: "Patrol checkpoints", singular: "checkpoint", endpoint: "/api/property/gate/checkpoints",
      columns: [
        { label: "Checkpoint", key: "name" },
        { label: "Code", key: "code" },
        { label: "Property", key: "propertyName" },
        { label: "Location note", key: "locationNote" },
      ],
      filters: [await orgFilterConfig()],
      fields: [
        { name: "propertyId", label: "Property", type: "select", required: true, options: [["", "Choose property"], ...properties] },
        { name: "name", label: "Checkpoint name", required: true, max: 120 },
        { name: "code", label: "Checkpoint code", required: true, max: 60 },
        { name: "locationNote", label: "Location note", max: 500 },
      ],
    });

    const scans = resourceSection({
      title: "Patrol scan history", singular: "patrol scan", endpoint: "/api/property/gate/scans",
      columns: [
        { label: "Scanned at", sort: "time", render: (row) => fmtDateTime(row.scannedAt) },
        { label: "Checkpoint", key: "checkpointName" },
        { label: "Officer", key: "scannedBy" },
        { label: "Location", render: (row) => row.latitude === null ? "Not recorded" : `${row.latitude}, ${row.longitude}` },
        { label: "Note", key: "note" },
      ],
      filters: [await orgFilterConfig()],
      defaultSort: { key: "time", dir: "desc" },
      canEdit: false,
      fields: async () => {
        const list = await api("GET", "/api/property/gate/checkpoints");
        return [
          { name: "checkpointId", label: "Checkpoint", type: "select", required: true, options: [["", "Choose checkpoint"], ...list.items.map((item) => [String(item.id), `${item.name} · ${item.propertyName}`])] },
          { name: "scannedAt", label: "Scanned at", type: "datetime-local", value: localDateTime(new Date().toISOString()) },
          { name: "latitude", label: "Latitude (optional)", type: "number", step: "any" },
          { name: "longitude", label: "Longitude (optional)", type: "number", step: "any" },
          { name: "note", label: "Note", max: 500 },
        ];
      },
    });

    clear(main, ...sectionHeader("Gate & visitor", "Visitor pre-approval, pass codes, gate movement logs, watchlist screening and guard patrol checkpoints.", "gate"),
      passes.el, h("h2", { class: "section-title" }, "Gate movement log"), logs.el,
      h("h2", { class: "section-title" }, "Watchlist"), watchlist.el,
      h("h2", { class: "section-title" }, "Patrol checkpoints"), checkpoints.el,
      h("h2", { class: "section-title" }, "Patrol scan history"), scans.el);
  } catch (error) {
    clear(main, ...sectionHeader("Gate & visitor", "Visitor pre-approval, pass codes, gate movement logs, watchlist screening and guard patrol checkpoints.", "gate"), h("div", { class: "banner bad" }, error.message));
  }
}
