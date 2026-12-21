import { createHash, createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { open, readFile, rename, rm, stat, mkdir, readdir, type FileHandle } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import pg from "pg";
import { collectSnapshot, snapshot } from "./verify-restore";

const { Client } = pg;
const magic = Buffer.from("PASALHO1");
const keyPath = process.env.BACKUP_KEY_FILE;

async function writeAll(file: FileHandle, bytes: Buffer) {
  let offset = 0;
  while (offset < bytes.length) {
    const result = await file.write(bytes, offset, bytes.length - offset);
    if (!result.bytesWritten) throw new Error("Backup archive write stopped");
    offset += result.bytesWritten;
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function loadKey() {
  if (!keyPath) throw new Error("BACKUP_KEY_FILE is required");
  const info = await stat(keyPath);
  if (!info.isFile() || info.size !== 32) throw new Error("Backup key file must contain exactly 32 random bytes");
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) throw new Error("Backup key file must be owner-only (0600)");
  return readFile(keyPath);
}

function pgEnv(url: string) {
  const parsed = new URL(url);
  if (!["postgresql:", "postgres:"].includes(parsed.protocol) || !parsed.pathname.slice(1)) throw new Error("A PostgreSQL database URL is required");
  return { ...process.env, PGHOST: parsed.hostname, PGPORT: parsed.port || "5432", PGUSER: decodeURIComponent(parsed.username), PGPASSWORD: decodeURIComponent(parsed.password), PGDATABASE: decodeURIComponent(parsed.pathname.slice(1)), PGSSLMODE: parsed.searchParams.get("sslmode") || process.env.PGSSLMODE };
}

function command(program: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(program, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4096); });
  const done = new Promise<void>((ok, fail) => {
    child.once("error", fail);
    child.once("close", (code) => code === 0 ? ok() : fail(new Error(`${program} exited ${code}: ${stderr.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")}`)));
  });
  return { child, done };
}

async function backup() {
  const url = required("DATABASE_URL");
  const key = await loadKey();
  const dir = resolve(process.env.BACKUP_DIR || "./backups");
  const retention = Number(process.env.BACKUP_RETENTION_COUNT || "14");
  if (!Number.isSafeInteger(retention) || retention < 1 || retention > 3650) throw new Error("BACKUP_RETENTION_COUNT must be 1..3650");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32" && ((await stat(dir)).mode & 0o077) !== 0) {
    throw new Error("Backup directory must be owner-only (0700)");
  }
  const name = `pasalho-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.pbackup`;
  const archive = join(dir, name);
  const temp = `${archive}.part`;
  const client = new Client({ connectionString: url });
  const started = performance.now();
  await client.connect();
  let file;
  let dump;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const exported = await client.query("SELECT pg_export_snapshot() AS id, clock_timestamp() AS captured_at");
    const source = await collectSnapshot(client);
    file = await open(temp, "wx", 0o600);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const checksum = createHash("sha256");
    const header = Buffer.concat([magic, nonce]);
    await writeAll(file, header); checksum.update(header);
    dump = command("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", `--snapshot=${exported.rows[0].id}`], pgEnv(url));
    for await (const chunk of dump.child.stdout) {
      const encrypted = cipher.update(chunk as Buffer);
      await writeAll(file, encrypted); checksum.update(encrypted);
    }
    await dump.done;
    const final = cipher.final();
    const tag = cipher.getAuthTag();
    await writeAll(file, final); await writeAll(file, tag);
    checksum.update(final); checksum.update(tag);
    await file.sync(); await file.close(); file = undefined;
    await client.query("COMMIT");
    const fields = { format: 1, archive: name, capturedAt: exported.rows[0].captured_at.toISOString(), sha256: checksum.digest("hex"), source, tablesVerified: Object.keys(source.counts).length };
    const mac = createHmac("sha256", key).update(JSON.stringify(fields)).digest("hex");
    const manifestTemp = `${archive}.json.part`;
    const manifest = await open(manifestTemp, "wx", 0o600);
    try { await manifest.writeFile(JSON.stringify({ ...fields, mac }, null, 2)); await manifest.sync(); } finally { await manifest.close(); }
    await rename(temp, archive);
    await rename(manifestTemp, `${archive}.json`);
    const candidates = (await readdir(dir)).filter((entry) => /^pasalho-.*\.pbackup$/.test(entry) && entry !== name).sort().reverse();
    const complete: string[] = [];
    for (const old of candidates) if (await stat(`${join(dir, old)}.json`).catch(() => null)) complete.push(old);
    for (const old of complete.slice(retention - 1)) {
      const path = join(dir, old);
      await rm(path); await rm(`${path}.json`);
    }
    console.log(JSON.stringify({ status: "verified-encrypted-backup", archive, tablesVerified: Object.keys(source.counts).length, durationMs: Math.round(performance.now() - started), capturedAt: fields.capturedAt, sha256: fields.sha256 }));
  } catch (error) {
    dump?.child.kill();
    await client.query("ROLLBACK").catch(() => {});
    await file?.close().catch(() => {});
    await rm(temp, { force: true });
    await rm(`${archive}.json.part`, { force: true });
    if (!(await stat(`${archive}.json`).catch(() => null))) await rm(archive, { force: true });
    throw error;
  } finally { await client.end(); }
}

async function restore(archiveArg: string) {
  const archive = resolve(archiveArg);
  const target = required("RESTORE_DATABASE_URL");
  const targetName = decodeURIComponent(new URL(target).pathname.slice(1));
  if (process.env.APP_ENV === "production" || process.env.RESTORE_ISOLATED_DATABASE_NAME !== targetName) {
    throw new Error("Restore requires a named isolated database and non-production APP_ENV");
  }
  if (target === process.env.DATABASE_URL || target === process.env.SOURCE_DATABASE_URL) throw new Error("Restore target must differ from source");
  const key = await loadKey();
  const manifest = JSON.parse(await readFile(`${archive}.json`, "utf8"));
  if (manifest.archive !== basename(archive) || manifest.format !== 1) throw new Error("Invalid backup manifest");
  const { mac, ...fields } = manifest;
  const expected = createHmac("sha256", key).update(JSON.stringify(fields)).digest();
  const actual = Buffer.from(mac || "", "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Incorrect backup key or modified manifest");
  const input = await open(archive, "r");
  const started = performance.now();
  try {
    const size = (await input.stat()).size;
    if (size < magic.length + 12 + 16) throw new Error("Truncated backup archive");
    const head = Buffer.alloc(20); const tag = Buffer.alloc(16);
    await input.read(head, 0, 20, 0); await input.read(tag, 0, 16, size - 16);
    if (!head.subarray(0, 8).equals(magic)) throw new Error("Invalid backup archive format");
    const checksum = createHash("sha256");
    for await (const chunk of input.createReadStream({ start: 0, end: size - 1, autoClose: false })) checksum.update(chunk);
    if (checksum.digest("hex") !== fields.sha256) throw new Error("Backup checksum mismatch");
    const client = new Client({ connectionString: target });
    await client.connect();
    try {
      const objects = await client.query("SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','v','m','S')");
      if (objects.rows[0].n !== 0) throw new Error("Restore requires an empty isolated database");
    } finally { await client.end(); }
    const decipher = createDecipheriv("aes-256-gcm", key, head.subarray(8));
    decipher.setAuthTag(tag);
    const restoreProcess = command("pg_restore", ["--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges", "--dbname", targetName], pgEnv(target));
    try {
      for await (const chunk of input.createReadStream({ start: 20, end: size - 17, autoClose: false })) {
        const plain = decipher.update(chunk);
        if (!restoreProcess.child.stdin.write(plain)) await new Promise((ok) => restoreProcess.child.stdin.once("drain", ok));
      }
      const final = decipher.final();
      restoreProcess.child.stdin.end(final);
      await restoreProcess.done;
    } catch (error) { restoreProcess.child.stdin.destroy(); restoreProcess.child.kill(); throw error; }
    const restored = await snapshot(target);
    if (JSON.stringify(restored) !== JSON.stringify(fields.source)) throw new Error("Restored financial evidence does not match backup snapshot");
    console.log(JSON.stringify({ status: "verified-isolated-restore", archive, tablesVerified: Object.keys(restored.counts).length, durationMs: Math.round(performance.now() - started), capturedAt: fields.capturedAt }));
  } finally { await input.close(); }
}

const operation = process.argv[2];
if (operation === "backup") await backup();
else if (operation === "restore" && process.argv[3]) await restore(process.argv[3]);
else throw new Error("Usage: db-recovery.ts backup | restore <archive.pbackup>");
