import { isStaff } from "../core.js";
import { amenitiesSection } from "./amenities.js";
import { assetsSection, workOrdersSection } from "./assets.js";
import { communicationSection } from "./communication.js";
import { documentsSection } from "./documents.js";
import { gateSection } from "./gate.js";
import { inspectionsSection } from "./inspections.js";
import { communitySection } from "./community.js";
import { overviewPage } from "./overview.js";
import { locationsPage } from "./portfolio.js";
import { residentWorkspace } from "./resident.js";
import { tenancySection } from "./tenancy.js";
import { utilitiesSection } from "./utilities.js";
import { vendorsSection } from "./vendors.js";

const STAFF_SECTIONS = {
  overview: overviewPage,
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
  if (!isStaff()) return residentWorkspace(main, query);
  const requested = query.get("tab") || "overview";
  const tab = STAFF_SECTIONS[requested] ? requested : "overview";
  await STAFF_SECTIONS[tab](main, query);
}
