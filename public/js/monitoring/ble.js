import {
  api, badge, button, dataTable, dialog, empty, fmtDateTime, fmtRelative,
  formDialog, h, orgOptions, toast,
} from "../core.js";

const SERVICES = {
  battery: "0000180f-0000-1000-8000-00805f9b34fb",
  environmental: "0000181a-0000-1000-8000-00805f9b34fb",
  deviceInformation: "0000180a-0000-1000-8000-00805f9b34fb",
};

const CHARACTERISTICS = {
  batteryLevel: "00002a19-0000-1000-8000-00805f9b34fb",
  temperature: "00002a1c-0000-1000-8000-00805f9b34fb",
  humidity: "00002a6f-0000-1000-8000-00805f9b34fb",
  modelNumber: "00002a24-0000-1000-8000-00805f9b34fb",
};

function numberText(value, unit = "") {
  return value === null || value === undefined ? "Not reported" : `${Math.round(value * 100) / 100}${unit}`;
}

function statusBadge(sensor) {
  if (sensor.status === "alert") return badge("down", "Alert");
  if (sensor.status === "paused") return badge("paused");
  if (sensor.status === "stale") return badge("stale", "Stale");
  if (sensor.status === "unknown") return badge("unknown", "No reading yet");
  return badge("ok", "Healthy");
}

function bluetoothSupported() {
  return Boolean(window.isSecureContext && navigator.bluetooth);
}

async function sensorDialog(sensor, onChange) {
  const organizations = sensor ? [] : await orgOptions();
  const fields = [
    { type: "note", label: "OSVIA only reads standard battery, temperature and humidity values from the sensor you choose. It never writes to the device, and values are stored only when the sensor reports them." },
    sensor ? null : { name: "organizationId", label: "Organization", type: "select", required: true, options: organizations },
    { name: "name", label: "Sensor name", required: true, max: 120, value: sensor?.name || "", placeholder: "e.g. Server room sensor" },
    { name: "location", label: "Location label", max: 160, value: sensor?.location || "", placeholder: "e.g. Ground floor electrical room" },
    { type: "heading", label: "Alert thresholds (leave empty to skip a check)" },
    { name: "tempMinC", label: "Minimum temperature (°C)", type: "number", step: 0.01, min: -50, maxValue: 100, value: sensor?.tempMinC ?? "" },
    { name: "tempMaxC", label: "Maximum temperature (°C)", type: "number", step: 0.01, min: -50, maxValue: 100, value: sensor?.tempMaxC ?? "" },
    { name: "humidityMinPercent", label: "Minimum humidity (%)", type: "number", step: 0.01, min: 0, maxValue: 100, value: sensor?.humidityMinPercent ?? "" },
    { name: "humidityMaxPercent", label: "Maximum humidity (%)", type: "number", step: 0.01, min: 0, maxValue: 100, value: sensor?.humidityMaxPercent ?? "" },
    { name: "batteryMinPercent", label: "Minimum battery (%)", type: "number", step: 0.01, min: 0, maxValue: 100, value: sensor?.batteryMinPercent ?? "" },
    { name: "breachReadings", label: "Consecutive readings before an alert", type: "number", min: 1, maxValue: 10, value: sensor?.breachReadings ?? 2, help: "A single normal reading clears the alert." },
    { name: "customerVisible", label: "Show alerts to the customer", type: "checkbox", value: sensor ? sensor.customerVisible : true },
    sensor ? { name: "active", label: "Sensor is active", type: "checkbox", value: sensor.active } : null,
    sensor ? { name: "reason", label: "Reason for the change", max: 300, full: true } : null,
  ].filter(Boolean);

  formDialog(sensor ? `Edit ${sensor.name}` : "Add Bluetooth sensor", fields, async (values, close) => {
    const body = { ...values };
    if (body.organizationId) body.organizationId = Number(body.organizationId);
    for (const key of ["tempMinC", "tempMaxC", "humidityMinPercent", "humidityMaxPercent", "batteryMinPercent", "breachReadings"]) {
      if (body[key] === null) delete body[key];
    }
    if (!body.reason) delete body.reason;
    if (sensor) await api("PATCH", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}`, body);
    else await api("POST", "/api/monitoring/ble/sensors", body);
    close();
    toast(sensor ? "Sensor settings saved." : "Bluetooth sensor added.");
    onChange?.();
  }, { wide: true, submitLabel: sensor ? "Save" : "Add sensor" });
}

async function readingsDialog(sensor) {
  const data = await api("GET", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}/readings?limit=50`);
  const body = data.items.length
    ? h("div", { class: "table-scroll" }, h("table", { class: "table" },
      h("thead", {}, h("tr", {}, ["Reported", "Temperature", "Humidity", "Battery", "Model"].map((text) => h("th", {}, text)))),
      h("tbody", {}, data.items.map((reading) => h("tr", {},
        h("td", {}, fmtDateTime(reading.recordedAt)),
        h("td", {}, numberText(reading.temperatureC, " °C")),
        h("td", {}, numberText(reading.humidityPercent, "%")),
        h("td", {}, numberText(reading.batteryPercent, "%")),
        h("td", {}, reading.deviceModel || "—"))))))
    : empty("No readings yet", "Connect the sensor from a Bluetooth-enabled HTTPS browser to send the first reading.");
  const d = dialog(`${sensor.name}: readings`, [
    h("p", { class: "muted small" }, "Only values the sensor actually reported are shown. Missing values stay “Not reported”."),
    body,
  ], { wide: true });
  return d;
}

async function readCharacteristic(server, service, characteristic, parse) {
  try {
    const primary = await server.getPrimaryService(service);
    const target = await primary.getCharacteristic(characteristic);
    const value = await target.readValue();
    return parse(value);
  } catch {
    return null;
  }
}

async function readTelemetry(server) {
  const temperatureC = await readCharacteristic(server, SERVICES.environmental, CHARACTERISTICS.temperature, (view) => (
    view.byteLength >= 2 ? view.getInt16(0, true) / 100 : null
  ));
  const humidityPercent = await readCharacteristic(server, SERVICES.environmental, CHARACTERISTICS.humidity, (view) => (
    view.byteLength >= 2 ? view.getUint16(0, true) / 100 : null
  ));
  const batteryPercent = await readCharacteristic(server, SERVICES.battery, CHARACTERISTICS.batteryLevel, (view) => (
    view.byteLength >= 1 && view.getUint8(0) <= 100 ? view.getUint8(0) : null
  ));
  const deviceModel = await readCharacteristic(server, SERVICES.deviceInformation, CHARACTERISTICS.modelNumber, (view) => (
    new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)).trim() || null
  ));
  return { temperatureC, humidityPercent, batteryPercent, deviceModel };
}

async function connectSensor(sensor, onChange) {
  if (!bluetoothSupported()) {
    toast("Direct Bluetooth needs HTTPS and a browser with Web Bluetooth, such as Chrome or Edge on a Bluetooth-enabled device.");
    return;
  }
  const progress = h("p", { class: "muted" }, "Choose the sensor in your browser's Bluetooth picker. OSVIA will read only the standard battery, temperature and humidity values it supports.");
  const d = dialog(`Connect ${sensor.name}`, [progress], {
    actions: [(close) => button("Cancel", close, { kind: "ghost" })],
  });
  let device = null;
  try {
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: Object.values(SERVICES),
    });
    progress.textContent = device.name ? `Selected ${device.name}. Reading supported values…` : "Sensor selected. Reading supported values…";
    const server = await device.gatt.connect();
    const readings = await readTelemetry(server);
    await api("POST", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}/readings`, readings);
    d.close();
    toast("Reading saved. Unsupported values stay as “Not reported”.");
    onChange?.();
  } catch (error) {
    d.close();
    if (/cancel|no device selected/i.test(error?.message || "")) toast("Bluetooth pairing was cancelled.");
    else toast(error?.message || "The sensor could not be read.");
  } finally {
    try {
      if (device?.gatt?.connected) device.gatt.disconnect();
    } catch { /* the browser may already have disconnected */ }
  }
}

export async function bleMonitoringSection(onChange) {
  const organizations = await orgOptions(true);
  const table = dataTable({
    columns: [
      { label: "Sensor", render: (sensor) => h("div", {}, h("strong", {}, sensor.name), h("small", { class: "muted block" }, `${sensor.reference}${sensor.location ? ` · ${sensor.location}` : ""}`)) },
      { label: "Organization", key: "organizationName" },
      { label: "Latest values", render: (sensor) => h("div", {},
        h("small", { class: "block" }, `Temperature: ${numberText(sensor.latest?.temperatureC, " °C")}`),
        h("small", { class: "block" }, `Humidity: ${numberText(sensor.latest?.humidityPercent, "%")}`),
        h("small", { class: "block" }, `Battery: ${numberText(sensor.latest?.batteryPercent, "%")}`)) },
      { label: "Status", render: (sensor) => h("div", {}, statusBadge(sensor), sensor.alerts.length ? h("small", { class: "muted block" }, sensor.alerts.map((alert) => alert.title).join(" · ")) : null) },
      { label: "Last reading", render: (sensor) => (sensor.lastReadingAt ? fmtRelative(sensor.lastReadingAt) : "Never") },
      {
        label: "",
        render: (sensor) => h("div", { class: "row-actions" },
          button("Connect", () => connectSensor(sensor, onChange), { kind: "small primary", disabled: !bluetoothSupported(), title: bluetoothSupported() ? "Pair and read this sensor" : "Web Bluetooth is unavailable in this browser" }),
          button("Readings", () => readingsDialog(sensor), { kind: "small ghost" }),
          button("Edit", () => sensorDialog(sensor, onChange), { kind: "small ghost" })),
      },
    ],
    filters: [
      { name: "organizationId", label: "Organization", value: "", options: organizations },
      { name: "status", label: "Status", value: "", options: [["", "All statuses"], ["ok", "Healthy"], ["alert", "Alert"], ["stale", "Stale"], ["unknown", "No reading yet"], ["paused", "Paused"]] },
    ],
    searchPlaceholder: "Search sensor name",
    load: (query) => api("GET", `/api/monitoring/ble/sensors?${query}`),
    emptyText: "No Bluetooth sensors configured. Add one to record read-only temperature, humidity and battery readings.",
  });
  return {
    el: h("section", { class: "card" },
      h("header", { class: "card-head" }, h("h2", {}, "Bluetooth sensor telemetry"), h("p", { class: "muted small" }, "Direct, read-only pairing from an HTTPS browser. OSVIA reads only known battery, temperature and humidity characteristics; it cannot change sensor settings or control equipment. Readings are stored only when genuinely reported.")),
      table.el),
    actions: [button("Add Bluetooth sensor", () => sensorDialog(null, onChange), { kind: "ghost", iconName: "plus" })],
    refresh: () => table.refresh(),
  };
}
