import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_WINDOWS_AUTH_ODBC_DRIVER,
  isWindowsAuthConnection,
  mssqlRequest,
  mssqlTransaction,
  registerMssqlDriver,
  windowsAuthOdbcDriver,
} from '../src/auth/mssql-driver.js';
import type { DatabaseConnection } from '../src/types.js';

const base = (properties: Record<string, unknown> = {}): DatabaseConnection => ({
  id: 'sql-server',
  name: 'SQL Server',
  driver: 'mssql',
  url: '',
  host: 'database.example.invalid',
  database: 'reports',
  properties: properties as Record<string, string>,
});

describe('SQL Server Windows authentication detection', () => {
  it('recognizes the DBeaver Windows authentication model', () => {
    expect(isWindowsAuthConnection(base({ 'auth-model': 'sqlserver_windows' }))).toBe(true);
    expect(isWindowsAuthConnection(base({ 'auth-model': 'SQLSERVER_WINDOWS' }))).toBe(true);
  });

  it('recognizes integrated security driver properties', () => {
    expect(isWindowsAuthConnection(base({ properties: { integratedSecurity: 'true' } }))).toBe(
      true
    );
    expect(isWindowsAuthConnection(base({ Trusted_Connection: 'yes' }))).toBe(true);
    expect(isWindowsAuthConnection(base({ trustedConnection: 'SSPI' }))).toBe(true);
  });

  it('keeps SQL logins and other models on password authentication', () => {
    expect(isWindowsAuthConnection(base())).toBe(false);
    expect(isWindowsAuthConnection(base({ 'auth-model': 'sqlserver_database' }))).toBe(false);
    expect(isWindowsAuthConnection(base({ integratedSecurity: 'false' }))).toBe(false);
  });

  it('chooses the ODBC driver from the connection, then the environment, then the default', () => {
    const previous = process.env.OMNISQL_MSSQL_ODBC_DRIVER;
    try {
      delete process.env.OMNISQL_MSSQL_ODBC_DRIVER;
      expect(windowsAuthOdbcDriver(base())).toBe(DEFAULT_WINDOWS_AUTH_ODBC_DRIVER);
      process.env.OMNISQL_MSSQL_ODBC_DRIVER = 'ODBC Driver 18 for SQL Server';
      expect(windowsAuthOdbcDriver(base())).toBe('ODBC Driver 18 for SQL Server');
      expect(windowsAuthOdbcDriver(base({ odbcDriver: 'SQL Server' }))).toBe('SQL Server');
    } finally {
      if (previous === undefined) delete process.env.OMNISQL_MSSQL_ODBC_DRIVER;
      else process.env.OMNISQL_MSSQL_ODBC_DRIVER = previous;
    }
  });
});

describe('SQL Server driver ownership', () => {
  // Two builds alive at once, as with SQL-login and Windows-auth pools in one process.
  const build = (name: string) => {
    class Request {
      readonly build = name;
      constructor(readonly parent: unknown) {}
    }
    class Transaction {
      readonly build = name;
      constructor(readonly parent: unknown) {}
    }
    return { Request, Transaction } as unknown as typeof import('mssql');
  };
  const tedious = build('tedious');
  const odbc = build('msnodesqlv8');

  it('creates requests and transactions from the build that owns the pool', () => {
    const sqlLoginPool = {} as import('mssql').ConnectionPool;
    const windowsPool = {} as import('mssql').ConnectionPool;
    registerMssqlDriver(sqlLoginPool, tedious);
    registerMssqlDriver(windowsPool, odbc);

    expect(mssqlRequest(sqlLoginPool)).toMatchObject({ build: 'tedious', parent: sqlLoginPool });
    expect(mssqlRequest(windowsPool)).toMatchObject({ build: 'msnodesqlv8', parent: windowsPool });

    const transaction = mssqlTransaction(windowsPool);
    expect(transaction).toMatchObject({ build: 'msnodesqlv8', parent: windowsPool });
    expect(mssqlRequest(transaction)).toMatchObject({ build: 'msnodesqlv8', parent: transaction });
  });

  it('refuses pools that were never registered', () => {
    expect(() => mssqlRequest({} as import('mssql').ConnectionPool)).toThrow(
      'no registered driver'
    );
  });
});
