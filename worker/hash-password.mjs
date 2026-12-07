// Usage:  node hash-password.mjs "your new admin password"
// Prints a salted PBKDF2 hash. Save the output as the ADMIN_PASSWORD_HASH secret.
// (The plain password is never stored anywhere.)
import { webcrypto as crypto } from 'node:crypto';

const password = process.argv[2];
if (!password) { console.error('Usage: node hash-password.mjs "password"'); process.exit(1); }

const enc = new TextEncoder();
const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const iterations = 100000; // Cloudflare Workers allows at most 100,000
const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
console.log(`pbkdf2$${iterations}$${b64u(salt)}$${b64u(bits)}`);
