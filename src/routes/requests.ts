import type { Router } from 'express';
import * as requests from '../handlers/requests.js';
import { featureRouter } from './run.js';

/** Players' requests and comments, and the DM's replies. */
export function requestsRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/requests', requests.dmRequests);
    r.post('/dm/requests/:id/reply', requests.dmRequestReply);
    r.post('/dm/requests/:id/close', requests.dmRequestClose);
    r.get('/requests', requests.playerRequests);
    r.post('/requests', requests.playerRequestCreate);
    r.post('/requests/:id/withdraw', requests.playerRequestWithdraw);
  });
}
