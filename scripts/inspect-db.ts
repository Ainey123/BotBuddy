import dotenv from "dotenv";
import { Client } from "pg";

dotenv.config({ path: ".env.local" });

async function inspect() {
  const pooledUrl = process.env.DATABASE_URL;
  const directUrl = process.env.DATABASE_URL_UNPOOLED || pooledUrl;

  if (!pooledUrl) {
    console.error("DATABASE_URL is missing in .env.local");
    process.exit(1);
  }

  // Test pooled connection
  const pooledClient = new Client({ connectionString: pooledUrl });
  await pooledClient.connect();
  const ver = await pooledClient.query("SELECT version(), current_database(), current_schema()");
  console.log("Pooled connection OK:", {
    database: ver.rows[0].current_database,
    schema: ver.rows[0].current_schema,
    pgVersion: String(ver.rows[0].version).split(",")[0],
  });
  await pooledClient.end();

  // Inspect schema & extensions on direct connection
  const directClient = new Client({ connectionString: directUrl });
  await directClient.connect();
  console.log("Direct/unpooled connection OK.");

  const schemas = await directClient.query(`
    SELECT schema_name
    FROM information_schema.schemata
    WHERE schema_name NOT LIKE 'pg_%' AND schema_name <> 'information_schema'
    ORDER BY schema_name
  `);
  console.log("Existing schemas:", schemas.rows.map((r) => r.schema_name));

  const tables = await directClient.query(`
    SELECT table_schema, table_name, table_type
    FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY table_schema, table_name
  `);
  console.log("Existing tables (" + tables.rows.length + "):");
  for (const t of tables.rows) {
    let count = "?";
    if (t.table_type === "BASE TABLE") {
      try {
        const c = await directClient.query(
          `SELECT count(*)::text AS n FROM "${t.table_schema}"."${t.table_name}"`
        );
        count = c.rows[0].n;
      } catch {
        count = "err";
      }
    }
    console.log(`  - ${t.table_schema}.${t.table_name} (${t.table_type}, rows=${count})`);
  }

  const installedExt = await directClient.query(`
    SELECT extname, extversion FROM pg_extension ORDER BY extname
  `);
  console.log("Installed extensions:", installedExt.rows);

  const vectorAvail = await directClient.query(`
    SELECT name, default_version, installed_version
    FROM pg_available_extensions
    WHERE name IN ('vector', 'pg_trgm', 'pgcrypto', 'uuid-ossp')
    ORDER BY name
  `);
  console.log("Available key extensions:", vectorAvail.rows);

  await directClient.end();
}

inspect().catch((err) => {
  console.error("Database inspection failed:", err.message);
  process.exit(1);
});
