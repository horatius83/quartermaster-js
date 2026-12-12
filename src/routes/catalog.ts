import type { Router } from 'express';
import * as catalog from '../handlers/catalog.js';
import { featureRouter } from './run.js';

/** DM: the catalog. */
export function catalogRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/catalog', catalog.dmCatalog);
    r.post('/dm/catalog', catalog.dmCatalogCreate);
    r.get('/dm/catalog/suggest', catalog.dmCatalogSuggest);
    r.get('/dm/catalog/details', catalog.dmCatalogDetails);
    r.post('/dm/catalog/:id', catalog.dmCatalogUpdate);
    r.post('/dm/catalog/:id/delete', catalog.dmCatalogDelete);
  });
}
