import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "crypto";
import { and, eq, like, or } from "drizzle-orm";
import { db, pool } from "../db";
import { communities } from "../schemas/communities";

const apply = process.argv.includes("--apply");

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

const bucket = env("AWS_IMAGE_BUCKET_NAME");
const cloudFront = env("AWS_CLOUDFRONT_URL");
const prefix = env("NODE_ENV");
const s3 = new S3Client({
  region: env("AWS_IMAGE_BUCKET_REGION"),
  credentials: {
    accessKeyId: env("AWS_ACCESS_KEY"),
    secretAccessKey: env("AWS_SECRET_ACCESS_KEY"),
  },
});

async function upload(dataUri: string) {
  const match = dataUri.match(
    /^data:(image\/(png|jpeg|gif|webp|svg\+xml));base64,(.+)$/s,
  );
  if (!match) throw new Error("Unsupported data URI");
  const [, contentType, subtype, data] = match;
  const isSvg = subtype === "svg+xml";
  const key = `${prefix}/images/${randomUUID()}-${Date.now()}.${isSvg ? "svg" : subtype}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: Buffer.from(data!, "base64"),
      ContentType: contentType,
      // Stops an SVG's scripts running if opened directly; <img> still renders it
      ContentDisposition: isSvg ? "attachment" : undefined,
    }),
  );
  return `${cloudFront}/${key}`;
}

const rows = await db
  .select({
    communityId: communities.communityId,
    icon: communities.icon,
    banner: communities.banner,
  })
  .from(communities)
  .where(
    or(like(communities.icon, "data:%"), like(communities.banner, "data:%")),
  );

console.log(`${rows.length} communities to migrate`);

if (apply && rows.length > 0) {
  const backup = `community-images-backup-${Date.now()}.json`;
  await Bun.write(backup, JSON.stringify(rows));
  console.log(`Original values saved to ${backup}`);
}

for (const row of rows) {
  for (const field of ["icon", "banner"] as const) {
    const value = row[field];
    if (!value?.startsWith("data:")) continue;
    if (!apply) {
      console.log(`Would migrate ${row.communityId} ${field}`);
      continue;
    }
    try {
      const url = await upload(value);
      await db
        .update(communities)
        .set({ [field]: url })
        .where(
          and(
            eq(communities.communityId, row.communityId),
            eq(communities[field], value),
          ),
        );
      console.log(`Migrated ${row.communityId} ${field}`);
    } catch (error) {
      process.exitCode = 1;
      console.error(`Failed ${row.communityId} ${field}`, error);
    }
  }
}

await pool.end();
