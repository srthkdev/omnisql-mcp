import type sql from 'mssql';
import type { DatabaseConnection } from '../types.js';
import { readConnectionProp } from './connection-props.js';

type MssqlModule = typeof sql;

/**
 * Driver build that owns each pool and transaction.
 *
 * mssql's own helpers (`pool.request()`, `pool.transaction()`,
 * `transaction.request()`) construct objects from a process-wide "current
 * driver", which is whichever build was loaded last. With tedious and
 * msnodesqlv8 pools alive in the same process that mixes builds and crashes
 * (`connection.on is not a function`), so requests and transactions are always
 * created from the build recorded here.
 */
const owners = new WeakMap<object, MssqlModule>();

export function registerMssqlDriver(pool: sql.ConnectionPool, driver: MssqlModule): void {
  owners.set(pool, driver);
}

function driverOf(owner: object): MssqlModule {
  const driver = owners.get(owner);
  if (!driver) throw new Error('SQL Server pool or transaction has no registered driver');
  return driver;
}

/** A request bound to the pool's or transaction's own driver build. */
export function mssqlRequest(owner: sql.ConnectionPool | sql.Transaction): sql.Request {
  return new (driverOf(owner).Request)(owner as sql.ConnectionPool);
}

/** A transaction bound to the pool's own driver build. */
export function mssqlTransaction(pool: sql.ConnectionPool): sql.Transaction {
  const driver = driverOf(pool);
  const transaction = new driver.Transaction(pool);
  owners.set(transaction, driver);
  return transaction;
}

/** ODBC driver used for Windows authentication when the connection names none. */
export const DEFAULT_WINDOWS_AUTH_ODBC_DRIVER = 'ODBC Driver 17 for SQL Server';

/**
 * True when a SQL Server connection authenticates as the current Windows user
 * (integrated security / trusted connection) instead of a stored login.
 *
 * DBeaver records this as `auth-model: sqlserver_windows`; JDBC-style property
 * bags use `integratedSecurity=true`.
 */
export function isWindowsAuthConnection(connection: DatabaseConnection): boolean {
  const model = readConnectionProp(connection, 'auth-model', 'authModel', 'authModelId');
  if (model && model.toLowerCase() === 'sqlserver_windows') return true;
  const integrated = readConnectionProp(
    connection,
    'integratedSecurity',
    'trustedConnection',
    'Trusted_Connection'
  );
  return integrated !== undefined && /^(?:true|yes|sspi)$/i.test(integrated.trim());
}

/** ODBC driver name for a Windows-authenticated connection. */
export function windowsAuthOdbcDriver(connection: DatabaseConnection): string {
  return (
    readConnectionProp(connection, 'odbcDriver') ??
    process.env.OMNISQL_MSSQL_ODBC_DRIVER ??
    DEFAULT_WINDOWS_AUTH_ODBC_DRIVER
  );
}

/**
 * Load the mssql build for a connection: the default (tedious, pure JS) build,
 * or the msnodesqlv8 (ODBC) build for Windows authentication, which tedious
 * cannot perform without a stored password.
 */
export async function loadMssqlDriver(connection: DatabaseConnection): Promise<MssqlModule> {
  if (!isWindowsAuthConnection(connection)) return (await import('mssql')).default;
  if (process.platform !== 'win32')
    throw new Error(
      `Connection "${connection.name}" uses Windows authentication, which is supported only on Windows`
    );
  try {
    const mod = (await import('mssql/msnodesqlv8.js')) as unknown as {
      default?: MssqlModule;
    } & MssqlModule;
    return mod.default ?? mod;
  } catch (error) {
    throw new Error(
      `Connection "${connection.name}" uses Windows authentication, which requires the optional ` +
        `"msnodesqlv8" package and a SQL Server ODBC driver: ${
          error instanceof Error ? error.message : String(error)
        }`
    );
  }
}
