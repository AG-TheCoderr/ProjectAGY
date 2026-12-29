import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, constants, closeSync, openSync, fstatSync, fchmodSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { canonicalName } from './Content/network/PlayerNames.js';

const readSchema = "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agy_names'";
const schema = `CREATE TABLE IF NOT EXISTS agy_names (
    owner TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL UNIQUE COLLATE BINARY
)`;

// SQLite keeps the original UNIQUE index on CREATE IF NOT EXISTS. Rebuild
// only the old table, preserving its exact names and owners in one transaction.
function setupSQL(existing) {
    if (!existing) return schema;
    if (!/\bCOLLATE\s+NOCASE\b/i.test(existing)) return '';
    return `BEGIN IMMEDIATE;
        ALTER TABLE agy_names RENAME TO agy_names_nocase;
        ${schema};
        INSERT INTO agy_names (owner, name) SELECT owner, name FROM agy_names_nocase;
        DROP TABLE agy_names_nocase;
        COMMIT;`;
}

const lookup = 'SELECT name FROM agy_names WHERE owner = ?';
const taken = 'SELECT name FROM agy_names WHERE name = ? AND owner <> ?';
// One statement arbitrates first claim and rename. A losing writer gets
// no row and keeps its previous name, even across database connections.
const claim = `INSERT INTO agy_names (owner, name)
    SELECT ?, ? WHERE NOT EXISTS (${taken})
    ON CONFLICT(owner) DO UPDATE SET name = excluded.name
    RETURNING name`;

async function remoteStore(url, token) {
    const endpoint = new URL('/v2/pipeline', url.replace(/^libsql:/, 'https:'));
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || !token) throw new Error('Incomplete libSQL configuration');
    async function pipeline(request) {
        const response = await fetch(endpoint, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ requests: [request, { type: 'close' }] })
        });
        if (!response.ok) throw new Error('Name storage unavailable');
        const result = (await response.json()).results?.[0];
        if (result?.type !== 'ok' || result.response?.type !== request.type) throw new Error('Name query failed');
        return result.response;
    }
    async function query(sql, ...args) {
        const response = await pipeline({
            type: 'execute', stmt: { sql, args: args.map(value => ({ type: 'text', value })) }
        });
        if (!Array.isArray(response.result?.rows)) throw new Error('Name query failed');
        return response.result.rows[0]?.[0]?.value;
    }
    const setup = setupSQL(await query(readSchema));
    // A sequence stops at the first error. Closing the stream rolls back an unfinished transaction.
    if (setup) await pipeline({ type: 'sequence', sql: setup });
    return { query };
}

async function createStore(env) {
    if (env.TURSO_DATABASE_URL || env.TURSO_AUTH_TOKEN) {
        return remoteStore(env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN);
    }
    // Ephemeral production disks must never promise a permanent claim.
    if ((env.NODE_ENV === 'production' || env.RENDER) && (!env.AGY_NAME_DB || env.AGY_NAME_DB === ':memory:')) {
        throw new Error('Configure persistent name storage');
    }
    const { DatabaseSync } = await import('node:sqlite');
    let file = env.AGY_NAME_DB || path.join(homedir(), '.project-agy', 'names.sqlite');
    if (file !== ':memory:') {
        const folder = path.dirname(path.resolve(file));
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const directory = realpathSync(folder);
        for (const root of ['Content', 'Lab']) {
            const base = path.join(import.meta.dirname, root);
            if (directory === base || directory.startsWith(base + path.sep)) {
                throw new Error('Store names outside served assets');
            }
        }
        // Keep SQLite's data and journal outside served paths. Reject linked
        // files before changing any permissions, including on existing stores.
        file = path.join(directory, path.basename(file));
        const existing = lstatSync(file, { throwIfNoEntry: false });
        if (existing && (!existing.isFile() || existing.nlink !== 1)) throw Error('Expected a private name database file');
        const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
        try {
            const info = fstatSync(fd);
            if (!info.isFile() || info.nlink !== 1) throw Error('Expected a private name database file');
            if (process.platform !== 'win32' && (info.mode & 0o077)) fchmodSync(fd, 0o600);
        } finally { closeSync(fd); }
    }
    const db = new DatabaseSync(file);
    let statements;
    try {
        db.exec('PRAGMA busy_timeout=1000');
        const setup = setupSQL(db.prepare(readSchema).get()?.sql);
        if (setup) db.exec(setup);
        statements = new Map([lookup, taken, claim].map(sql => [sql, db.prepare(sql)]));
    } catch (error) {
        db.close(); // Roll back an interrupted upgrade before retrying.
        throw error;
    }
    return {
        query: (sql, ...args) => statements.get(sql).get(...args)?.name,
        close: () => db.close()
    };
}

export function nameOwner(secret) {
    if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return '';
    return createHash('sha256').update(secret).digest('hex');
}

export function createNameRegistry(env = process.env) {
    let connection;
    const getStore = () => connection ??= createStore(env).catch(error => {
        connection = null;
        throw error;
    });
    return {
        async lookup(owner) {
            return (await getStore()).query(lookup, owner);
        },
        async request(owner, raw, save) {
            const name = canonicalName(raw);
            if (!owner || !name) return { status: 'invalid' };
            const db = await getStore();
            if (!save) {
                const busy = await db.query(taken, name, owner);
                return { status: busy ? 'taken' : 'available' };
            }
            const assigned = await db.query(claim, owner, name, name, owner);
            return assigned ? { status: 'claimed', name: assigned } : { status: 'taken' };
        },
        async close() { (await connection)?.close?.(); }
    };
}
