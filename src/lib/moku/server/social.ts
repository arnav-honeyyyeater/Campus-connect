import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireUser } from "./auth";
import { checkDatabase, db, rpc } from "./db";
import { body, enforceOrigin, fail, json, route } from "./http";
import { multipart, removeImage, saveImage, serveImage } from "./media";
import { profileColumns, profileDto, requireMember } from "./profile";
import { limit } from "./rate-limit";

type IdContext = { params: Promise<{ id: string }> };
type CommentContext = { params: Promise<{ id: string; commentId: string }> };
type PageItem = { id: string; createdAt: string };
const uid = z.uuid();
const time = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().refine((value) => [...value].length <= max, `Use up to ${max} characters.`);
const postText = z.object({ text: text(1_000).optional().default("") });
const cursorParts = z.tuple([time, uid]);

function pagination(request: Request) {
  const search = new URL(request.url).searchParams;
  const requested = search.get("limit") ?? "20";
  const limit = z.coerce.number().int().min(1).max(50).parse(requested);
  const cursor = search.get("cursor");
  if (!cursor) return { limit, cursorArgs: {} };
  if (!/^[A-Za-z0-9_-]{1,180}$/.test(cursor)) fail(400, "INVALID_CURSOR", "This page cursor is invalid.");
  try {
    const [p_before, p_before_id] = cursorParts.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    return { limit, cursorArgs: { p_before, p_before_id } };
  } catch {
    fail(400, "INVALID_CURSOR", "This page cursor is invalid.");
  }
}

function page(rows: PageItem[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last
      ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString("base64url")
      : null,
  };
}

export function readFeed(request: Request) {
  return route(async () => {
    const user = await requireUser();
    await limit(request, "read", user.id);
    const { limit: size, cursorArgs } = pagination(request);
    const rows = await rpc("moku_feed", { p_actor: user.id, p_limit: size + 1, ...cursorArgs });
    return json(page(rows ?? [], size));
  });
}

export function createPost(request: Request) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    const id = randomUUID();
    const withImage = request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data;");
    await limit(request, withImage ? "image" : "write", user.id);
    let content: string;
    let imagePath: string | null = null;
    if (withImage) {
      const fields = await multipart(request);
      content = postText.parse({ text: fields.get("text") ?? undefined }).text;
      const images = fields.getAll("image");
      if (images.length !== 1) fail(400, "INVALID_INPUT", "Choose one image.");
      imagePath = await saveImage(images[0], `posts/${id}`, 1_600);
    } else {
      content = postText.parse(await body(request)).text;
    }
    if (!content && !imagePath) fail(400, "INVALID_INPUT", "Write something or add an image.");
    const { error } = await db().from("posts").insert({
      id, author_id: user.id, body: content || null, image_path: imagePath,
    });
    if (error && imagePath) {
      const match = await db().from("posts").select("id").eq("id", id).maybeSingle();
      if (!match.error && !match.data) await removeImage(imagePath);
    }
    checkDatabase(error);
    return json({ post: await rpc("moku_post", { p_actor: user.id, p_id: id }) }, 201);
  });
}

export function readPost(request: Request, context: IdContext) {
  return route(async () => {
    const user = await requireUser();
    await limit(request, "read", user.id);
    const id = uid.parse((await context.params).id);
    const post = await rpc("moku_post", { p_actor: user.id, p_id: id });
    if (!post) fail(404, "NOT_FOUND", "This post could not be found.");
    return json({ post });
  });
}

export function updatePost(request: Request, context: IdContext) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const id = uid.parse((await context.params).id);
    const input = postText.parse(await body(request));
    let write = db().from("posts").update({ body: input.text || null })
      .eq("id", id).eq("author_id", user.id).eq("kind", "post");
    if (!input.text) write = write.not("image_path", "is", null);
    const { data, error } = await write.select("id").maybeSingle();
    checkDatabase(error);
    if (!data) fail(404, "NOT_FOUND", "This post could not be updated.");
    return json({ post: await rpc("moku_post", { p_actor: user.id, p_id: id }) });
  });
}

export function deletePost(request: Request, context: IdContext) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const id = uid.parse((await context.params).id);
    const { data, error } = await db().from("posts").delete()
      .eq("id", id).eq("author_id", user.id).select("image_path").maybeSingle();
    checkDatabase(error);
    if (!data) fail(404, "NOT_FOUND", "This post could not be found.");
    await removeImage(data.image_path);
    return json({ deleted: true });
  });
}

export function postImage(request: Request, context: IdContext) {
  return route(async () => {
    const user = await requireUser();
    await limit(request, "read", user.id);
    const id = uid.parse((await context.params).id);
    const { data, error } = await db().from("posts").select("image_path").eq("id", id).maybeSingle();
    checkDatabase(error);
    return serveImage(data?.image_path ?? null);
  });
}

function setHeart(request: Request, context: IdContext, hearted: boolean) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const id = uid.parse((await context.params).id);
    return json(await rpc("moku_heart", { p_actor: user.id, p_post: id, p_hearted: hearted }));
  });
}

export const addHeart = (request: Request, context: IdContext) => setHeart(request, context, true);
export const removeHeart = (request: Request, context: IdContext) => setHeart(request, context, false);

export function readComments(request: Request, context: IdContext) {
  return route(async () => {
    const user = await requireUser();
    await limit(request, "read", user.id);
    const id = uid.parse((await context.params).id);
    const { limit: size, cursorArgs } = pagination(request);
    const rows = await rpc("moku_comments", { p_post: id, p_limit: size + 1, ...cursorArgs });
    return json(page(rows ?? [], size));
  });
}

export function createComment(request: Request, context: IdContext) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const id = uid.parse((await context.params).id);
    const input = z.object({ text: text(500).refine(Boolean, "Write a comment.") }).parse(await body(request));
    return json({ comment: await rpc("moku_add_comment", { p_actor: user.id, p_post: id, p_body: input.text }) }, 201);
  });
}

export function deleteComment(request: Request, context: CommentContext) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const { id, commentId } = z.object({ id: uid, commentId: uid }).parse(await context.params);
    const { data, error } = await db().from("post_comments").delete()
      .eq("post_id", id).eq("id", commentId).eq("author_id", user.id).select("id").maybeSingle();
    checkDatabase(error);
    if (!data) fail(404, "NOT_FOUND", "This comment could not be found.");
    return json({ deleted: true });
  });
}

export function discover(request: Request) {
  return route(async () => {
    const user = await requireUser();
    await limit(request, "read", user.id);
    const q = text(64).parse(new URL(request.url).searchParams.get("q") ?? "");
    return json({ items: q.length === 1 ? [] : await rpc("moku_discover", { p_query: q }) });
  });
}

export function readNotes(request: Request) {
  return route(async () => {
    const user = await requireUser();
    await limit(request, "read", user.id);
    return json({ items: await rpc("moku_notes") });
  });
}

export function saveNote(request: Request) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const input = z.object({ text: text(60).nullish() }).parse(await body(request));
    return json({ note: await rpc("moku_save_note", { p_actor: user.id, p_body: input.text || null }) });
  });
}

export function deleteNote(request: Request) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    checkDatabase((await db().from("notes").delete().eq("user_id", user.id)).error);
    return json({ deleted: true });
  });
}

export function avatarImage(request: Request, context: IdContext) {
  return route(async () => {
    const user = await requireUser();
    await limit(request, "read", user.id);
    const id = uid.parse((await context.params).id);
    const { data, error } = await db().from("profiles").select("avatar_path").eq("id", id).maybeSingle();
    checkDatabase(error);
    return serveImage(data?.avatar_path ?? null);
  });
}

async function replaceAvatar(userId: string, path: string | null) {
  const current = await db().from("profiles").select("avatar_path").eq("id", userId).maybeSingle();
  if (current.error || !current.data) {
    await removeImage(path);
    checkDatabase(current.error);
    fail(403, "PROFILE_REQUIRED", "Set up your profile to continue.");
  }
  const previous = current.data.avatar_path;
  let operation = db().from("profiles").update({ avatar_path: path, updated_at: new Date().toISOString() }).eq("id", userId);
  operation = previous ? operation.eq("avatar_path", previous) : operation.is("avatar_path", null);
  const { data, error } = await operation.select(profileColumns).maybeSingle();
  if (error && path) {
    const actual = await db().from("profiles").select("avatar_path").eq("id", userId).maybeSingle();
    if (!actual.error && actual.data?.avatar_path !== path) await removeImage(path);
  }
  checkDatabase(error);
  if (!data) {
    await removeImage(path);
    fail(409, "AVATAR_CHANGED", "The avatar changed in another tab. Try again.");
  }
  await removeImage(previous);
  return json({ profile: profileDto(data) });
}

export function createAvatar(request: Request) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "image", user.id);
    const fields = await multipart(request);
    const images = fields.getAll("image");
    if (images.length !== 1) fail(400, "INVALID_INPUT", "Choose one image.");
    const path = await saveImage(images[0], `avatars/${user.id}`, 512);
    return replaceAvatar(user.id, path);
  });
}

export function deleteAvatar(request: Request) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    return replaceAvatar(user.id, null);
  });
}
