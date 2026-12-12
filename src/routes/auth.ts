import type { Router } from 'express';
import * as auth from '../handlers/auth.js';
import { featureRouter } from './run.js';

/** Signing in and out, first-run setup and changing your own password. */
export function authRouter(): Router {
  return featureRouter((r) => {
    r.get('/', auth.home);
    r.get('/login', auth.loginForm);
    r.post('/login', auth.loginSubmit);
    r.post('/logout', auth.logoutSubmit);
    r.get('/setup', auth.setupForm);
    r.post('/setup', auth.setupSubmit);
    r.get('/account/password', auth.accountPasswordForm);
    r.post('/account/password', auth.accountPasswordSubmit);
  });
}
