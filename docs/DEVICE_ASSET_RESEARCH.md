# Device & asset monitoring: research and implementation guidance

## Findings relevant to OSVIA

A MeshCentral agent is installed on the endpoint and then connects back to the MeshCentral server. Registering an asset in OSVIA does not install or enroll the agent. MeshCentral's guide describes device groups, generating and installing the agent, and waiting for the connected device to appear. OSVIA's current sync calls `meshctrl listdevices` and records the device name, OS description, and agent connection state. In this implementation, that is evidence of agent connectivity, not a complete hardware-health or performance report. [1]

A server-side network check answers a different question: whether the selected probe from the OSVIA server received a reply. The current portal schedules manual-address checks every 15 seconds; it tries ping and then TCP port 445 unless a specific TCP port is configured. MeshCentral sync runs every five minutes by default. Neither result proves a machine's complete condition. A failed check may reflect routing, firewall, DNS, or a powered-down endpoint. The UI should report the check method and timestamp, preserve “unknown” when no check source exists, and describe a failure as “did not respond to this check” rather than as a hardware diagnosis.

Microsoft Intune's device details include hardware, OS, network, storage, and last check-in, but its standard hardware/software inventory refreshes every seven days. Its separate Windows properties catalog can collect selected properties multiple times per day, while initial collection can take up to 24 hours. These cadences are specific to Intune features and should not be promised for OSVIA. [2] [3]

Browser geolocation requires permission and a secure context. Its `accuracy` value is a radius in meters with a 68% confidence level, not a guaranteed room boundary. [4] [5] In OSVIA, “I'm here” reads the staff member's browser location and stores it on the device record; it does not read GPS from a remote endpoint. A device-originated location requires data from the device or its management agent. Google's Geolocation API also returns a coordinate and accuracy radius from cellular and Wi-Fi inputs. OSVIA's public-IP lookup is a different, city/region-level estimate and must remain labelled approximate. [6]

## Practical changes to prioritize

When staff add a device with a valid check address, run an initial check and show its result and source immediately. If the endpoint does not respond, keep the registered record and explain what that result does and does not mean. If no check address or agent is configured, show that the asset is registered but not yet monitored, with clear next steps. A linked MeshCentral node should be verified by an actual sync; do not silently install an agent. Keep location separate from reachability and show the source, any actually reported accuracy, and last-update time beside each position. Do not manufacture a radius for IP estimates, searched places, or manually entered pins.

## References

[1]: https://docs.meshcentral.com/meshcentral/ "MeshCentral Guide"
[2]: https://learn.microsoft.com/en-us/intune/device-management/inventory-and-status/device-details "View device details - Microsoft Intune"
[3]: https://learn.microsoft.com/en-us/intune/device-configuration/collect-device-properties "Use Intune properties catalog to collect device properties from Windows devices"
[4]: https://developer.mozilla.org/en-US/docs/Web/API/Geolocation_API "Geolocation API - MDN Web Docs"
[5]: https://developer.mozilla.org/en-US/docs/Web/API/GeolocationCoordinates/accuracy "GeolocationCoordinates accuracy - MDN Web Docs"
[6]: https://developers.google.com/maps/documentation/geolocation/overview "Geolocation API overview - Google Maps Platform"
