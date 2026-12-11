import { afterAll } from 'vitest';
import { dropDatabases } from './databases.js';

// Each test file leaves nothing behind, or the server would run out of memory, where it keeps its files.
afterAll(dropDatabases);
