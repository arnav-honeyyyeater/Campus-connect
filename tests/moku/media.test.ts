import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  multipart,
  removeImage,
  saveImage,
  serveImage,
} from "@/lib/moku/server/media";
import { createMockDb, makeRequest } from "./helpers";

let mockDb = createMockDb();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/moku/server/db", () => ({
  db: () => mockDb.client,
}));

describe("media server (real sharp)", () => {
  let pngBuf: Buffer;
  let jpegBuf: Buffer;
  let webpBuf: Buffer;
  let largePngBuf: Buffer;
  let gifBuf: Buffer;
  let animatedWebpBuf: Buffer;

  beforeAll(async () => {
    vi.stubGlobal("Blob", NodeBlob);
    vi.stubGlobal("File", NodeFile);
    pngBuf = await sharp({
      create: {
        width: 8,
        height: 6,
        channels: 3,
        background: { r: 40, g: 90, b: 60 },
      },
    })
      .png()
      .toBuffer();

    jpegBuf = await sharp({
      create: {
        width: 8,
        height: 6,
        channels: 3,
        background: { r: 120, g: 80, b: 50 },
      },
    })
      .jpeg()
      .toBuffer();

    webpBuf = await sharp({
      create: {
        width: 8,
        height: 6,
        channels: 3,
        background: { r: 20, g: 40, b: 80 },
      },
    })
      .webp()
      .toBuffer();

    largePngBuf = await sharp({
      create: {
        width: 80,
        height: 40,
        channels: 3,
        background: { r: 70, g: 110, b: 90 },
      },
    })
      .png()
      .toBuffer();

    gifBuf = await sharp({
      create: {
        width: 4,
        height: 4,
        channels: 3,
        background: { r: 0, g: 200, b: 0 },
      },
    })
      .gif()
      .toBuffer();

    // Two 2x2 RGB frames joined into a 2-page animated WebP
    const frame1 = await sharp({
      create: {
        width: 2,
        height: 2,
        channels: 3,
        background: { r: 255, g: 0, b: 0 },
      },
    })
      .webp()
      .toBuffer();
    const frame2 = await sharp({
      create: {
        width: 2,
        height: 2,
        channels: 3,
        background: { r: 0, g: 0, b: 255 },
      },
    })
      .webp()
      .toBuffer();
    animatedWebpBuf = await sharp([frame1, frame2], {
      join: { animated: true },
    })
      .webp()
      .toBuffer();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockDb = createMockDb();
  });

  describe("saveImage", () => {
    it("re-encodes valid PNG, JPEG, and still WebP into WebP and uploads to moku-media", async () => {
      for (const [buf, type] of [
        [pngBuf, "image/png"],
        [jpegBuf, "image/jpeg"],
        [webpBuf, "image/webp"],
      ] as const) {
        const file = new File([Uint8Array.from(buf)], "photo", { type });
        const path = await saveImage(file, "posts/post-1", 512);
        expect(path).toMatch(/^posts\/post-1\/[0-9a-f-]+\.webp$/);
      }

      expect(mockDb.bucket.upload).toHaveBeenCalledTimes(3);
      for (const call of mockDb.bucket.upload.mock.calls as unknown[][]) {
        const uploadedBuffer = call[1] as Buffer;
        const opts = call[2] as { contentType: string; upsert: boolean };
        expect(opts).toEqual({ contentType: "image/webp", upsert: false });
        const meta = await sharp(uploadedBuffer).metadata();
        expect(meta.format).toBe("webp");
        expect(meta.width).toBe(8);
        expect(meta.height).toBe(6);
      }
    });

    it("resizes oversized dimensions inside max size without enlarging smaller images", async () => {
      const file = new File([Uint8Array.from(largePngBuf)], "large.png", {
        type: "image/png",
      });
      await saveImage(file, "avatars/user-1", 32);
      const uploadedBuffer = (mockDb.bucket.upload.mock.calls[0] as unknown[])[1] as Buffer;
      const meta = await sharp(uploadedBuffer).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.width).toBe(32);
      expect(meta.height).toBe(16);
    });

    it("rejects non-Blob, empty Blob, >3MB Blob, corrupt bytes, GIF, and animated WebP", async () => {
      await expect(saveImage("not-a-blob", "posts/1", 512)).rejects.toMatchObject({
        status: 400,
        code: "INVALID_IMAGE",
      });

      await expect(
        saveImage(new File([], "empty.png"), "posts/1", 512),
      ).rejects.toMatchObject({
        status: 400,
        code: "INVALID_IMAGE",
      });

      const oversized = {
        size: 3_000_001,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
      Object.setPrototypeOf(oversized, NodeBlob.prototype);
      await expect(
        saveImage(oversized as unknown as File, "posts/1", 512),
      ).rejects.toMatchObject({
        status: 413,
        code: "IMAGE_TOO_LARGE",
      });

      await expect(
        saveImage(
          new File([Buffer.from("not an image at all")], "bad.png", {
            type: "image/png",
          }),
          "posts/1",
          512,
        ),
      ).rejects.toMatchObject({
        status: 400,
        code: "INVALID_IMAGE",
      });

      await expect(
        saveImage(
          new File([Uint8Array.from(gifBuf)], "anim.gif", { type: "image/gif" }),
          "posts/1",
          512,
        ),
      ).rejects.toMatchObject({
        status: 415,
        code: "INVALID_IMAGE",
      });

      await expect(
        saveImage(
          new File([Uint8Array.from(animatedWebpBuf)], "anim.webp", {
            type: "image/webp",
          }),
          "posts/1",
          512,
        ),
      ).rejects.toMatchObject({
        status: 415,
        code: "INVALID_IMAGE",
      });
    });

    it("returns 503 MEDIA_UNAVAILABLE when storage upload fails", async () => {
      mockDb.bucket.upload.mockResolvedValueOnce({
        data: null,
        error: { message: "bucket down" },
      });
      await expect(
        saveImage(
          new File([Uint8Array.from(pngBuf)], "pic.png", { type: "image/png" }),
          "posts/1",
          512,
        ),
      ).rejects.toMatchObject({
        status: 503,
        code: "MEDIA_UNAVAILABLE",
      });
    });
  });

  describe("multipart", () => {
    it("rejects non-multipart requests and oversized multipart bodies", async () => {
      await expect(
        multipart(makeRequest("/api/feed", { json: { text: "hi" } })),
      ).rejects.toMatchObject({
        status: 415,
        code: "UNSUPPORTED_CONTENT_TYPE",
      });

      await expect(
        multipart(
          makeRequest("/api/feed", {
            method: "POST",
            headers: {
              "content-type": "multipart/form-data; boundary=abc",
              "content-length": String(3_016_385),
            },
            body: "x",
          }),
        ),
      ).rejects.toMatchObject({
        status: 413,
        code: "IMAGE_TOO_LARGE",
      });
    });

    it("rejects malformed multipart bodies and parses valid multipart form data", async () => {
      await expect(
        multipart(
          makeRequest("/api/feed", {
            method: "POST",
            headers: {
              "content-type": "multipart/form-data; boundary=missing-end",
            },
            body: "not-valid-multipart",
          }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        code: "INVALID_INPUT",
      });

      const boundary = "moku-boundary";
      const payload = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\nStudy note\r\n` +
            `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="pic.png"\r\nContent-Type: image/png\r\n\r\n`,
        ),
        pngBuf,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const form = await multipart(
        makeRequest("/api/feed", {
          method: "POST",
          headers: {
            "content-type": `multipart/form-data; boundary=${boundary}`,
          },
          body: Uint8Array.from(payload),
        }),
      );
      expect(form.get("text")).toBe("Study note");
      expect(form.getAll("image")).toHaveLength(1);
    });
  });

  describe("serveImage and removeImage", () => {
    it("returns 404 NOT_FOUND for null path or storage download error", async () => {
      await expect(serveImage(null)).rejects.toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });

      mockDb.bucket.download.mockResolvedValueOnce({
        data: null,
        error: { message: "not found" },
      });
      await expect(serveImage("posts/1/a.webp")).rejects.toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });
    });

    it("serves WebP image with strict security headers", async () => {
      mockDb.bucket.download.mockResolvedValueOnce({
        data: new Blob([Uint8Array.from(webpBuf)], { type: "image/webp" }),
        error: null,
      });
      const res = await serveImage("posts/1/a.webp");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("image/webp");
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(res.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    });

    it("no-ops removeImage(null) and logs without throwing when remove fails", async () => {
      await removeImage(null);
      expect(mockDb.bucket.remove).not.toHaveBeenCalled();

      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      mockDb.bucket.remove.mockResolvedValueOnce({
        data: null,
        error: { message: "storage error" },
      });
      await expect(removeImage("posts/1/a.webp")).resolves.toBeUndefined();
      expect(mockDb.bucket.remove).toHaveBeenCalledWith(["posts/1/a.webp"]);
      spy.mockRestore();
    });
  });
});
