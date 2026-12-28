// Guest half of the `node:sqlite` builtin on top of `__host.sqlite`
// (via guest/host/sqlite.mjs). Exposes `DatabaseSync` and `StatementSync`
// with the subset of Node's `node:sqlite` API that NodeTool uses.
import BetterDatabase, { SqliteError } from "./sqlite.mjs";

const SQLITE_ERRCODES = {
  SQLITE_ERROR: 1,
  SQLITE_INTERNAL: 2,
  SQLITE_PERM: 3,
  SQLITE_ABORT: 4,
  SQLITE_BUSY: 5,
  SQLITE_LOCKED: 6,
  SQLITE_NOMEM: 7,
  SQLITE_READONLY: 8,
  SQLITE_INTERRUPT: 9,
  SQLITE_IOERR: 10,
  SQLITE_CORRUPT: 11,
  SQLITE_NOTFOUND: 12,
  SQLITE_FULL: 13,
  SQLITE_CANTOPEN: 14,
  SQLITE_PROTOCOL: 15,
  SQLITE_EMPTY: 16,
  SQLITE_SCHEMA: 17,
  SQLITE_TOOBIG: 18,
  SQLITE_CONSTRAINT: 19,
  SQLITE_MISMATCH: 20,
  SQLITE_MISUSE: 21,
  SQLITE_NOLFS: 22,
  SQLITE_AUTH: 23,
  SQLITE_RANGE: 25,
  SQLITE_NOTADB: 26,
  SQLITE_CONSTRAINT_CHECK: 275,
  SQLITE_CONSTRAINT_FOREIGNKEY: 787,
  SQLITE_CONSTRAINT_NOTNULL: 1299,
  SQLITE_CONSTRAINT_PRIMARYKEY: 1555,
  SQLITE_CONSTRAINT_UNIQUE: 2067
};

function translateError(error) {
  if (error instanceof SqliteError) {
    const wrapped = new Error(error.message);
    wrapped.code = "ERR_SQLITE_ERROR";
    wrapped.errcode = SQLITE_ERRCODES[error.code] ?? 1;
    wrapped.errstr = error.code;
    return wrapped;
  }
  return error;
}

function withErrorTranslation(fn) {
  try {
    return fn();
  } catch (error) {
    throw translateError(error);
  }
}

export class StatementSync {
  #stmt;

  constructor(stmt) {
    this.#stmt = stmt;
  }

  get sourceSQL() {
    return this.#stmt.source;
  }

  run(...args) {
    return withErrorTranslation(() => this.#stmt.run(...args));
  }

  get(...args) {
    return withErrorTranslation(() => this.#stmt.get(...args));
  }

  all(...args) {
    return withErrorTranslation(() => this.#stmt.all(...args));
  }

  *iterate(...args) {
    yield* withErrorTranslation(() => this.#stmt.iterate(...args));
  }

  columns() {
    return withErrorTranslation(() => this.#stmt.columns());
  }

  setReturnArrays(enabled) {
    if (this.#stmt.reader) {
      this.#stmt.raw(Boolean(enabled));
    }
  }

  setReadBigInts(enabled) {
    this.#stmt.safeIntegers(Boolean(enabled));
  }

  setAllowBareNamedParameters(_enabled) {
    // guest/host/sqlite.mjs accepts bare named parameters by default.
  }

  setAllowUnknownNamedParameters(_enabled) {
    // No-op in guest wrapper.
  }
}

export class DatabaseSync {
  #path;
  #options;
  #db = null;
  #allowExtension;

  constructor(path, options = {}) {
    if (typeof path !== "string") {
      throw new TypeError("The \"path\" argument must be a string.");
    }
    this.#path = path;
    this.#options = options ?? {};
    this.#allowExtension = Boolean(this.#options.allowExtension);
    if (this.#options.open !== false) {
      this.open();
    }
  }

  #openDb() {
    if (!this.#db || !this.#db.open) {
      const err = new Error("database is not open");
      err.code = "ERR_INVALID_STATE";
      throw err;
    }
    return this.#db;
  }

  get isOpen() {
    return this.#db !== null && this.#db.open;
  }

  get isTransaction() {
    return this.#openDb().inTransaction;
  }

  location() {
    const db = this.#openDb();
    return db.memory ? null : db.name;
  }

  open() {
    if (this.#db && this.#db.open) {
      const err = new Error("database is already open");
      err.code = "ERR_INVALID_STATE";
      throw err;
    }
    const rawTimeout = this.#options.timeout;
    let timeout = 0;
    if (rawTimeout !== undefined) {
      if (typeof rawTimeout !== "number" || !Number.isInteger(rawTimeout) || rawTimeout < 0) {
        throw new TypeError('The "options.timeout" property must be a non-negative integer.');
      }
      if (rawTimeout > 0x7fffffff) {
        throw new RangeError('The "options.timeout" property cannot be greater than 2147483647.');
      }
      timeout = rawTimeout;
    }
    const opts = {
      readonly: Boolean(this.#options.readOnly),
      fileMustExist: Boolean(this.#options.fileMustExist || this.#options.readOnly),
      timeout
    };
    this.#db = withErrorTranslation(() => new BetterDatabase(this.#path, opts));
    if (this.#options.readBigInts) {
      this.#db.defaultSafeIntegers(true);
    }
  }

  close() {
    const db = this.#openDb();
    withErrorTranslation(() => db.close());
  }

  exec(sql) {
    const db = this.#openDb();
    withErrorTranslation(() => db.exec(sql));
  }

  prepare(sql) {
    const db = this.#openDb();
    return withErrorTranslation(() => new StatementSync(db.prepare(sql)));
  }

  enableLoadExtension(allow) {
    this.#allowExtension = Boolean(allow);
  }

  loadExtension(path) {
    const db = this.#openDb();
    if (!this.#allowExtension) {
      const err = new Error("Cannot load SQLite extensions when allowExtension is false");
      err.code = "ERR_INVALID_STATE";
      throw err;
    }
    withErrorTranslation(() => db.loadExtension(path));
  }
}

export default { DatabaseSync, StatementSync };
