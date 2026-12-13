import type { Router } from 'express';
import { dmOnly, playerOnly } from '../auth/guards.js';
import * as requests from '../handlers/requests.js';
import { featureRouter } from '../http/router.js';

/** Players' requests and comments, and the DM's replies. */
export function requestsRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/requests', dmOnly, requests.dmRequests);
    r.post('/dm/requests/:id/reply', dmOnly, requests.dmRequestReply);
    r.post('/dm/requests/:id/close', dmOnly, requests.dmRequestClose);
    r.get('/requests', playerOnly, requests.playerRequests);
    r.post('/requests', playerOnly, requests.playerRequestCreate);
    r.post('/requests/:id/withdraw', playerOnly, requests.playerRequestWithdraw);
  });
}
