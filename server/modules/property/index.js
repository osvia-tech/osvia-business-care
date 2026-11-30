import { routes as amenityRoutes } from "./amenities.js";
import { routes as communicationRoutes } from "./communications.js";
import { routes as documentRoutes } from "./documents.js";
import { routes as gateRoutes } from "./gate.js";
import { routes as inspectionRoutes } from "./inspections.js";
import { routes as overviewRoutes } from "./overview.js";
import { routes as portfolioRoutes } from "./portfolio.js";
import { routes as communityRoutes } from "./community.js";
import { routes as residentRoutes } from "./resident.js";
import { routes as tenancyRoutes } from "./tenancy.js";
import { routes as utilityRoutes } from "./utilities.js";
import { routes as vendorRoutes } from "./vendors.js";

export { propertyReminders } from "./jobs.js";

export const SECTIONS = [
  { key: "overview", title: "Property overview", description: "Portfolio, occupancy, facilities work and compliance deadlines." },
  { key: "locations", title: "Portfolio & locations", description: "Property hierarchy, rooms and linked IT devices." },
  { key: "community", title: "Residents & managers", description: "Residents, property leadership and occupancy contacts." },
  { key: "assets", title: "Infrastructure assets", description: "Facility equipment, warranties, QR tags and service history." },
  { key: "work-orders", title: "Work orders", description: "Facilities work using OSVIA Maintenance schedules and verification." },
  { key: "tenancy", title: "Tenancy & occupancy", description: "Leases, parties, move-in/out history and unit status." },
  { key: "vendors", title: "Vendors & contracts", description: "Supplier register, insurance, contracts and performance." },
  { key: "inspections", title: "Inspections & compliance", description: "Preventive plans, checklists, findings and corrective action." },
  { key: "gate", title: "Gate & visitor", description: "Visitor passes, gate logs, watchlist and guard patrols." },
  { key: "amenities", title: "Amenities & bookings", description: "Facilities, capacity, fees and conflict-checked bookings." },
  { key: "documents", title: "Documents", description: "Deeds, leases, permits and policies with access roles." },
  { key: "utilities", title: "Utilities & charges", description: "Meters, readings, levies, rents and arrears." },
  { key: "communication", title: "Communication", description: "Announcements, read receipts and resident notices." },
];

export const routes = [
  ...overviewRoutes,
  ...portfolioRoutes,
  ...residentRoutes,
  ...communityRoutes,
  ...tenancyRoutes,
  ...vendorRoutes,
  ...inspectionRoutes,
  ...gateRoutes,
  ...amenityRoutes,
  ...documentRoutes,
  ...utilityRoutes,
  ...communicationRoutes,
];
