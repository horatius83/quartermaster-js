import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as dashboard from '../handlers/dashboard.js';
import { featureRouter } from '../http/router.js';

/** DM: the dashboard. */
export function dashboardRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm', dmOnly, dashboard.dmDashboard);
  });
}
