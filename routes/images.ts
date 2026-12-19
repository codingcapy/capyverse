import {
  S3Client,
  PutObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} from "@aws-sdk/client-s3";
import { randomUUID } from "crypto";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import z from "zod";
import { db } from "../db";
import { images as imagesTable } from "../schemas/images";
import { mightFail } from "might-fail";
import { and, eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { createInsertSchema } from "drizzle-zod";
import { assertCanViewPost, optionalUser, requireUser } from "./posts";
import { posts as postsTable } from "../schemas/posts";

const s3Client = new S3Client({
  region: process.env.AWS_IMAGE_BUCKET_REGION!,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

const ALLOWED_FILE_TYPES = ["jpeg", "jpg", "png", "gif", "webp"];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const COMMUNITY_MAX_FILE_SIZE = 2 * 1024 * 1024; // 2MB

type UploadResponse =
  | {
      success: true;
      cloudFrontUrl: string;
    }
  | {
      success: false;
      error: string;
    };

const deleteImageSchema = z.object({
  imageId: z.number(),
});

export const imagesRouter = new Hono()
  .post(
    "/upload",
    zValidator(
      "form",
      z.object({
        postId: z.string().optional(),
        file: z.instanceof(File),
      }),
    ),
    async (c) => {
      const decodedUser = requireUser(c);
      const userId = decodedUser.id;
      const { file } = c.req.valid("form");

      const { result: imagesQueryResult, error: imagesQueryError } =
        await mightFail(
          db
            .select()
            .from(imagesTable)
            .where(
              and(
                eq(imagesTable.userId, userId),
                eq(imagesTable.posted, false),
              ),
            ),
        );
      if (imagesQueryError) {
        throw new HTTPException(500, {
          message: "Error occurred when fetching images",
          cause: imagesQueryError,
        });
      }
      if (imagesQueryResult.length >= 5)
        return c.json(
          { message: "Exceeds maximum image upload limit of 5" },
          409,
        );
      try {
        const fileType = file.type;
        const extension = fileType.split("/")[1] || "";
        if (!ALLOWED_FILE_TYPES.includes(extension)) {
          return c.json<UploadResponse>(
            {
              success: false,
              error: "Invalid file type",
            },
            400,
          );
        }
        // Validate file size
        if (file.size > MAX_FILE_SIZE) {
          return c.json<UploadResponse>(
            {
              success: false,
              error: "File too large",
            },
            400,
          );
        }
        const timestamp = Date.now();
        const env = process.env.NODE_ENV || "dev";
        const key = `${env}/images/${randomUUID()}-${timestamp}.${extension}`;
        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        // Upload to S3
        const putObjectCommand = new PutObjectCommand({
          Bucket: process.env.AWS_IMAGE_BUCKET_NAME!,
          Key: key,
          Body: buffer,
          ContentType: fileType,
        });
        await s3Client.send(putObjectCommand);
        // "Generate" CloudFront URL
        const cloudFrontUrl = `${process.env.AWS_CLOUDFRONT_URL}/${key}`;
        // Update the shape with the CloudFront URL
        await db.insert(imagesTable).values({
          imageUrl: cloudFrontUrl,
          userId: userId,
          postId: null,
        });
        return c.json<UploadResponse>({
          success: true,
          cloudFrontUrl,
        });
      } catch (error) {
        console.error("Error uploading file:", error);
        return c.json<UploadResponse>(
          {
            success: false,
            error: "Failed to upload file",
          },
          500,
        );
      }
    },
  )
  .post(
    "/community-upload",
    zValidator("form", z.object({ file: z.instanceof(File) })),
    async (c) => {
      requireUser(c);
      const { file } = c.req.valid("form");
      const extension = file.type.split("/")[1] || "";
      if (
        !file.type.startsWith("image/") ||
        !ALLOWED_FILE_TYPES.includes(extension)
      ) {
        return c.json<UploadResponse>(
          { success: false, error: "Invalid file type" },
          400,
        );
      }
      if (file.size > COMMUNITY_MAX_FILE_SIZE) {
        return c.json<UploadResponse>(
          { success: false, error: "File too large" },
          400,
        );
      }
      try {
        const env = process.env.NODE_ENV || "dev";
        const key = `${env}/images/${randomUUID()}-${Date.now()}.${extension}`;
        await s3Client.send(
          new PutObjectCommand({
            Bucket: process.env.AWS_IMAGE_BUCKET_NAME!,
            Key: key,
            Body: Buffer.from(await file.arrayBuffer()),
            ContentType: file.type,
          }),
        );
        return c.json<UploadResponse>({
          success: true,
          cloudFrontUrl: `${process.env.AWS_CLOUDFRONT_URL}/${key}`,
        });
      } catch (error) {
        console.error("Error uploading community image:", error);
        return c.json<UploadResponse>(
          { success: false, error: "Failed to upload file" },
          500,
        );
      }
    },
  )
  .get("/:postId", async (c) => {
    const postId = Number(c.req.param("postId"));
    if (!Number.isInteger(postId)) {
      return c.json({ error: "postId must be a number." }, 400);
    }
    await assertCanViewPost(postId, optionalUser(c)?.id);
    const { result: imagesQueryResult, error: imagesQueryError } =
      await mightFail(
        db
          .select()
          .from(imagesTable)
          .where(
            and(eq(imagesTable.postId, postId), eq(imagesTable.posted, true)),
          ),
      );
    if (imagesQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching images",
        cause: imagesQueryError,
      });
    }
    return c.json({ images: imagesQueryResult });
  })
  .get("/user/:userId", async (c) => {
    const decodedUser = requireUser(c);
    const userId = c.req.param("userId");
    if (decodedUser.id !== userId) {
      throw new HTTPException(403, { message: "Forbidden" });
    }
    const { result: imagesQueryResult, error: imagesQueryError } =
      await mightFail(
        db
          .select()
          .from(imagesTable)
          .where(
            and(eq(imagesTable.userId, userId), eq(imagesTable.posted, false)),
          ),
      );
    if (imagesQueryError) {
      throw new HTTPException(500, {
        message: "Error occurred when fetching images",
        cause: imagesQueryError,
      });
    }
    return c.json({ images: imagesQueryResult });
  })
  .post("/delete", zValidator("json", deleteImageSchema), async (c) => {
    const decodedUser = requireUser(c);
    const deleteValues = c.req.valid("json");
    const { error: imageDeleteError, result: imageDeleteResult } =
      await mightFail(
        db
          .delete(imagesTable)
          .where(
            and(
              eq(imagesTable.imageId, Number(deleteValues.imageId)),
              eq(imagesTable.userId, decodedUser.id),
            ),
          )
          .returning(),
      );
    if (imageDeleteError) {
      console.log("Error while deleting image");
      throw new HTTPException(500, {
        message: "Error while deleting image",
        cause: imageDeleteError,
      });
    }
    if (!imageDeleteResult[0]) {
      throw new HTTPException(404, { message: "Image not found" });
    }
    void deleteImageFromS3(imageDeleteResult[0].imageUrl);
    return c.json({ newImage: imageDeleteResult[0] }, 200);
  })
  .post(
    "/update",
    zValidator(
      "json",
      createInsertSchema(imagesTable).omit({
        userId: true,
        imageUrl: true,
        posted: true,
        createdAt: true,
      }),
    ),
    async (c) => {
      const decodedUser = requireUser(c);
      const updateValues = c.req.valid("json");
      if (updateValues.postId != null) {
        const [owned] = await db
          .select({ postId: postsTable.postId })
          .from(postsTable)
          .where(
            and(
              eq(postsTable.postId, updateValues.postId),
              eq(postsTable.userId, decodedUser.id),
            ),
          )
          .limit(1);
        if (!owned) {
          throw new HTTPException(404, { message: "Post not found" });
        }
      }
      const { error: imageUpdateError, result: imageUpdateResult } =
        await mightFail(
          db
            .update(imagesTable)
            .set({ postId: updateValues.postId, posted: true })
            .where(
              and(
                eq(imagesTable.imageId, Number(updateValues.imageId)),
                eq(imagesTable.userId, decodedUser.id),
              ),
            )
            .returning(),
        );
      if (imageUpdateError) {
        console.log("Error while updating image");
        throw new HTTPException(500, {
          message: "Error while updating image",
          cause: imageUpdateError,
        });
      }
      if (!imageUpdateResult[0]) {
        throw new HTTPException(404, { message: "Image not found" });
      }
      return c.json({ newImage: imageUpdateResult[0] }, 200);
    },
  );

export async function deleteImageFromS3(imageUrl: string) {
  if (!imageUrl) return;
  const cloudFrontBase = process.env.AWS_CLOUDFRONT_URL!;
  const key = imageUrl.replace(`${cloudFrontBase}/`, ""); // remove base URL
  const deleteCommand = new DeleteObjectsCommand({
    Bucket: process.env.AWS_IMAGE_BUCKET_NAME!,
    Delete: {
      Objects: [{ Key: key }],
    },
  });
  try {
    await s3Client.send(deleteCommand);
    console.log(`Deleted image from S3: ${key}`);
  } catch (err) {
    console.error("Failed to delete image from S3", err);
  }
}
