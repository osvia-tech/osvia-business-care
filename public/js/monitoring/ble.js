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
  temperatureMeasurement: "00002a1c-0000-1000-8000-00805f9b34fb",
  temperature: "00002a6e-0000-1000-8000-00805f9b34fb",
  humidity: "00002a6f-0000-1000-8000-00805f9b34fb",
  illuminance: "00002afb-0000-1000-8000-00805f9b34fb",
  modelNumber: "00002a24-0000-1000-8000-00805f9b34fb",
};

const autoStates = new Map();
let leaveHandler = null;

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

function autoState(reference) {
  if (!autoStates.has(reference)) autoStates.set(reference, { timer: null, interval: 0, busy: false, device: null, statusEl: null, status: "" });
  return autoStates.get(reference);
}

function setAutoStatus(reference, text) {
  const state = autoState(reference);
  state.status = text;
  if (state.statusEl) state.statusEl.textContent = text;
}

function stopAuto(reference, forgetDevice = false) {
  const state = autoStates.get(reference);
  if (!state) return;
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  state.interval = 0;
  if (forgetDevice) state.device = null;
  setAutoStatus(reference, "");
}

function stopAllAuto() {
  for (const reference of autoStates.keys()) stopAuto(reference, true);
}

async function sensorDialog(sensor, onChange) {
  const organizations = sensor ? [] : await orgOptions();
  const fields = [
    { type: "note", label: "OSVIA only reads standard battery, temperature, humidity and light values from the sensor you choose. It never writes to the device, and values are stored only when the sensor reports them." },
    sensor ? null : { name: "organizationId", label: "Organization", type: "select", required: true, options: organizations },
    { name: "name", label: "Sensor name", required: true, max: 120, value: sensor?.name || "", placeholder: "e.g. Server room sensor" },
    { name: "location", label: "Location label", max: 160, value: sensor?.location || "", placeholder: "e.g. Ground floor electrical room" },
    { type: "heading", label: "Automatic readings" },
    { name: "autoRead", label: "Read this sensor automatically", type: "checkbox", value: sensor ? sensor.autoRead : true, help: "Readings continue while this Monitoring page stays open in a Bluetooth-enabled HTTPS browser. Pair once per page session; OSVIA reconnects only to that permitted sensor and never requests new access silently." },
    { name: "autoIntervalSeconds", label: "Seconds between automatic readings", type: "number", min: 30, maxValue: 86400, value: sensor?.autoIntervalSeconds ?? 60 },
    { type: "heading", label: "Alert thresholds (leave empty to skip a check)" },
    { name: "tempMinC", label: "Minimum temperature (°C)", type: "number", step: 0.01, min: -50, maxValue: 100, value: sensor?.tempMinC ?? "" },
    { name: "tempMaxC", label: "Maximum temperature (°C)", type: "number", step: 0.01, min: -50, maxValue: 100, value: sensor?.tempMaxC ?? "" },
    { name: "humidityMinPercent", label: "Minimum humidity (%)", type: "number", step: 0.01, min: 0, maxValue: 100, value: sensor?.humidityMinPercent ?? "" },
    { name: "humidityMaxPercent", label: "Maximum humidity (%)", type: "number", step: 0.01, min: 0, maxValue: 100, value: sensor?.humidityMaxPercent ?? "" },
    { name: "batteryMinPercent", label: "Minimum battery (%)", type: "number", step: 0.01, min: 0, maxValue: 100, value: sensor?.batteryMinPercent ?? "" },
    { name: "illuminanceMinLux", label: "Minimum light (lux)", type: "number", step: 0.01, min: 0, maxValue: 167772.14, value: sensor?.illuminanceMinLux ?? "" },
    { name: "illuminanceMaxLux", label: "Maximum light (lux)", type: "number", step: 0.01, min: 0, maxValue: 167772.14, value: sensor?.illuminanceMaxLux ?? "" },
    { name: "breachReadings", label: "Consecutive readings before an alert", type: "number", min: 1, maxValue: 10, value: sensor?.breachReadings ?? 2, help: "A single normal reading clears the alert." },
    { name: "customerVisible", label: "Show alerts to the customer", type: "checkbox", value: sensor ? sensor.customerVisible : true },
    sensor ? { name: "active", label: "Sensor is active", type: "checkbox", value: sensor.active } : null,
    sensor ? { name: "reason", label: "Reason for the change", max: 300, full: true } : null,
  ].filter(Boolean);

  formDialog(sensor ? `Edit ${sensor.name}` : "Add Bluetooth sensor", fields, async (values, close) => {
    const body = { ...values };
    if (body.organizationId) body.organizationId = Number(body.organizationId);
    for (const key of ["tempMinC", "tempMaxC", "humidityMinPercent", "humidityMaxPercent", "batteryMinPercent", "illuminanceMinLux", "illuminanceMaxLux", "breachReadings", "autoIntervalSeconds"]) {
      if (body[key] === null) delete body[key];
    }
    if (!body.reason) delete body.reason;
    if (sensor) await api("PATCH", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}`, body);
    else await api("POST", "/api/monitoring/ble/sensors", body);
    close();
    toast(sensor ? "Sensor settings saved." : "Bluetooth sensor added. Pair it to start automatic readings.");
    onChange?.();
  }, { wide: true, submitLabel: sensor ? "Save" : "Add sensor" });
}

async function readingsDialog(sensor) {
  const data = await api("GET", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}/readings?limit=50`);
  const body = data.items.length
    ? h("div", { class: "table-scroll" }, h("table", { class: "table" },
      h("thead", {}, h("tr", {}, ["Reported", "Temperature", "Humidity", "Battery", "Light", "Model", "Mode"].map((text) => h("th", {}, text)))),
      h("tbody", {}, data.items.map((reading) => h("tr", {},
        h("td", {}, fmtDateTime(reading.recordedAt)),
        h("td", {}, numberText(reading.temperatureC, " °C")),
        h("td", {}, numberText(reading.humidityPercent, "%")),
        h("td", {}, numberText(reading.batteryPercent, "%")),
        h("td", {}, numberText(reading.illuminanceLux, " lx")),
        h("td", {}, reading.deviceModel || "—"),
        h("td", {}, reading.source === "auto_bluetooth" ? "Automatic" : "Manual"))))))
    : empty("No readings yet", "Pair this sensor from a Bluetooth-enabled HTTPS browser to send the first reading.");
  return dialog(`${sensor.name}: readings`, [
    h("p", { class: "muted small" }, "Only values the sensor actually reported are shown. Missing values stay “Not reported”."),
    body,
  ], { wide: true });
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

function inRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

async function readTelemetry(server) {
  const temperatureMeasurement = await readCharacteristic(server, SERVICES.environmental, CHARACTERISTICS.temperatureMeasurement, (view) => {
    if (view.byteLength < 5) return null;
    const fahrenheit = (view.getUint8(0) & 1) === 1;
    const reported = view.getFloat32(1, true);
    return fahrenheit ? (reported - 32) * 5 / 9 : reported;
  });
  const temperatureSimple = await readCharacteristic(server, SERVICES.environmental, CHARACTERISTICS.temperature, (view) => (
    view.byteLength >= 2 ? view.getInt16(0, true) / 100 : null
  ));
  const temperature = inRange(temperatureMeasurement, -50, 100) ? temperatureMeasurement
    : inRange(temperatureSimple, -50, 100) ? temperatureSimple : null;
  const humidityReported = await readCharacteristic(server, SERVICES.environmental, CHARACTERISTICS.humidity, (view) => (
    view.byteLength >= 2 ? view.getUint16(0, true) / 100 : null
  ));
  const batteryReported = await readCharacteristic(server, SERVICES.battery, CHARACTERISTICS.batteryLevel, (view) => (
    view.byteLength >= 1 ? view.getUint8(0) : null
  ));
  const lightReported = await readCharacteristic(server, SERVICES.environmental, CHARACTERISTICS.illuminance, (view) => {
    if (view.byteLength < 3) return null;
    const raw = view.getUint8(0) + view.getUint8(1) * 256 + view.getUint8(2) * 65536;
    return raw === 0xffffff ? null : raw / 100;
  });
  const deviceModel = await readCharacteristic(server, SERVICES.deviceInformation, CHARACTERISTICS.modelNumber, (view) => (
    new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)).trim() || null
  ));
  return {
    temperatureC: temperature,
    humidityPercent: inRange(humidityReported, 0, 100) ? humidityReported : null,
    batteryPercent: inRange(batteryReported, 0, 100) ? batteryReported : null,
    illuminanceLux: inRange(lightReported, 0, 167772.14) ? lightReported : null,
    deviceModel,
  };
}

function hasReading(reading) {
  return reading.temperatureC !== null || reading.humidityPercent !== null || reading.batteryPercent !== null || reading.illuminanceLux !== null;
}

async function saveReading(sensor, reading, source) {
  if (!hasReading(reading)) throw new Error("The sensor did not report a supported battery, temperature, humidity, or light value.");
  await api("POST", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}/readings`, { ...reading, source });
}

function requestSensor() {
  return navigator.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: Object.values(SERVICES),
  });
}

async function pairSensor(sensor, onChange, { enable = false } = {}) {
  if (!bluetoothSupported()) {
    toast("Direct Bluetooth needs HTTPS and a browser with Web Bluetooth, such as Chrome or Edge on a Bluetooth-enabled device.");
    return false;
  }
  const progress = h("p", { class: "muted" }, "Choose the sensor in your browser's Bluetooth picker. OSVIA will read only standard battery, temperature, humidity and light values it supports.");
  const d = dialog(`Pair ${sensor.name}`, [progress], { actions: [(close) => button("Cancel", close, { kind: "ghost" })] });
  let device = null;
  try {
    device = await requestSensor();
    autoState(sensor.reference).device = device;
    progress.textContent = "Sensor selected. Reading supported values…";
    const server = await device.gatt.connect();
    const reading = await readTelemetry(server);
    await saveReading(sensor, reading, "web_bluetooth");
    d.close();
    if (enable && !sensor.autoRead) {
      await api("PATCH", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}`, { autoRead: true });
      sensor.autoRead = true;
    }
    if (sensor.autoRead) startAuto(sensor, onChange, device);
    toast(hasReading(reading) ? "Sensor paired. Supported values were saved." : "Sensor paired, but it reported no supported values yet.");
    onChange?.();
    return true;
  } catch (error) {
    d.close();
    if (/cancel|no device selected/i.test(error?.message || "")) toast("Bluetooth pairing was cancelled.");
    else toast(error?.message || "The sensor could not be read.");
    return false;
  } finally {
    try {
      if (device?.gatt?.connected) device.gatt.disconnect();
    } catch { /* the browser may already have disconnected */ }
  }
}

function startAuto(sensor, onChange, device) {
  if (!bluetoothSupported() || !device) {
    if (sensor.autoRead) setAutoStatus(sensor.reference, "Needs pairing");
    return;
  }
  const state = autoState(sensor.reference);
  if (state.timer) clearInterval(state.timer);
  const interval = Math.max(30, sensor.autoIntervalSeconds || 60);
  state.device = device;
  state.interval = interval;
  state.busy = false;
  setAutoStatus(sensor.reference, `Auto · next read in ${interval}s`);
  const run = async () => {
    if (state.busy || !state.timer) return;
    state.busy = true;
    try {
      if (!state.device.gatt.connected) await state.device.gatt.connect();
      const reading = await readTelemetry(state.device.gatt);
      await saveReading(sensor, reading, "auto_bluetooth");
      setAutoStatus(sensor.reference, `Auto · last read ${fmtDateTime(new Date().toISOString())}`);
      onChange?.();
    } catch (error) {
      setAutoStatus(sensor.reference, `Auto paused: ${error?.message || "connection failed"}`);
    } finally {
      state.busy = false;
      try {
        if (state.device.gatt.connected) state.device.gatt.disconnect();
      } catch { /* the browser may already have disconnected */ }
    }
  };
  state.timer = setInterval(run, interval * 1000);
  return state;
}

async function enableAuto(sensor, onChange) {
  if (!bluetoothSupported()) {
    toast("Automatic Bluetooth readings need HTTPS and a Web Bluetooth browser such as Chrome or Edge.");
    return;
  }
  const state = autoState(sensor.reference);
  if (sensor.autoRead && state.device) {
    stopAuto(sensor.reference);
    await api("PATCH", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}`, { autoRead: false });
    sensor.autoRead = false;
    toast("Automatic readings stopped. The sensor stays paired for this page session.");
    onChange?.();
    return;
  }
  if (sensor.autoRead) {
    const paired = await pairSensor(sensor, onChange);
    if (paired) toast("Automatic readings resumed.");
    return;
  }
  if (state.device) {
    await api("PATCH", `/api/monitoring/ble/sensors/${encodeURIComponent(sensor.reference)}`, { autoRead: true });
    sensor.autoRead = true;
    startAuto(sensor, onChange, state.device);
    toast("Automatic readings started.");
    onChange?.();
    return;
  }
  await pairSensor(sensor, onChange, { enable: true });
}

async function syncAuto(sensors, onChange) {
  const active = new Set(sensors.map((sensor) => sensor.reference));
  for (const reference of autoStates.keys()) if (!active.has(reference)) stopAuto(reference, true);
  for (const sensor of sensors) {
    const state = autoState(sensor.reference);
    if (!sensor.active || !sensor.autoRead) {
      stopAuto(sensor.reference);
      continue;
    }
    const interval = Math.max(30, sensor.autoIntervalSeconds || 60);
    if (state.timer && state.interval === interval) continue;
    if (state.timer) stopAuto(sensor.reference);
    if (state.device) startAuto(sensor, onChange, state.device);
    else setAutoStatus(sensor.reference, "Needs pairing");
  }
}

async function connectSensor(sensor, onChange) {
  if (!bluetoothSupported()) {
    toast("Direct Bluetooth needs HTTPS and a browser with Web Bluetooth, such as Chrome or Edge on a Bluetooth-enabled device.");
    return;
  }
  const progress = h("p", { class: "muted" }, "Choose the sensor in your browser's Bluetooth picker. OSVIA will read only the standard values it supports.");
  const d = dialog(`Read ${sensor.name}`, [progress], {
    actions: [(close) => button("Cancel", close, { kind: "ghost" })],
  });
  let device = null;
  try {
    device = await requestSensor();
    autoState(sensor.reference).device = device;
    progress.textContent = "Sensor selected. Reading supported values…";
    const server = await device.gatt.connect();
    const reading = await readTelemetry(server);
    await saveReading(sensor, reading, "web_bluetooth");
    d.close();
    toast(hasReading(reading) ? "Reading saved. Unsupported values stay “Not reported”." : "No supported values were reported by this sensor.");
    onChange?.();
    if (sensor.autoRead) startAuto(sensor, onChange, device);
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
        h("small", { class: "block" }, `Battery: ${numberText(sensor.latest?.batteryPercent, "%")}`),
        h("small", { class: "block" }, `Light: ${numberText(sensor.latest?.illuminanceLux, " lx")}`)) },
      { label: "Status", render: (sensor) => h("div", {}, statusBadge(sensor), sensor.alerts.length ? h("small", { class: "muted block" }, sensor.alerts.map((alert) => alert.title).join(" · ")) : null) },
      {
        label: "Automatic",
        render: (sensor) => {
          const state = autoState(sensor.reference);
          const status = h("small", { class: "muted block" }, state.status);
          state.statusEl = status;
          return h("div", {}, sensor.autoRead ? badge("ok", "On") : badge("paused", "Off"), h("small", { class: "muted block" }, `Every ${sensor.autoIntervalSeconds}s`), status);
        },
      },
      { label: "Last reading", render: (sensor) => (sensor.lastReadingAt ? fmtRelative(sensor.lastReadingAt) : "Never") },
      {
        label: "",
        render: (sensor) => h("div", { class: "row-actions" },
          button("Read now", () => connectSensor(sensor, onChange), { kind: "small primary", disabled: !bluetoothSupported(), title: bluetoothSupported() ? "Pair and read this sensor now" : "Web Bluetooth is unavailable in this browser" }),
          button(sensor.autoRead ? (autoState(sensor.reference).device ? "Stop auto" : "Pair auto") : "Enable auto", () => enableAuto(sensor, onChange), { kind: "small ghost", disabled: !bluetoothSupported(), title: bluetoothSupported() ? "Read this sensor automatically while this page is open" : "Web Bluetooth is unavailable in this browser" }),
          button("Readings", () => readingsDialog(sensor), { kind: "small ghost" }),
          button("Edit", () => sensorDialog(sensor, onChange), { kind: "small ghost" })),
      },
    ],
    filters: [
      { name: "organizationId", label: "Organization", value: "", options: organizations },
      { name: "status", label: "Status", value: "", options: [["", "All statuses"], ["ok", "Healthy"], ["alert", "Alert"], ["stale", "Stale"], ["unknown", "No reading yet"], ["paused", "Paused"]] },
    ],
    searchPlaceholder: "Search sensor name",
    load: async (query) => {
      const data = await api("GET", `/api/monitoring/ble/sensors?${query}`);
      await syncAuto(data.items, onChange);
      return data;
    },
    emptyText: "No Bluetooth sensors configured. Add one to record read-only temperature, humidity, battery and light readings.",
  });

  if (leaveHandler) window.removeEventListener("hashchange", leaveHandler);
  leaveHandler = () => {
    if (!location.hash.startsWith("#/monitoring")) stopAllAuto();
  };
  window.addEventListener("hashchange", leaveHandler);

  return {
    el: h("section", { class: "card" },
      h("header", { class: "card-head" }, h("h2", {}, "Bluetooth sensor telemetry"),
        h("p", { class: "muted small" }, "Direct, read-only pairing from an HTTPS browser. OSVIA reads only known battery, temperature, humidity and light characteristics; it cannot change sensor settings or control equipment. Automatic readings continue while this page stays open after one pairing in this page session; OSVIA does not claim server-side Bluetooth polling or silent pairing. Values appear only when genuinely reported.")),
      table.el),
    actions: [button("Add Bluetooth sensor", () => sensorDialog(null, onChange), { kind: "ghost", iconName: "plus" })],
    refresh: () => table.refresh(),
    destroy: () => {
      stopAllAuto();
      if (leaveHandler) window.removeEventListener("hashchange", leaveHandler);
      leaveHandler = null;
    },
  };
}
