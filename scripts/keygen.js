// Prints a new MUNSHI_DATA_KEY. Put it in .env on the server AND in your password manager:
// without it, the encrypted khatas and backups can never be opened again.
import { newKey } from '../src/core/crypto.js';
console.log(`MUNSHI_DATA_KEY=${newKey()}`);
console.error('\nSave this key in TWO places: the server .env and your password manager. Lose it = lose the data.');
