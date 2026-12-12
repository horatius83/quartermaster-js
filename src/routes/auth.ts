import type { Router } from 'express';
import { anyone, staffOnly } from '../auth/guards.js';
import * as auth from '../handlers/auth.js';
import { featureRouter } from '../http/router.js';

/** Signing in and out, first-run setup and changing your own password. */
export function authRouter(): Router {
  return featureRouter((r) => {
    r.get('/', anyone, auth.home);
    r.get('/login', anyone, auth.loginForm);
    r.post('/login', anyone, auth.loginSubmit);
    r.post('/logout', anyone, auth.logoutSubmit);
    r.get('/setup', anyone, auth.setupForm);
    r.post('/setup', anyone, auth.setupSubmit);
    r.get('/account/password', staffOnly, auth.accountPasswordForm);
    r.post('/account/password', staffOnly, auth.accountPasswordSubmit);
  });
}
