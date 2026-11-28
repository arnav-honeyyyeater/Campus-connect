import { randomUUID } from "node:crypto";

export class DbTimeHelper {
  constructor({ enabled = false } = {}) {
    this.supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
    this.secretKey = process.env.SUPABASE_SECRET_KEY?.trim() || "";
    this.enabled = Boolean(enabled && this.supabaseUrl && this.secretKey);
  }

  isAvailable() {
    return this.enabled;
  }

  requireAvailable() {
    if (!this.enabled) {
      throw new Error("DbTimeHelper requires --allow-db-time-helper and SUPABASE_SECRET_KEY.");
    }
  }

  async rest(pathWithQuery, { method = "GET", jsonBody, prefer } = {}) {
    this.requireAvailable();
    const url = new URL(`/rest/v1/${pathWithQuery.replace(/^\//, "")}`, this.supabaseUrl);
    const headers = {
      apikey: this.secretKey,
      Authorization: `Bearer ${this.secretKey}`,
    };
    if (jsonBody !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;

    const response = await fetch(url, {
      method,
      headers,
      body: jsonBody !== undefined ? JSON.stringify(jsonBody) : undefined,
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      throw new Error(`Supabase REST ${method} ${pathWithQuery} failed (${response.status}): ${text.slice(0, 200)}`);
    }
    return data;
  }

  async backdateRunningSessionDeadline(sessionId, secondsAgo = 3) {
    const target = new Date(Date.now() - secondsAgo * 1000).toISOString();
    return this.rest(`study_sessions?id=eq.${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      jsonBody: { deadline_at: target },
      prefer: "return=representation",
    });
  }

  async setRunningSessionDeadlineExact(sessionId, isoTimestamp) {
    return this.rest(`study_sessions?id=eq.${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      jsonBody: { deadline_at: isoTimestamp },
      prefer: "return=representation",
    });
  }

  async insertSyntheticCompletedSession(userId, {
    mode = "25/5",
    topic = "Focus session",
    completedAtIso = new Date().toISOString(),
  } = {}) {
    const rows = await this.rest("study_sessions", {
      method: "POST",
      jsonBody: {
        user_id: userId,
        start_request_id: randomUUID(),
        mode,
        topic,
        phase: "break",
        status: "finished",
        deadline_at: null,
        paused_remaining: null,
        revision: 2,
        focus_completed_at: completedAtIso,
      },
      prefer: "return=representation",
    });
    return Array.isArray(rows) ? rows[0] : rows;
  }

  async deleteStudySessionById(sessionId) {
    return this.rest(`study_sessions?id=eq.${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  }

  async getStudySessionsForUser(userId) {
    return this.rest(`study_sessions?user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc`);
  }

  async backdateNoteExpiry(userId, secondsAgo = 5) {
    const target = new Date(Date.now() - secondsAgo * 1000).toISOString();
    return this.rest(`notes?user_id=eq.${encodeURIComponent(userId)}`, {
      method: "PATCH",
      jsonBody: { expires_at: target },
      prefer: "return=representation",
    });
  }

  async getStudyCardForDay(userId, istDate) {
    const rows = await this.rest(
      `posts?author_id=eq.${encodeURIComponent(userId)}&kind=eq.study_card&ist_date=eq.${encodeURIComponent(istDate)}`,
    );
    return Array.isArray(rows) ? rows[0] ?? null : null;
  }

  async insertSyntheticStudyCard(userId, {
    istDate,
    studySeconds = 1500,
    studySessionCount = 1,
    studyLabel = null,
    createdAt = new Date().toISOString(),
  }) {
    const rows = await this.rest("posts", {
      method: "POST",
      jsonBody: {
        author_id: userId,
        kind: "study_card",
        body: null,
        image_path: null,
        ist_date: istDate,
        study_seconds: studySeconds,
        study_session_count: studySessionCount,
        study_label: studyLabel,
        created_at: createdAt,
      },
      prefer: "return=representation",
    });
    return Array.isArray(rows) ? rows[0] : rows;
  }

  async deletePostById(postId) {
    return this.rest(`posts?id=eq.${encodeURIComponent(postId)}`, {
      method: "DELETE",
    });
  }

  async restoreStudyCard(postId, { studySeconds, studySessionCount, studyLabel }) {
    return this.rest(`posts?id=eq.${encodeURIComponent(postId)}`, {
      method: "PATCH",
      jsonBody: {
        study_seconds: studySeconds,
        study_session_count: studySessionCount,
        study_label: studyLabel,
      },
      prefer: "return=representation",
    });
  }

  async getProfileRow(userId) {
    const rows = await this.rest(`profiles?id=eq.${encodeURIComponent(userId)}`);
    return Array.isArray(rows) ? rows[0] ?? null : null;
  }

  async deleteProfileRow(userId) {
    return this.rest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
      method: "DELETE",
    });
  }

  async upsertProfileRow(row) {
    return this.rest("profiles?on_conflict=id", {
      method: "POST",
      jsonBody: row,
      prefer: "resolution=merge-duplicates,return=representation",
    });
  }

  async getDmIdentityRow(userId) {
    const rows = await this.rest(`dm_identities?user_id=eq.${encodeURIComponent(userId)}`);
    return Array.isArray(rows) ? rows[0] ?? null : null;
  }

  async deleteDmIdentityRow(userId) {
    return this.rest(`dm_identities?user_id=eq.${encodeURIComponent(userId)}`, {
      method: "DELETE",
    });
  }

  async insertDmIdentityRow(row) {
    return this.rest("dm_identities", {
      method: "POST",
      jsonBody: row,
      prefer: "return=representation",
    });
  }
}

export function yesterdayIstDate(now = new Date()) {
  const istNow = new Date(now.getTime() + 330 * 60_000);
  istNow.setUTCDate(istNow.getUTCDate() - 1);
  return istNow.toISOString().slice(0, 10);
}

export function todayIstDate(now = new Date()) {
  const istNow = new Date(now.getTime() + 330 * 60_000);
  return istNow.toISOString().slice(0, 10);
}
