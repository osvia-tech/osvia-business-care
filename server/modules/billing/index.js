import { routes as chargeRoutes } from "./charges.js";
import { routes as invoiceRoutes } from "./invoices.js";
import { routes as paymentRoutes } from "./payments.js";
import { routes as planRoutes } from "./plans.js";
import { routes as summaryRoutes } from "./summary.js";
import { routes as subscriptionRoutes } from "./subscriptions.js";

export const routes = [
  ...planRoutes,
  ...subscriptionRoutes,
  ...summaryRoutes,
  ...chargeRoutes,
  ...invoiceRoutes,
  ...paymentRoutes,
];

export { billingJobs } from "./jobs.js";
