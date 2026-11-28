import "server-only";

import { z } from "zod";
import { rpc } from "./db";
import { body, enforceOrigin, fail, json, route } from "./http";
import { requireMember } from "./profile";
import { limit } from "./rate-limit";

const action = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
    mode: z.enum(["25/5", "50/10"]),
    topic: z.string().trim().max(80).nullish(),
    requestId: z.uuid(),
  }),
  z.object({
    action: z.enum(["pause", "resume", "end"]),
    sessionId: z.uuid(),
    revision: z.number().int().positive().max(2_147_483_647),
  }),
]);

export function readStudy(request: Request) {
  return route(async () => {
    const { user } = await requireMember();
    await limit(request, "read", user.id);
    return json(await rpc("moku_study_state", { p_actor: user.id }));
  });
}

export function commandStudy(request: Request) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const input = action.parse(await body(request));
    const result = await rpc("moku_study_command", {
      p_actor: user.id,
      p_action: input.action,
      ...(input.action === "start"
        ? { p_mode: input.mode, p_topic: input.topic || "Focus session", p_request: input.requestId }
        : { p_session: input.sessionId, p_revision: input.revision }),
    });
    if (result.conflict) {
      return json({
        session: result.session, todaySeconds: result.todaySeconds, istDate: result.istDate, serverNow: result.serverNow,
        error: { code: "TIMER_CHANGED", message: "The timer changed. It has been refreshed." },
      }, 409);
    }
    return json(result);
  });
}

export function publishStudyCard(request: Request) {
  return route(async () => {
    enforceOrigin(request);
    const { user } = await requireMember();
    await limit(request, "write", user.id);
    const input = z.object({ label: z.string().trim().refine((value) => [...value].length <= 60, "Use up to 60 characters.").optional() })
      .parse(await body(request));
    const post = await rpc("moku_study_card", { p_actor: user.id, p_label: input.label ?? null });
    if (!post) fail(409, "NO_STUDY_TIME", "Finish a focus session before sharing your hours.");
    return json({ post });
  });
}
