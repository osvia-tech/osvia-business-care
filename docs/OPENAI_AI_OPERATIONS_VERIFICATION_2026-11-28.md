# OpenAI AI Operations verification — 2026-11-28

## Configuration

An administrator saved the OpenAI API key through **Dashboard → Settings → AI provider**. The portal reported the key source as **dashboard**, displayed only a masked field, and selected model `gpt-5.6-luna`. No key value, customer name, or device name is recorded here.

## Live checks

- **Provider connection — PASS (15:35 EAT).** The Settings page displayed: “OpenAI connection succeeded using gpt-5.6-luna.” This was the minimal Responses API test; it did not include OSVIA device/customer data.
- **AI Operations advisory — PASS (15:33 EAT).** A real advisory request returned a response from `gpt-5.6-luna` using the portal's minimized status snapshot and a read-only triage question. The snapshot reported two devices as unknown / never checked, zero fresh-offline devices, zero stale devices, zero monitors down, four monitors up, and healthy monitoring and MeshCentral sources.
- The response correctly distinguished unknown from offline and recommended reviewing status history, check-in/sync timestamps, and monitoring-source configuration. No remote command, repair, or configuration change was executed.

These results are point-in-time checks, not a guarantee of future provider availability. The advisory sends a minimized operational snapshot and may incur provider usage charges. The portal notes the data exclusions and uses `store: false` for Responses API requests.

## Automated suite

`npm test` was attempted twice, but the Windows terminal could not launch the test process. The final attempt failed before the test command started with `CreateProcessSecurityEnvironment failed (HRESULT = 0x80070020)`; the earlier attempt reported that the terminal session environment was unavailable. Therefore the automated suite is **not verified**—this is not a passing or failing test result. Retry it after the local terminal can create a process; no computer reset was performed.
