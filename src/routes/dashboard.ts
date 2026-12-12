import type { Router } from 'express';
import * as dashboard from '../handlers/dashboard.js';
import { featureRouter } from './run.js';

/** DM: the dashboard. */
export function dashboardRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm', dashboard.dmDashboard);
  });
}
