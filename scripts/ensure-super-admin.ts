import bcrypt from "bcryptjs";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { Client } from "pg";

dotenv.config({ path: ".env.local" });

const ENV_FILE = path.join(process.cwd(), ".env.local");

function upsertEnvVar(key: string, value: string): void {
  let content = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8") : "";
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(content)) {
    content = content.replace(re, `${key}=${value}`);
  } else {
    if (content.length > 0 && !content.endsWith("\n")) content += "\n";
    content += `${key}=${value}\n`;
  }
  fs.writeFileSync(ENV_FILE, content, "utf8");
}

function generateStrongPassword(length = 20): string {
  const alphabet =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

async function main() {
  const forceReset = process.argv.includes("--reset");
  let username = (process.env.SUPER_ADMIN_USERNAME || "superadmin").trim().toLowerCase();
  let password = (process.env.SUPER_ADMIN_PASSWORD || "").trim();

  if (!username) username = "superadmin";

  let generated = false;
  if (!password || forceReset) {
    password = generateStrongPassword(20);
    upsertEnvVar("SUPER_ADMIN_USERNAME", username);
    upsertEnvVar("SUPER_ADMIN_PASSWORD", password);
    generated = true;
  } else if (!process.env.SUPER_ADMIN_USERNAME) {
    upsertEnvVar("SUPER_ADMIN_USERNAME", username);
  }

  const hash = await bcrypt.hash(password, 12);
  const db = new Client({
    connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  });
  await db.connect();

  try {
    const existing = await db.query<{ id: string; email: string }>(
      `SELECT id, email FROM botbuddy_users
       WHERE role = 'super_admin' OR email = 'workspace@botbuddy.local'
       ORDER BY (email = 'workspace@botbuddy.local') DESC, created_at ASC
       LIMIT 1`
    );

    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      await db.query(
        `UPDATE botbuddy_users
         SET role = 'super_admin',
             username = $1,
             password_hash = $2,
             full_name = 'Super Admin',
             is_active = TRUE,
             updated_at = NOW()
         WHERE id = $3`,
        [username, hash, row.id]
      );
      if (forceReset) {
        await db.query(
          "UPDATE botbuddy_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL",
          [row.id]
        );
      }
      console.log(
        `Super Admin account updated (id=${row.id}, email=${row.email}, username=${username}, newPasswordGenerated=${generated}).`
      );
    } else {
      const ins = await db.query<{ id: string }>(
        `INSERT INTO botbuddy_users (email, username, password_hash, full_name, role, is_active, preferred_language, preferred_theme)
         VALUES ('workspace@botbuddy.local', $1, $2, 'Super Admin', 'super_admin', TRUE, 'en', 'dark')
         RETURNING id`,
        [username, hash]
      );
      console.log(
        `Super Admin account created (id=${ins.rows[0].id}, username=${username}, newPasswordGenerated=${generated}).`
      );
    }
    console.log("Credentials are stored safely in .env.local (SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD) — NOT printed here.");
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error("Failed ensuring Super Admin:", err instanceof Error ? err.message : err);
  process.exit(1);
});
