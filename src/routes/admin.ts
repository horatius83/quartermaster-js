import type { Router } from 'express';
import { adminOnly, dmWithoutCampaign } from '../auth/guards.js';
import * as admin from '../handlers/admin.js';
import { featureRouter } from '../http/router.js';

/** Admin: the dashboard and the SRD items, logins and the account log, and the DM's admin account. */
export function adminRouter(): Router {
  return featureRouter((r) => {
    r.get('/admin', adminOnly, admin.adminDashboard);
    r.post('/admin/srd', adminOnly, admin.adminImportSrd);
    r.get('/admin/users', adminOnly, admin.adminUsers);
    r.post('/admin/users', adminOnly, admin.adminUserCreate);
    r.post('/admin/users/:id/delete', adminOnly, admin.adminUserDelete);
    r.post('/admin/users/:id/password', adminOnly, admin.adminUserPassword);
    r.post('/admin/campaigns/:id/owner', adminOnly, admin.adminCampaignOwner);
    r.get('/admin/log', adminOnly, admin.adminLog);
    r.get('/dm/admin-account', dmWithoutCampaign, admin.adminAccountForm);
    r.post('/dm/admin-account', dmWithoutCampaign, admin.adminAccountSubmit);
  });
}
