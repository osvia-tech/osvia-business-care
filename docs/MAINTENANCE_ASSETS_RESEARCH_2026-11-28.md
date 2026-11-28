# Maintenance and Devices & Assets — evidence notes

Reviewed 28 November 2026. These notes translate current source guidance into product decisions for OSVIA Business Care. They are design references, not a claim of regulatory certification or legal advice.

## Maintenance plans and work orders

Keep editable maintenance-plan rules separate from the historical work-order occurrences they generate. Each occurrence should retain its original due date, plan version, assignment, state, evidence, completion time, and any deferral/cancellation reason. A calendar is a planning view, not evidence that work was performed. Facility-maintenance guidance emphasizes work planning, workload and resource coordination, work orders, completed-work records, and maintenance history [4] [5].

If recurring schedules are supported, preserve site time zone and local intended time, distinguish original due date from appointment/reschedule date, and avoid approximating a month as a fixed number of days. RFC 5545 defines recurrence constraints and behavior for invalid dates and nonexistent local times; Google Calendar documentation explains recurring-series instances, exceptions, and original instance identity [1] [2] [3]. Use bounded, transactional, idempotent occurrence generation so retries do not create duplicate work. Version plan edits and apply them to future occurrences by default.

Separate technician-reported completion, independent verification, customer acceptance (when required by agreement), and administrative closure. Record state transitions with actor, time, outcome, and reason. IBM's work-order states distinguish physical completion from final closure, and service-management documentation shows that child-task state can affect parent closure [7] [8] [9]. Checklists should retain the version used, item outcomes, and exceptions; an uploaded file or checked box is evidence of a report, not automatically proof of the underlying physical condition.

For safety-sensitive maintenance, make local procedures and qualified review configurable. OSHA's lockout/tagout regulation has a specific scope involving covered servicing and hazardous energy; it must not be represented as a universal checklist requirement for every IT maintenance job [11]. NIST audit controls are useful design references for recording event, time, source, outcome, identity, protecting logs, and setting retention, but do not alone determine a customer's legal obligations [10] [12].

## Parts, estimates, approvals, and billing

Keep internal cost and customer price separate. Version estimates and line items; record actual labor/materials distinctly from estimates. Bind chargeable-work approval to the exact estimate version, scope, currency, amount/cap, authorized customer approver, decision, and time. Scope changes beyond approval should require a new authorization or an explicitly preapproved emergency policy. A ticket, technician note, monitoring alert, or general customer membership is not by itself customer approval.

Keep estimate approval separate from invoice finalization. Stripe's documented invoice lifecycle distinguishes editable drafts from finalized invoices and defines correction workflows such as voids and credit notes [14] [15]. IRS recordkeeping guidance identifies supporting transaction records such as invoices and receipts for U.S. business tax recordkeeping, but is not a universal retention schedule [13]. The Texas Attorney General's cited repair-authorization guidance concerns vehicle repair in Texas only; it illustrates why approval terms and applicable rules must be configured for the actual service and jurisdiction, not generalized to IT work [16].

## Asset identity, lifecycle, and inventory

Use an immutable portal-generated asset ID as the internal identity. Keep serial, hostname, IP/MAC, MeshCentral node/agent IDs, and imported identifiers as distinct, optional, source-specific fields because they may be missing, mutable, duplicated, or integration-specific. Separate asset owner, custodian, service responsibility, site, and physical location. Track assignment, location, lifecycle, and service history as dated events; keep lost/retired records auditable rather than deleting them. NIST and CISA asset guidance describe lifecycle inventory, ownership/location attributes, and the need to define and update inventory sources [17] [18].

Treat installed software, authorized software, and license entitlements as different records. NISTIR 8011 describes software inventory/authorization data and the distinction between observed installations and software-management evidence [19]. A discovered application does not prove a valid license. Warranty coverage should be marked verified only when supported by an authoritative record/provider source. Intune's management documentation is scoped to enrolled/managed devices and features vary by platform [20]. QR codes should contain an opaque portal identifier or resolver and still require tenant authorization; GS1 documentation describes QR/barcode data carriers, not proof of asset possession or ownership [21].

## Discovery, telemetry, and integrations

Discovery must be explicitly authorized and bounded by tenant/site, targets, protocol, exclusions, and time. A reachable endpoint is not necessarily enrolled or managed. Keep portal asset identity separate from observations and external management identity; reconcile ambiguous matches for human review rather than silently merging.

Record telemetry per field with source/method, observed time, receipt time, result/error, and scope. Distinguish last agent contact, last inventory collection, and last network check. Display unknown, stale, unsupported, and unavailable separately from zero, absent, healthy, or offline. MeshCentral documentation describes agent commands for CPU/memory, OS, volume, and installed-application information, demonstrating that these fields depend on agent/platform capability [22] [23]. SNMP describes management information exposed through a configured management interface; it is not equivalent to complete host software inventory [24].

Enforce tenant and object/action authorization at every API, relationship, export, attachment, background job, and remote-access handoff. OWASP and NIST provide references for tenant isolation and least-privilege, per-request authorization [26] [27]. Remote-management software is a privileged boundary; CISA's guidance recommends least privilege, monitoring, customer separation, and scrutiny of RMM access [28]. MeshCentral has device-group permissions and optional consent-related connection controls; those controls are not proof that every action prompts for consent [29] [30] [31]. Alert-to-work-order automation should be idempotent, traceable, tenant-scoped, and create triage work by default rather than claim a verified diagnosis or perform remediation [32].

## Reporting and data quality

Separate current-state snapshots from period flows; define the numerator, denominator, exclusions, timezone, reporting window, and as-of time. Keep overdue maintenance distinct from SLA breach and work scheduled distinct from work completed. GAO's 2026 maintenance review notes work-order data reliability concerns that can limit timestamp-based comparisons [6]. SLA calculations depend on configured targets, pauses, calendars, time zones, and cycle definitions [35] [36]. Show unknown/stale assets separately from known available/unavailable; do not remove stale records from denominators in a way that inflates availability.

Microsoft Entra describes stale-device activity timestamps as approximate and not an audit; Intune cleanup rules hide stale records but do not wipe or retire the devices [33] [34]. Treat these as product-specific examples of why silence or stale data should not be converted into a definitive lifecycle state. For cost and technician reports, distinguish estimates from actuals and show missing data coverage; ticket counts alone do not establish technician productivity.

## References

[1]: https://www.rfc-editor.org/rfc/rfc5545.html "RFC 5545: iCalendar"
[2]: https://developers.google.com/workspace/calendar/api/guides/recurringevents "Recurring events, Google Calendar API"
[3]: https://developers.google.com/workspace/calendar/api/concepts/events-calendars "Calendars and events, Google Calendar API"
[4]: https://fam.state.gov/fam/15fah01/15fah010110.html "15 FAH-1 H-114 to H-118: Maintenance Management and Preventive Maintenance"
[5]: https://www.energy.gov/sites/default/files/2026-05/DOE-STD-1050-93.pdf "DOE-STD-1050-93: Planning, Scheduling, and Coordination of Maintenance Activities"
[6]: https://files.gao.gov/reports/GAO-26-107255/index.html "GAO-26-107255, Installation Maintenance"
[7]: https://www.ibm.com/docs/en/maximo-manage/cd?topic=overview-work-order-statuses "Work order statuses, IBM Maximo"
[8]: https://www.ibm.com/docs/en/maximo-manage/cd?topic=module-work-order-tracking "Work Order Tracking, IBM Maximo"
[9]: https://www.servicenow.com/docs/r/zurich/field-service-management/work-order-management/c_CloseAWorkOrder.html "Closing work orders and next steps, ServiceNow"
[10]: https://csrc.nist.gov/CSRC/media/Projects/risk-management/800-53%20Downloads/800-53r5/SP_800-53_v5_1-derived-OSCAL.pdf "NIST SP 800-53 Rev. 5.1"
[11]: https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.147 "29 CFR 1910.147, control of hazardous energy"
[12]: https://doi.org/10.6028/NIST.SP.800-53r5 "NIST SP 800-53 Rev. 5"
[13]: https://www.irs.gov/businesses/small-businesses-self-employed/what-kind-of-records-should-i-keep "What kind of records should I keep, IRS"
[14]: https://docs.stripe.com/invoicing/integration/workflow-transitions "Status transitions and finalization, Stripe"
[15]: https://docs.stripe.com/invoicing/overview "How invoicing works, Stripe"
[16]: https://www.texasattorneygeneral.gov/consumer-protection/automotive-scams/car-repair-tips "Car Repair Tips, Texas Attorney General"
[17]: https://www.nccoe.nist.gov/publication/1800-5/VolB/ "IT Asset Management, NIST SP 1800-5 Volume B"
[18]: https://www.cisa.gov/resources-tools/resources/foundations-ot-cybersecurity-asset-inventory-guidance-owners-and-operators "Foundations for OT Cybersecurity: Asset Inventory Guidance"
[19]: https://nvlpubs.nist.gov/nistpubs/ir/2018/NIST.IR.8011-3.pdf "NISTIR 8011 Volume 3: Software Asset Management"
[20]: https://learn.microsoft.com/en-us/intune/device-management/overview "Device management in Microsoft Intune"
[21]: https://www.gs1.org/barcodes/2d "GS1 2D barcodes"
[22]: https://docs.meshcentral.com/meshcentral/agents/ "MeshCentral Agent Information"
[23]: https://docs.meshcentral.com/meshcentral/ "MeshCentral Guide"
[24]: https://www.rfc-editor.org/info/rfc3411/ "RFC 3411: SNMP Management Framework"
[25]: https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final "NIST SP 800-53 Rev. 5, update 1"
[26]: https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html "OWASP Multi-Tenant Security Cheat Sheet"
[27]: https://nvlpubs.nist.gov/nistpubs/specialpublications/NIST.SP.800-207.pdf "NIST SP 800-207: Zero Trust Architecture"
[28]: https://www.cisa.gov/sites/default/files/2023-06/Guide%20to%20Securing%20Remote%20Access%20Software_clean%20Final_508c.pdf "Guide to Securing Remote Access Software"
[29]: https://docs.meshcentral.com/meshctrl/ "MeshCtrl Documentation"
[30]: https://docs.meshcentral.com/meshcentral/devicetabs/ "MeshCentral Device Tabs"
[31]: https://docs.meshcentral.com/meshcentral/ "MeshCentral Guide, remote-access capabilities"
[32]: https://csrc.nist.gov/pubs/sp/800/61/r3/final "NIST SP 800-61 Rev. 3, Incident Response"
[33]: https://learn.microsoft.com/en-us/entra/identity/devices/manage-stale-devices "Manage stale devices in Microsoft Entra ID"
[34]: https://learn.microsoft.com/en-us/intune/governance/configure-cleanup-rules "Device cleanup rules, Microsoft Intune"
[35]: https://support.atlassian.com/jira-service-management-cloud/docs/what-are-slas-and-how-do-i-view-them-in-my-service-project/ "About service level agreements, Atlassian"
[36]: https://support.atlassian.com/jira-service-management-cloud/docs/write-jql-queries-for-slas/ "Write JQL queries for SLAs, Atlassian"
[37]: https://support.atlassian.com/jira-service-management-cloud/docs/what-are-custom-reports/ "Custom reports, Atlassian"


## OpenAI operations-assistant integration notes (28 November 2026)

- OpenAI's function-calling guide describes tool calls as a multi-step application flow in which the application—not the model—executes tool code. This portal's AI feature exposes no remote-command tools; network status checks remain explicit staff-initiated actions. [38]
- The official model guide identifies `gpt-5.6-luna` as a cost-sensitive text model available through the Responses API; model access depends on the OpenAI project. `OPENAI_MODEL` can override the default. [39]
- OpenAI key guidance says not to expose API keys to browser/mobile clients or source control and recommends server-side custody. OSVIA accepts the key in an administrator-only dashboard form, encrypts it at rest with the application secret, and never returns it to the browser; server environment values remain an optional fallback. [40]
- The AI request uses `store: false` and a pseudonymized operational snapshot that omits customer/device names, network addresses, serials, assigned-user names, notes, and incident titles. The UI discloses that minimized status data and the staff's question are sent to OpenAI for an analysis request.

[38]: https://platform.openai.com/docs/guides/function-calling "Function calling, OpenAI API"
[39]: https://developers.openai.com/api/docs/models/gpt-5.6-luna "GPT-5.6 Luna, OpenAI API"
[40]: https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety "Best practices for API key safety, OpenAI Help Center"
