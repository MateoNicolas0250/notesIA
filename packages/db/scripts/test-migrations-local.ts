import {
  beginMigrationTransaction,
  listMigrations,
  readMigration,
  withTemporaryDatabase,
} from "./migrations";

const files = listMigrations();

await withTemporaryDatabase(async (testDb) => {
  try {
    await beginMigrationTransaction(testDb);
    for (const file of files) await testDb.query(readMigration(file));
    const check = await testDb.query<{ tables: number }>(
      `select count(*)::integer as tables from information_schema.tables
       where table_schema in ('autenticacion', 'dominio')`,
    );
    if ((check.rows[0]?.tables ?? 0) < 10) throw new Error("Expected tables are missing");
    await testDb.query("COMMIT");
    console.log(`Validated ${files.length} migrations against a fresh local database`);
  } catch (error) {
    await testDb.query("ROLLBACK").catch(() => {});
    throw error;
  }
});
