import type { Router } from 'express';
import * as admin from '../handlers/admin.js';
import { featureRouter } from './run.js';

/** Admin: the dashboard and the SRD items, logins and the account log, and the DM's admin account. */
export function adminRouter(): Router {
  return featureRouter((r) => {
    r.get('/admin', admin.adminDashboard);
    r.post('/admin/srd', admin.adminImportSrd);
    r.get('/admin/users', admin.adminUsers);
    r.post('/admin/users', admin.adminUserCreate);
    r.post('/admin/users/:id/delete', admin.adminUserDelete);
    r.post('/admin/users/:id/password', admin.adminUserPassword);
    r.post('/admin/campaigns/:id/owner', admin.adminCampaignOwner);
    r.get('/admin/log', admin.adminLog);
    r.get('/dm/admin-account', admin.adminAccountForm);
    r.post('/dm/admin-account', admin.adminAccountSubmit);
  });
}
