import { clear, h, isStaff, pageHeader } from "../core.js";
import { amenitiesSection } from "./amenities.js";
import { assetsSection, workOrdersSection } from "./assets.js";
import { communicationSection } from "./communication.js";
import { documentsSection } from "./documents.js";
import { gateSection } from "./gate.js";
import { inspectionsSection } from "./inspections.js";
import { communitySection } from "./community.js";
import { locationsPage } from "./portfolio.js";
import { tenancySection } from "./tenancy.js";
import { utilitiesSection } from "./utilities.js";
import { vendorsSection } from "./vendors.js";

const STAFF_SECTIONS = {
  locations: locationsPage,
  community: communitySection,
  assets: assetsSection,
  "work-orders": workOrdersSection,
  tenancy: tenancySection,
  vendors: vendorsSection,
  inspections: inspectionsSection,
  gate: gateSection,
  amenities: amenitiesSection,
  documents: documentsSection,
  utilities: utilitiesSection,
  communication: communicationSection,
};

export async function propertiesPage(main, query) {
  const requested = query.get("tab") || "";
  if (!isStaff()) return communicationSection(main, query);
  const tab = STAFF_SECTIONS[requested] ? requested : "locations";
  await STAFF_SECTIONS[tab](main, query);
}
