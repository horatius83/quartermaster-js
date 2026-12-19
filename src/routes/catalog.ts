import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as catalog from '../handlers/catalog.js';
import { featureRouter } from '../http/router.js';

/** DM: the catalog. */
export function catalogRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/catalog', dmOnly, catalog.dmCatalog);
    r.post('/dm/catalog', dmOnly, catalog.dmCatalogCreate);
    r.get('/dm/catalog/suggest', dmOnly, catalog.dmCatalogSuggest);
    r.get('/dm/catalog/details', dmOnly, catalog.dmCatalogDetails);
    r.post('/dm/catalog/:id', dmOnly, catalog.dmCatalogUpdate);
    r.post('/dm/catalog/:id/reset', dmOnly, catalog.dmCatalogReset);
    r.post('/dm/catalog/:id/delete', dmOnly, catalog.dmCatalogDelete);
  });
}
