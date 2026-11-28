# Maintenance workflow: evidence and design

**Prepared by Manus AI — 28 November 2026**

## What the guidance supports

NIST frames enterprise patch management as preventive maintenance and describes a lifecycle that includes identifying, prioritizing, acquiring, installing, and verifying patches. A maintenance entry should therefore distinguish work recorded from work that was actually checked after completion. Verification outcomes must remain explicit; a task record alone cannot prove the endpoint is healthy. [1]

Microsoft recommends phased Windows update deployment through device groups or rings. It advises starting with a pilot population, monitoring for anomalies or user impact, and expanding deployment as appropriate. A maintenance log is more useful when it shows whether the post-work check passed, found an issue, or was not performed. This portal does not currently deploy or verify Windows updates automatically. [2]

IBM's 2025 CMMS implementation guide emphasizes accurate asset and maintenance-history data, work-order workflows, preventive scheduling, and measuring outcomes. These points support keeping due dates, assigned technicians, completion history, and report exports together in the portal rather than scattering them across separate records. [3]

## Design applied to OSVIA Business Care

The Maintenance page should make the next action visible: show active plans, overdue tasks, tasks due soon, and recently recorded work. Due states should be based on the server's schedule dates and must not be presented as device-health telemetry.

Completion capture should store a separate verification outcome—verified, issue found, not checked, or not applicable—and a note when an issue is found. Historical records should default to “not checked” so migration does not invent evidence. A future “issue found” entry describes the work's recorded outcome; it is not an automatic incident or proof that a problem remains unresolved.

The portal currently records planned work and technician summaries. These enhancements do not install patches, collect live device health, establish exact physical location, or confirm that a manual verification statement is true. Organizations should use their approved maintenance process and management tooling for those actions.

## References

[1]: https://csrc.nist.gov/pubs/sp/800/40/r4/final "NIST SP 800-40 Rev. 4, Guide to Enterprise Patch Management Planning"
[2]: https://learn.microsoft.com/en-us/windows/deployment/update/get-started-updates-channels-tools "Microsoft Windows client update channels and deployment tools"
[3]: https://www.ibm.com/think/topics/cmms-implementation "IBM CMMS implementation guide, published 26 November 2025"
